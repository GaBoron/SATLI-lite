local json = require("json_codec")
local fs = require("fs")
local storage = require("storage")
local network = require("network")
local package_format = require("update_package")
local version = require("generated_version")
local M = {}
local id = "com.gaboron.satli-lite"
local releases = "https://github.com/GaBoron/SATLI-lite/releases/"
local latest = { current_version = version, available = false }
local candidate

local function semver(value)
    assert(type(value) == "string", "版本号无效")
    local a, b, c = value:match("^(%d+)%.(%d+)%.(%d+)$")
    assert(a and b and c and tostring(tonumber(a)) == a and tostring(tonumber(b)) == b and tostring(tonumber(c)) == c, "版本号必须为 MAJOR.MINOR.PATCH")
    return { tonumber(a), tonumber(b), tonumber(c) }
end

local function newer(first, second)
    local a, b = semver(first), semver(second)
    for index = 1, 3 do if a[index] ~= b[index] then return a[index] > b[index] end end
    return false
end

local function read_manifest(text, expected_version)
    local manifest = json.decode(text)
    assert(type(manifest) == "table" and manifest.format == 1 and manifest.id == id and manifest.asset == "satli-lite.star", "插件更新清单不匹配")
    semver(manifest.version)
    assert(not expected_version or manifest.version == expected_version, "插件更新清单不匹配")
    assert(type(manifest.size) == "number" and manifest.size > 0 and manifest.size <= 16 * 1024 * 1024 and manifest.size % 1 == 0, "更新包大小无效")
    assert(type(manifest.package_base64) == "string" and #manifest.package_base64 == math.ceil(manifest.size / 3) * 4, "更新包编码长度无效")
    return manifest
end

function M.status() return latest end

local function query_release()
    local text = network.get("https://api.github.com/repos/GaBoron/SATLI-lite/releases/latest", 1024 * 1024)
    local release = json.decode(text)
    assert(type(release) == "table" and not release.draft and not release.prerelease, "没有正式插件版本")
    local remote_version = tostring(release.tag_name):gsub("^v", "")
    semver(remote_version)
    assert(type(release.html_url) == "string" and release.html_url:sub(1, #releases) == releases, "发布来源无效")
    if not newer(remote_version, version) then return remote_version, release.html_url end
    for _, asset in ipairs(release.assets or {}) do
        if asset.name == "update.json" then
            local url = asset.browser_download_url
            assert(type(url) == "string" and url:sub(1, #releases + 9) == releases .. "download/", "更新来源无效")
            return remote_version, release.html_url, url
        end
    end
    error("新版未提供自更新文件 update.json")
end

function M.check()
    if latest.pending_restart then return latest end
    candidate = nil
    latest = { current_version = version, available = false }
    local success, remote, page, url = pcall(query_release)
    local manifest
    if not success then
        -- The published asset remains accessible on networks that block the API.
        local ok, body = pcall(network.get, releases .. "latest/download/update.json", 24 * 1024 * 1024)
        if not ok then error("GitHub Release API 和 update.json 均不可用: " .. tostring(body)) end
        manifest = read_manifest(body)
        remote, page = manifest.version, releases .. "tag/v" .. manifest.version
    end
    latest.latest_version, latest.release_url = remote, page
    latest.available = newer(remote, version)
    if latest.available then
        candidate = { version = remote, url = url, manifest = manifest }
    end
    return latest
end

local function install()
    assert(not latest.pending_restart, "更新已准备，请重启 Steam")
    if not candidate then M.check() end
    assert(candidate and latest.available, "没有可安装的插件更新")
    local manifest = candidate.manifest or read_manifest(network.get(candidate.url, 24 * 1024 * 1024), candidate.version)
    local bytes = package_format.decode_base64(manifest.package_base64)
    assert(#bytes == manifest.size, "更新包下载不完整")
    local metadata = package_format.metadata(bytes)
    assert(metadata.id == id and metadata.version == manifest.version, "更新包插件身份或版本不匹配")
    local path = fs.join(os.getenv("MILLENNIUM__PLUGINS_PATH") or fs.join(require("millennium").get_install_path(), "plugins"), "satli-lite.star")
    assert(fs.is_file(path) and not fs.is_symlink(path), "请以 satli-lite.star 文件名安装插件后再自更新")
    local old = assert(storage.read(path, 16 * 1024 * 1024), "无法读取当前插件")
    local old_metadata = package_format.metadata(old)
    assert(old_metadata.id == id and old_metadata.version == version, "安装位置与运行版本不一致，已停止自更新")
    local backup = "plugin-backups/" .. version .. "-" .. storage.token() .. ".star"
    local staged = storage.checked("updates/" .. manifest.version .. "-" .. storage.token() .. ".star")
    storage.write(staged, bytes)
    local saved = storage.checked(backup)
    storage.write(saved, old)
    assert(storage.read(saved, 16 * 1024 * 1024) == old, "旧插件备份校验失败")
    -- Atomic replacement leaves the running package in place on failure,
    -- including interruption between backup publication and the rename.
    local success, err = fs.rename(staged, path)
    if not success then error("插件替换失败，已保留旧版: " .. tostring(err)) end
    latest.pending_restart, latest.available = true, false
    candidate = nil
    return backup
end

function M.install()
    local ok, result = pcall(install)
    require("retention").plugin_packages(ok and result or nil)
    if not ok then error(result, 0) end
    return latest
end

return M
