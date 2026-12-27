local fs = require("fs")
local storage = require("storage")
local json = require("json_codec")
local format = require("translation_format")
local M = {}
local DAY = 86400

local function uuid(name)
    return name and #name == 36 and name:match("^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$")
end

local function hash(name)
    return name and #name == 64 and name:match("^[0-9a-f]+$")
end

local function each(directory, visit)
    local path = storage.checked(directory)
    if not fs.exists(path) then return end
    for _, entry in ipairs(assert(fs.list(path))) do
        if not entry.is_symlink and entry.name:match("^[%w_.%-]+$") and not entry.name:match("%.$") then
            local relative = directory == "" and entry.name or directory .. "/" .. entry.name
            visit(entry.name, relative, entry.is_directory)
        end
    end
end

local function remove(relative)
    storage.optional("remove", function()
        local path = storage.checked(relative)
        if fs.is_file(path) then assert(fs.remove(path), relative) end
    end)
end

local function candidate(list, relative)
    local path = storage.checked(relative)
    if fs.is_file(path) then
        list[#list + 1] = { file = relative, time = assert(fs.last_write_time(path), relative) }
    end
end

local function newest(a, b)
    if a.time == b.time then return a.file > b.file end
    return a.time > b.time
end

local function prune(list, limit, days, pinned)
    table.sort(list, newest)
    local cutoff = os.time() - days * DAY
    local available = pinned and limit - 1 or limit
    for _, item in ipairs(list) do
        if item.file ~= pinned then
            if available <= 0 or item.time < cutoff then remove(item.file) end
            available = available - 1
        end
    end
end

local function package_version(name)
    local version, token = name:match("^(%d+%.%d+%.%d+)%-([%x%-]+)%.star$")
    if uuid(token) then return version end
end

-- Only the updater's completed backups can be rollback sources. A staged
-- download has never run, even when it passes every STAR check.
function M.plugin_packages(pinned)
    storage.optional("plugin packages", function()
        local backups = {}
        local function collect(name, relative, directory)
            if directory then return end
            local final, token = name:match("^(.+)%.pending%-([%x%-]+)$")
            if uuid(token) and package_version(final) then
                remove(relative)
            elseif package_version(name) then
                if relative:match("^updates/") then
                    remove(relative)
                else
                    candidate(backups, relative)
                end
            end
        end
        each("updates", collect)
        each("plugin-backups", collect)
        if #backups <= 1 then return end
        if pinned then
            assert(fs.is_file(storage.checked(pinned)), "插件备份缺失")
        else
            table.sort(backups, newest)
            for _, item in ipairs(backups) do
                local bytes = assert(storage.read(storage.checked(item.file), 16 * 1024 * 1024))
                local ok, metadata = pcall(require("update_package").metadata, bytes)
                if ok and metadata.id == "com.gaboron.satli-lite"
                    and metadata.version == package_version(fs.filename(item.file)) then
                    pinned = item.file
                    break
                end
            end
        end
        -- Preserve the last recovery option if this host cannot decode it.
        assert(pinned, "没有可验证的插件备份")
        for _, item in ipairs(backups) do
            if item.file ~= pinned then remove(item.file) end
        end
    end)
end

-- Only plugin-owned staging names. Never scan incoming requests or STAR transactions.
local function stale(name, relative, marker, valid)
    local final, token = name:match("^(.+)%." .. marker .. "%-([%x%-]+)$")
    if uuid(token) then
        local time = fs.last_write_time(storage.checked(relative))
        if time and time < os.time() - DAY and valid(final) then remove(relative) end
    end
end

local function references(state, keep)
    assert(state.version == 1 and type(state.settings) == "table" and type(state.apps) == "table")
    local function protect(entry)
        assert(type(entry.file) == "string")
        for _, file in ipairs({ entry.file, entry.original_file }) do
            assert(file:match("^translations/") or file:match("^edits/"))
            assert(not file:find("//", 1, true) and not file:find("\\", 1, true))
            keep[file] = true
        end
    end
    for _, entry in pairs(state.apps) do
        protect(entry)
        for _, old in pairs(entry.history or {}) do protect(old) end
    end
end

-- Migrate one readable predecessor before discarding UUID backups. If either
-- generation is unreadable, leave its backups and dependent files untouched.
local function migrate(name, validate)
    local list = {}
    each("history", function(file, relative)
        if file:sub(37) == "-" .. name and uuid(file:sub(1, 36)) then candidate(list, relative) end
    end)
    if #list == 0 then return end
    validate(assert(storage.load(name)))
    local target = storage.checked("previous-" .. name)
    if fs.exists(target) then
        validate(json.decode(assert(storage.read(target))))
    else
        table.sort(list, newest)
        local found = false
        for _, item in ipairs(list) do
            local text = assert(storage.read(storage.checked(item.file)))
            if pcall(function() validate(json.decode(text)) end) then
                assert(fs.rename(storage.checked(item.file), target))
                found = true
                break
            end
        end
        assert(found, "没有可用备份: " .. name)
    end
    for _, item in ipairs(list) do remove(item.file) end
end

local function community(pinned)
    local keep, list = {}, {}
    for _, name in ipairs({ "state.json", "previous-state.json" }) do
        local path = storage.checked(name)
        if fs.exists(path) then references(json.decode(assert(storage.read(path))), keep) end
    end
    each("translations", function(id, directory, folder)
        if not folder or not pcall(format.app_id, id) then return end
        each(directory, function(variant, subdir, nested)
            if not nested or not pcall(format.variant_id, variant) then return end
            each(subdir, function(name, relative)
                local function managed(file) return hash(file:match("^(.+)%.json$")) end
                if managed(name) and not keep[relative] then
                    candidate(list, relative)
                else
                    stale(name, relative, "pending", managed)
                end
            end)
        end)
    end)
    prune(list, 32, 7, pinned)
end

local writes = 0
local blocked = false
function M.changed(pinned)
    writes = writes + 1
    if blocked or writes < 8 then return end
    writes = 0
    storage.optional("translations", function() community(pinned) end)
end

local function staging()
    local names = { ["artwork_cache.json"] = true, ["state.json"] = true, ["catalog.json"] = true,
        ["previous-state.json"] = true, ["previous-catalog.json"] = true }
    each("", function(name, relative)
        stale(name, relative, "pending", function(file)
            if not names[file] then return false end
            if file == "state.json" or file == "previous-state.json" then
                references(assert(storage.load("state.json")), {})
            end
            return true
        end)
    end)
    each("edits", function(id, directory, folder)
        if not folder or not pcall(format.app_id, id) then return end
        each(directory, function(name, relative)
            stale(name, relative, "pending", function(file)
                local stem = file:match("^(.+)%.json$")
                -- Only discard a user edit if the exact bytes are already published.
                if not (uuid(stem) or hash(stem)) then return false end
                local saved = storage.read(storage.checked(directory .. "/" .. file))
                return saved and saved == storage.read(storage.checked(relative))
            end)
        end)
    end)
    each("external/v1", function(name, relative)
        stale(name, relative, "partial", function(file) return file == "runtime.json" or file == "protocol.json" end)
    end)
    for _, section in ipairs({ "requests", "results", "receipts" }) do
        each("external/v1/" .. section, function(name, relative)
            stale(name, relative, "partial", function(file)
                local stem = section == "requests" and file:match("^(.+)%.digest%.json$")
                    or file:match("^(.+)%.json$")
                return require("external_protocol").id(stem)
                    and fs.is_file(storage.checked("external/v1/" .. section .. "/" .. file))
            end)
        end)
    end
end

local function compact_requests()
    local protocol = require("external_protocol")
    local sha256 = require("sha256")
    each("external/v1/requests", function(name, relative, directory)
        if directory then return end
        local id = name:match("^([a-z0-9%-]+)%.json$")
        if not protocol.id(id) then return end
        local raw_path = storage.checked(relative)
        if not fs.is_file(raw_path) then return end
        local ok, raw = pcall(storage.read, raw_path, protocol.MAX_REQUEST_BYTES)
        if not ok or not raw then return end
        local digest_relative = "external/v1/requests/" .. id .. ".digest.json"
        local digest_path = storage.checked(digest_relative)
        local expected_sha256 = sha256(raw)
        if fs.exists(digest_path) then
            local existing_text = storage.read(digest_path, 4096)
            local decoded, existing = pcall(json.decode, existing_text or "")
            if decoded and type(existing) == "table"
                and existing.protocol == protocol.VERSION
                and existing.request_id == id
                and existing.sha256 == expected_sha256
                and existing.bytes == #raw then
                remove(relative)
            end
            return
        end
        storage.publish(digest_path, json.encode({
            protocol = protocol.VERSION,
            request_id = id,
            sha256 = expected_sha256,
            bytes = #raw,
            completed_at = fs.last_write_time(raw_path) or os.time(),
        }), ".partial-")
        remove(relative)
    end)
end

local next_sweep = 0
function M.start()
    next_sweep = os.time() + DAY
    storage.optional("staging", staging)
    storage.optional("external requests", compact_requests)
    storage.optional("catalog history", function()
        migrate("catalog.json", function(value) assert(value.catalog.version == 2 and type(value.catalog.games) == "table") end)
    end)
    blocked = true
    storage.optional("state history", function()
        migrate("state.json", function(value) references(value, {}) end)
        blocked = false
        community()
    end)
end

-- An idle library still gets catalog refreshes but may never reach eight writes.
function M.refreshed()
    if os.time() >= next_sweep then M.start() end
end

-- Called only after atomic publication of the complete replacement index.
function M.published(apps)
    storage.optional("external/v2", function()
        local keep, list = {}, {}
        for _, app in ipairs(apps) do
            if app.translation_file then keep[app.translation_file] = true end
            if app.read_error then keep[app.app_id .. "-" .. tostring(app.revision) .. ".json"] = true end
        end
        local function snapshot(file)
            local id, revision = file:match("^([1-9]%d*)%-([%x%-]+)%.json$")
            return id and #id <= 10 and uuid(revision)
        end
        each("external/v2", function(name, relative)
            if snapshot(name) and not keep[name] then
                candidate(list, relative)
            else
                stale(name, relative, "partial", function(file) return file == "library.json" or snapshot(file) end)
            end
        end)
        prune(list, 32, 1)
    end)
end

return M
