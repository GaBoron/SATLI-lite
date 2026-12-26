-- Run from repository root with luajit test/retention.lua.
-- The in-memory filesystem models Millennium's nonrecursive list and atomic rename.
package.path = "backend/?.lua;" .. package.path
local now, serial, writes, warnings = 1700000000, 0, 0, 0
local root = "/steam/config/satli-lite"
local files, directories, links, times = {}, {}, {}, {}
local fail, denied
local function uuid()
    serial = serial + 1
    return ("00000000-0000-4000-8000-%012x"):format(serial)
end
local function mkdir(path)
    if path ~= "" then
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
local function count(prefix)
    local total = 0
    for path in pairs(files) do
        if path:sub(1, #root + #prefix) == root .. prefix then total = total + 1 end
    end
    return total
end
local fs = {
    join = function(...) return table.concat({...}, "/") end,
    parent_path = function(path) return path:match("^(.*)/") end,
    filename = function(path) return path:match("([^/]+)$") end,
    create_directories = mkdir,
    is_symlink = function(path) return links[path] == true end,
    canonical = function(path) return links[path] or path end,
    exists = function(path) return files[path] ~= nil or directories[path] end,
    is_file = function(path) return files[path] ~= nil end,
    last_write_time = function(path) return times[path] end,
    rename = function(from, to)
        if to == fail then return nil end
        files[to], times[to] = assert(files[from]), times[from]
        files[from] = nil
        return true
    end,
    remove = function(path)
        if denied == path then return nil end
        files[path] = nil
        return true
    end,
    list = function(path)
        local result = {}
        for _, entries in ipairs({ files, directories }) do
            for name in pairs(entries) do
                if name:match("^(.*)/") == path then
                    table.insert(result, { name = name:match("([^/]+)$"), is_directory = directories[name],
                        is_symlink = links[name] == true })
                end
            end
        end
        return result
    end,
}
io.open = function(path, mode)
    if mode == "rb" and not files[path] then return nil end
    return {
        seek = function() return #files[path] end,
        read = function() return files[path] end,
        write = function(_, text)
            writes = writes + 1
            put(path, text)
            return true
        end,
        close = function() return true end,
    }
end
os.time = function() return now end
package.loaded.fs = fs
package.loaded.logger = { warn = function(_, message)
    warnings = warnings + 1
    print(message)
end }
package.loaded.millennium = { get_install_path = function() return "/steam" end }
package.loaded.utils = { uuid = uuid }
local index, payload
package.loaded.network = { base = function() return "https://example.org/" end,
    get = function(url) return url:find("index", 1, true) and index or payload end }
local json = require("json_codec")
local library = require("external_library")
local catalog, translations, state, retention
local function restart()
    for _, name in ipairs({ "catalog", "state", "translations", "storage", "retention" }) do
        package.loaded[name] = nil
    end
    catalog, translations = require("catalog"), require("translations")
    state, retention = require("state"), require("retention")
    retention.start()
end
local function refresh(i)
    local hash = ("%064x"):format(i)
    payload = json.encode({ version = 1, source_sha256 = hash, app_id = "1", variant_id = "default",
        languages = { "english" }, achievements = { A = { translations = {
            english = { name = tostring(i), description = "test" } } } } })
    index = json.encode({ version = 2, games = { ["1"] = { name = "Game", contributors = {},
        variants = { default = { languages = { "english" }, sha256 = hash,
            achievements = 1, json = { size = #payload, version = 1 } } } } } })
    catalog.refresh({})
end
restart()
refresh(1)
local baseline = writes
for i = 1, 100 do
    now = now + 21600
    if i % 10 == 0 then restart() end
    refresh(1)
end
assert(writes == baseline and count("/") == 1)
print("100 unchanged refreshes, 10 reloads: no extra writes")

for i = 101, 200 do
    refresh(i)
    translations.preview("1", "default")
end
assert(count("/translations/") <= 39)
restart()
assert(count("/translations/") == 32)
now = now + 8 * 86400
refresh(200)
assert(count("/translations/") == 0)
print("100 previews: 32 files after restart, none after expiry and refresh")

for i = 1, 80 do
    refresh(i)
    translations.install("1", "default", "english")
    library.poll(state.get(), state.generation(), translations.export)
    now = now + 1
end
assert(count("/translations/") <= 14 + 32 + 7)
assert(count("/external/v2/") == 34)
local active = state.get().apps["1"]
assert(#active.history == 12 and files[root .. "/" .. active.original_file])
local previous = json.decode(files[root .. "/previous-state.json"]).apps["1"]
for i = 1, 500 do
    for _, name in ipairs({ "catalog.json", "state.json" }) do
        put(root .. "/history/" .. uuid() .. "-" .. name, files[root .. "/previous-" .. name])
    end
end
files[root .. "/previous-state.json"] = nil
files[root .. "/previous-catalog.json"] = nil
now = now + 8 * 86400
local pending = put(root .. "/state.json.pending-" .. uuid(), "partial", 90000)
local recent = put(root .. "/catalog.json.pending-" .. uuid(), "recent")
local user = put(root .. "/edits/1/" .. uuid() .. ".json", "user", 90000)
local request = put(root .. "/external/v1/processing/" .. uuid() .. ".json", "request", 90000)
local unknown = put(root .. "/history/my-state.json", "unknown")
local linked = put(root .. "/translations/2/default/" .. ("%064x"):format(1) .. ".json", "outside", 900000)
links[root .. "/translations/2"] = true
restart()
assert(count("/history/") == 1 and files[unknown])
assert(not files[pending] and files[recent] and files[user] and files[request] and files[linked])
assert(count("/translations/1/") == 15 and files[root .. "/" .. previous.history[12].file])
for i = 1, 12 do
    translations.restore("1")
    assert(translations.export("1").achievements.A.translations.english.name == tostring(80 - i))
end
assert(warnings == 0 and files[root .. "/" .. active.original_file])
print("80 updates, 1000 legacy backups, 12 restores: current, baseline and recovery references intact")

fail = root .. "/external/v2/library.json"
local published = files[fail]
local referenced = json.decode(published).apps[1].translation_file
assert(not pcall(library.poll, state.get(), state.generation(), translations.export))
assert(files[fail] == published and files[root .. "/external/v2/" .. referenced])
fail = nil
library.poll(state.get(), state.generation(), translations.export)
assert(count("/external/v2/") == 2)

translations.import(payload, "english")
baseline = writes
for i = 1, 50 do translations.import(payload, "english") end
assert(writes == baseline)
for i = 1, 40 do
    translations.import(payload, "english")
    translations.edit("1", "A", "edited", "test")
end
assert(count("/edits/") == 3 and files[user])
local current = files[root .. "/state.json"]
fail = root .. "/state.json"
for i = 1, 20 do assert(not pcall(translations.toggle, "1", false)) end
assert(files[fail] == current and count("/state.json.pending-") == 0)
fail = nil
restart()
assert(translations.export("1").achievements.A.translations.english.name == "edited")
print("40 repeated imports and edits, 20 failed renames: no duplicate edits or staging leaks")

denied = put(root .. "/translations/1/default/" .. ("%064x"):format(999) .. ".json", "blocked", 900000)
retention.start()
retention.start()
assert(warnings == 1 and files[denied])
local backup = files[root .. "/previous-state.json"]
files[root .. "/previous-state.json"] = "{"
denied = nil
retention.start()
assert(warnings == 2 and files[root .. "/translations/1/default/" .. ("%064x"):format(999) .. ".json"])
files[root .. "/previous-state.json"] = backup
files[root .. "/state.json"] = "{"
retention.start()
assert(warnings == 2 and files[root .. "/state.json"] == "{")
assert(files[root .. "/" .. active.original_file])
print("cleanup errors rate limited, corrupt state preserved")

-- Minimal STAR v2 fixtures with one checksummed MessagePack metadata section.
local header = "AQAAAHhTVEFSAgABAAAAAAABAAAAAAAAAAwBAAAAAAAANQ" .. string.rep("A", 318)
    .. "gqJpZLZjb20uZ2Fib3Jvbi5zYXRsaS1saXRlp3ZlcnNpb26l"
local decode = require("update_package").decode_base64
local legacy = decode(header .. "MC45LjCZAAAA5nuCXQAAAAA=")
local running = decode(header .. "MS4wLjCRAAAAbnTk3gAAAAA=")
local published = header .. "Mi4wLjCSAAAAXTW4jgAAAAA="
local plugins = os.getenv("MILLENNIUM__PLUGINS_PATH") or "/steam/plugins"
local installed = put(plugins .. "/satli-lite.star", running)
local function star(directory, version)
    return root .. "/" .. directory .. "/" .. version .. "-" .. uuid() .. ".star"
end
local old = put(star("plugin-backups", "0.9.0"), legacy, 60)
put(star("plugin-backups", "0.9.0"), legacy, 90)
put(star("plugin-backups", "1.0.0"), "corrupt")
put(star("updates", "2.0.0"), decode(published))
put(star("updates", "2.0.0") .. ".pending-" .. uuid(), "partial")
put(star("plugin-backups", "1.0.0") .. ".pending-" .. uuid(), "partial")
local personal = put(root .. "/updates/mine.star", "user")
local link = put(star("plugin-backups", "1.0.0"), "external")
links[link] = true
retention.plugin_packages()
assert(files[old] == legacy and files[link] and count("/plugin-backups/") == 2)
assert(files[personal] and count("/updates/") == 1 and files[installed] == running)
print("Interrupted update cleanup kept newest valid backup, links and personal files")

package.loaded.generated_version = "1.0.0"
local calls = 0
package.loaded.network.get = function(url)
    calls = calls + 1
    if url:find("api.github.com", 1, true) then error("offline") end
    return json.encode({ format = 1, id = "com.gaboron.satli-lite", asset = "satli-lite.star",
        version = "2.0.0", size = 326, package_base64 = published })
end
local updater = require("updater")
local rename = fs.rename
fs.rename = function(from, to)
    if to:find("/plugin-backups/", 1, true) then return nil end
    return rename(from, to)
end
assert(not pcall(updater.install))
assert(files[old] == legacy and files[installed] == running and count("/updates/") == 1)
assert(count("/plugin-backups/") == 2)
fs.rename = rename
fail = installed
local ok, err = pcall(updater.install)
assert(not ok and err:find("插件替换失败", 1, true), err)
assert(files[installed] == running and not files[old] and count("/updates/") == 1)
assert(not updater.status().pending_restart and count("/plugin-backups/") == 2)
fail = nil
assert(updater.check().available)
local status = updater.install()
assert(calls == 4 and status.pending_restart and not status.available)
assert(files[installed] == decode(published) and count("/updates/") == 1)
assert(updater.check().pending_restart and calls == 4)
assert(not pcall(updater.install) and count("/plugin-backups/") == 2)
for path, bytes in pairs(files) do
    if path:find("/plugin-backups/", 1, true) and path ~= link then assert(bytes == running) end
end
assert(files[root .. "/" .. active.original_file] and files[personal] and files[link] and warnings == 2)
print("Manual replacement failure and automatic retry retained one running backup and reused each manifest")

-- Simulate a fresh session and direct manual install without a cached check.
package.loaded.updater = nil
put(installed, running)
assert(require("updater").install().pending_restart and calls == 6)
assert(files[installed] == decode(published) and count("/plugin-backups/") == 2)
assert(count("/updates/") == 1 and warnings == 2)
print("Direct manual installation passed")
