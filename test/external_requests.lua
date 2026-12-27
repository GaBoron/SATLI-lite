-- Run from repository root with luajit test/external_requests.lua.
package.path = "backend/?.lua;" .. package.path
local now, serial, warnings = 1700000000, 0, 0
local root = "/steam/config/satli-lite"
local files, directories, links, times = {}, {}, {}, {}

local function uuid()
    serial = serial + 1
    return ("00000000-0000-4000-8000-%012x"):format(serial)
end

local function mkdir(path)
    if path and path ~= "" then
        directories[path] = true
        mkdir(path:match("^(.*)/"))
    end
    return true
end

local function put(path, text, age)
    mkdir(path:match("^(.*)/"))
    files[path], times[path] = text, now - (age or 0)
    return path
end

local fs = {
    join = function(...) return table.concat({ ... }, "/") end,
    parent_path = function(path) return path:match("^(.*)/") end,
    filename = function(path) return path:match("([^/]+)$") end,
    create_directories = mkdir,
    is_symlink = function(path) return links[path] == true end,
    canonical = function(path) return links[path] or path end,
    exists = function(path) return files[path] ~= nil or directories[path] == true end,
    is_file = function(path) return files[path] ~= nil end,
    is_directory = function(path) return directories[path] == true end,
    file_size = function(path) return files[path] and #files[path] or nil end,
    last_write_time = function(path) return times[path] end,
    rename = function(from, to)
        if not files[from] then return nil end
        files[to], times[to] = files[from], times[from]
        files[from], times[from] = nil, nil
        return true
    end,
    remove = function(path)
        if not files[path] then return nil end
        files[path], times[path] = nil, nil
        return true
    end,
    list = function(path)
        local result = {}
        for _, entries in ipairs({ files, directories }) do
            for name in pairs(entries) do
                if name:match("^(.*)/") == path then
                    table.insert(result, {
                        name = name:match("([^/]+)$"),
                        is_file = files[name] ~= nil,
                        is_directory = directories[name] == true,
                        is_symlink = links[name] == true,
                    })
                end
            end
        end
        return result
    end,
}

io.open = function(path, mode)
    if mode == "rb" and not files[path] then return nil end
    return {
        seek = function() return files[path] and #files[path] or nil end,
        read = function() return files[path] end,
        write = function(_, text)
            put(path, text)
            return true
        end,
        close = function() return true end,
    }
end
os.time = function() return now end

package.loaded.fs = fs
package.loaded.logger = {
    info = function() end,
    warn = function(_, message)
        warnings = warnings + 1
        print("WARN: " .. tostring(message))
    end,
}
package.loaded.millennium = { get_install_path = function() return "/steam" end }
package.loaded.utils = { uuid = uuid }
package.loaded.generated_version = "0.2.0"
package.loaded.network = { base = function() return "https://example.org/" end }

local json = require("json_codec")
local sha256 = require("sha256")
local state = require("state")
local retention = require("retention")
local protocol = require("external_protocol")
local external = require("external_requests")

local v1 = root .. "/external/v1"
local function make_import(id, name)
    return json.encode({
        protocol = 1,
        request_id = id,
        client_id = "satli-desktop",
        operation = "import",
        app_id = "570",
        language = "schinese",
        enabled = true,
        source = { kind = "edited", version = "1.0" },
        conflict = { mode = "reject" },
        translation = {
            version = 2,
            app_id = "570",
            variant_id = "default",
            languages = { "english", "schinese" },
            achievements = {
                ACH_FIRST = {
                    translations = {
                        english = { name = "First", description = "English text" },
                        schinese = { name = name, description = "中文译文正文内容" },
                    },
                },
            },
        },
    })
end

external.start()

