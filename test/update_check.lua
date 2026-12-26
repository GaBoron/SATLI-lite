-- Run with luajit test/update_check.lua
package.path = "backend/?.lua;" .. package.path
local json = require("json_codec")
local api = "https://api.github.com/repos/GaBoron/SATLI-lite/releases/latest"
local releases = "https://github.com/GaBoron/SATLI-lite/releases/"
local fallback = releases .. "latest/download/update.json"
local asset = releases .. "download/v2.0.0/update.json"
local requests, responses, warnings = {}, {}, 0
package.loaded.generated_version = "1.0.0"
package.loaded.logger = { warn = function() warnings = warnings + 1 end }
package.loaded.fs = {}
package.loaded.storage = {}
package.loaded.retention = { plugin_packages = function() end }
package.loaded.http = { get = function(url)
    table.insert(requests, url)
    local body = responses[url]
    if type(body) == "number" then return { status = body } end
    if body then return { status = 200, body = body } end
end }
local updater = require("updater")
local function release(version)
    return json.encode({ tag_name = "v" .. version, html_url = releases .. "tag/v" .. version,
        assets = { { name = "update.json", browser_download_url = asset } } })
end
local function manifest(version)
    return json.encode({ format = 1, id = "com.gaboron.satli-lite", asset = "satli-lite.star",
        version = version, size = 1, package_base64 = "AA==" })
end
local function check(body, published)
    requests, responses = {}, { [api] = body, [fallback] = published, [asset] = manifest("2.0.0") }
    return updater.check()
end
assert(not check(release("1.0.0")).available and #requests == 1 and requests[1] == api)
assert(check(release("2.0.0")).available and #requests == 1)
local function invalid_star()
    local ok, err = pcall(updater.install)
    assert(not ok and err:find("更新包大小无效", 1, true), err)
end
invalid_star()
assert(#requests == 2 and requests[2] == asset)
for _, response in ipairs({ 403, 404, 503, "<html>", false }) do
    assert(not check(response, manifest("1.0.0")).available)
    assert(#requests == 2 and requests[1] == api and requests[2] == fallback)
    assert(check(response, manifest("2.0.0")).available)
    invalid_star()
    assert(#requests == 2 and warnings == 0)
end
for _, bad in ipairs({ 502, "{}", "{", manifest("invalid") }) do
    assert(not pcall(check, 503, bad))
    assert(not updater.status().available and #requests == 2)
end
print("Release queries, fallback, manifest reuse and failure status passed")