-- 1. Completed request stores compact digest instead of raw translation JSON.
local req1 = uuid()
local raw1 = make_import(req1, "第一步")
put(v1 .. "/inbox/" .. req1 .. ".json", raw1)
local poll1 = external.poll()
assert(poll1.changed == true, tostring(files[v1 .. "/receipts/" .. req1 .. ".json"]) .. " | " .. tostring(files[v1 .. "/results/" .. req1 .. ".json"]))
assert(not files[v1 .. "/processing/" .. req1 .. ".json"])
assert(not files[v1 .. "/requests/" .. req1 .. ".json"])
local digest_path = v1 .. "/requests/" .. req1 .. ".digest.json"
assert(files[digest_path], "expected compact digest file")
assert(not files[digest_path]:find("中文译文正文内容", 1, true), "digest must not retain translation body")
local digest1 = json.decode(files[digest_path])
assert(digest1.protocol == 1 and digest1.request_id == req1)
assert(digest1.sha256 == sha256(raw1) and digest1.bytes == #raw1)
local result1 = json.decode(files[v1 .. "/results/" .. req1 .. ".json"])
assert(result1.ok == true and result1.app.app_id == "570")
local rev1 = state.get().apps["570"].revision

-- 2. Replaying identical bytes succeeds as replayed without re-executing import.
put(v1 .. "/inbox/" .. req1 .. ".json", raw1)
local poll2 = external.poll()
assert(poll2.changed == false)
assert(not files[v1 .. "/inbox/" .. req1 .. ".json"])
local receipt_replay = json.decode(files[v1 .. "/receipts/" .. req1 .. ".json"])
assert(receipt_replay.status == "accepted" and receipt_replay.replayed == true)
assert(state.get().apps["570"].revision == rev1)

-- 3. Reusing the same request_id with different bytes is rejected with REQUEST_ID_REUSED.
put(v1 .. "/inbox/" .. req1 .. ".json", raw1 .. " ")
external.poll()
assert(not files[v1 .. "/inbox/" .. req1 .. ".json"])
local receipt_reused = json.decode(files[v1 .. "/receipts/" .. req1 .. ".json"])
assert(receipt_reused.status == "failed" and receipt_reused.error.code == "REQUEST_ID_REUSED")
assert(json.decode(files[v1 .. "/results/" .. req1 .. ".json"]).ok == true)

-- 4. Crash recovery: digest already published before processing/<id>.json was deleted.
put(v1 .. "/processing/" .. req1 .. ".json", raw1)
local poll4 = external.poll()
assert(poll4.changed == false)
assert(not files[v1 .. "/processing/" .. req1 .. ".json"])
assert(files[digest_path] ~= nil)

-- 5. Legacy requests/<id>.json works before compaction and is compacted by retention.start().
local legacy_id = uuid()
local legacy_raw = make_import(legacy_id, "旧版译本全文")
put(v1 .. "/requests/" .. legacy_id .. ".json", legacy_raw, 100)
put(v1 .. "/results/" .. legacy_id .. ".json", json.encode({
    protocol = 1, request_id = legacy_id, status = "succeeded", ok = true, processed_at = now - 100,
}))
put(v1 .. "/inbox/" .. legacy_id .. ".json", legacy_raw)
external.poll()
assert(json.decode(files[v1 .. "/receipts/" .. legacy_id .. ".json"]).replayed == true)

local stale_partial = put(v1 .. "/requests/" .. req1 .. ".digest.json.partial-" .. uuid(), "partial", 90000)
retention.start()
assert(not files[stale_partial], "stale digest partial should be removed")
assert(not files[v1 .. "/requests/" .. legacy_id .. ".json"], "legacy full request should be removed")
local legacy_digest_path = v1 .. "/requests/" .. legacy_id .. ".digest.json"
assert(files[legacy_digest_path], "legacy request should be compacted to digest")
assert(not files[legacy_digest_path]:find("旧版译本全文", 1, true))

-- After compaction, exact replay still passes and modified replay is still rejected.
put(v1 .. "/inbox/" .. legacy_id .. ".json", legacy_raw)
external.poll()
assert(json.decode(files[v1 .. "/receipts/" .. legacy_id .. ".json"]).replayed == true)
put(v1 .. "/inbox/" .. legacy_id .. ".json", legacy_raw .. "\n")
external.poll()
assert(json.decode(files[v1 .. "/receipts/" .. legacy_id .. ".json"]).error.code == "REQUEST_ID_REUSED")

-- 6. Oversized inbox request is rejected in receive() and archived, never stuck in processing/.
local big_id = uuid()
put(v1 .. "/inbox/" .. big_id .. ".json", string.rep("x", protocol.MAX_REQUEST_BYTES + 1))
external.poll()
assert(not files[v1 .. "/inbox/" .. big_id .. ".json"])
assert(not files[v1 .. "/processing/" .. big_id .. ".json"])
assert(json.decode(files[v1 .. "/receipts/" .. big_id .. ".json"]).error.code == "REQUEST_TOO_LARGE")

assert(warnings == 0, "unexpected warnings: " .. warnings)
print("external request digest, replay, recovery and legacy compaction passed")
