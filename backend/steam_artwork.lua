local fs = require("fs")
local json = require("json_codec")
local logger = require("logger")
local network = require("network")
local storage = require("storage")
local format = require("translation_format")
local M = {}

local CACHE_FILE = "artwork_cache.json"
local MAX_CACHE_BYTES = 4 * 1024 * 1024
local MAX_RESPONSE_BYTES = 2 * 1024 * 1024
local MAX_BATCH = 50
local REQUEST_TIMEOUT = 10
local ICON_TTL = 30 * 24 * 3600
local COVER_TTL = 7 * 24 * 3600
local MISS_TTL = 24 * 3600
local COMMUNITY_APPS_URL = "https://api.steampowered.com/ICommunityService/GetApps/v1/?input_json="
local STORE_ITEMS_URL = "https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json="
local ICON_PRIMARY_BASE = "https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/"
local ICON_FALLBACK_BASE = "https://shared.fastly.steamstatic.com/community_assets/images/apps/"
local STORE_ASSET_BASE = "https://shared.steamstatic.com/store_item_assets/"

local cache

local function url_encode(value)
    return (value:gsub("([^%w%-_%.~])", function(char)
        return string.format("%%%02X", char:byte())
    end))
end

local function valid_hash(value)
    return type(value) == "string" and #value > 0 and #value <= 64 and value:match("^[0-9a-f]+$") ~= nil
end

local function valid_asset_path(value)
    return type(value) == "string" and #value > 0 and #value <= 256
        and value:match("^[%w%._/%-]+$") ~= nil
        and not value:find("..", 1, true)
        and value:sub(1, 1) ~= "/"
end

local function build_icon_urls(app_id, hash)
    if not valid_hash(hash) then return nil end
    return json.array({
        ICON_PRIMARY_BASE .. app_id .. "/" .. hash .. ".jpg",
        ICON_FALLBACK_BASE .. app_id .. "/" .. hash .. ".jpg",
    })
end

local function build_store_asset_url(app_id, asset_format, filename)
    if type(asset_format) ~= "string" or not valid_asset_path(filename) then return nil end
    local prefix = "steam/apps/" .. app_id .. "/"
    if asset_format:sub(1, #prefix) ~= prefix or not asset_format:find("${FILENAME}", 1, true) then return nil end
    if asset_format:find("..", 1, true) or asset_format:find("%s") then return nil end
    if not asset_format:match("^[%w%._/%-%${}=&%?]+$") then return nil end
    local resolved = asset_format:gsub("%${FILENAME}", function() return filename end)
    return STORE_ASSET_BASE .. resolved
end

local function normalize_language(value)
    if type(value) ~= "string" or not value:match("^[a-z][a-z_]*$") or #value > 32 then return "schinese" end
    return value
end

local function load_cache()
    if cache then return cache end
    cache = {}
    local ok, text = pcall(storage.read, storage.path(CACHE_FILE), MAX_CACHE_BYTES)
    if not ok or not text then return cache end
    local decoded_ok, data = pcall(json.decode, text)
    if decoded_ok and type(data) == "table" and data.version == 1 and type(data.apps) == "table" then
        cache = data.apps
    else
        logger:warn("ignored invalid artwork cache")
    end
    return cache
end

local function save_cache()
    if not cache then return end
    local path = storage.path(CACHE_FILE)
    local temporary = path .. ".pending-" .. storage.token()
    local ok, encoded = pcall(json.encode, { version = 1, apps = cache })
    if not ok then return end
    if #encoded > MAX_CACHE_BYTES then return end
    local file = io.open(temporary, "wb")
    if not file then return end
    local wrote = file:write(encoded)
    local closed = file:close()
    if wrote and closed then
        local renamed = fs.rename(temporary, path)
        if not renamed then logger:warn("failed to persist artwork cache") end
    end
end

local function fresh_icon(entry, now)
    if type(entry) ~= "table" or type(entry.icon_at) ~= "number" then return false end
    local ttl = entry.icon and ICON_TTL or MISS_TTL
    return now - entry.icon_at < ttl and entry.icon_at <= now + 60
end

local function fresh_cover(entry, language, now)
    if type(entry) ~= "table" or type(entry.cover_at) ~= "number" or entry.cover_lang ~= language then return false end
    local ttl = entry.cover and COVER_TTL or MISS_TTL
    return now - entry.cover_at < ttl and entry.cover_at <= now + 60
end

local function parse_app_ids(ids_json)
    assert(type(ids_json) == "string" and #ids_json <= 4096, "应用列表无效")
    local raw = json.decode(ids_json)
    assert(type(raw) == "table", "应用列表无效")
    local ids, seen = {}, {}
    for _, value in ipairs(raw) do
        local id = type(value) == "number" and value % 1 == 0 and tostring(value) or value
        format.app_id(id)
        if not seen[id] then
            seen[id] = true
            ids[#ids + 1] = id
            assert(#ids <= MAX_BATCH, "单次查询的游戏数量过多")
        end
    end
    return ids
end

local function numeric_ids(ids)
    local list = json.array()
    for _, id in ipairs(ids) do list[#list + 1] = tonumber(id) end
    return list
end

local function fetch_community_icons(ids, entries, now)
    local payload = json.encode({ appids = numeric_ids(ids) })
    local body = network.get(COMMUNITY_APPS_URL .. url_encode(payload), MAX_RESPONSE_BYTES, false, REQUEST_TIMEOUT)
    local parsed = json.decode(body)
    assert(type(parsed) == "table" and type(parsed.response) == "table", "社区图标响应无效")
    local found = {}
    if type(parsed.response.apps) == "table" then
        for _, app in ipairs(parsed.response.apps) do
            if type(app) == "table" and type(app.appid) == "number" and app.appid > 0 then
                local id = tostring(math.floor(app.appid))
                found[id] = valid_hash(app.icon) and app.icon or false
            end
        end
    end
    for _, id in ipairs(ids) do
        local entry = entries[id] or {}
        if found[id] then
            entry.icon = found[id]
        elseif found[id] == false then
            entry.icon = nil
        end
        entry.icon_at = now
        entries[id] = entry
    end
end

local function fetch_store_assets(ids, language, entries, now)
    local request_ids = json.array()
    for _, id in ipairs(ids) do request_ids[#request_ids + 1] = { appid = tonumber(id) } end
    local payload = json.encode({
        ids = request_ids,
        context = { language = language, country_code = "US", steam_realm = 1 },
        data_request = { include_assets = true },
    })
    local body = network.get(STORE_ITEMS_URL .. url_encode(payload), MAX_RESPONSE_BYTES, false, REQUEST_TIMEOUT)
    local parsed = json.decode(body)
    assert(type(parsed) == "table" and type(parsed.response) == "table", "商店封面响应无效")
    local found = {}
    if type(parsed.response.store_items) == "table" then
        for _, item in ipairs(parsed.response.store_items) do
            if type(item) == "table" and type(item.appid) == "number" and item.appid > 0 and type(item.assets) == "table" then
                local id = tostring(math.floor(item.appid))
                local assets = item.assets
                local cover = build_store_asset_url(id, assets.asset_url_format, assets.library_capsule)
                    or build_store_asset_url(id, assets.asset_url_format, assets.header)
                found[id] = {
                    cover = cover,
                    icon = valid_hash(assets.community_icon) and assets.community_icon or nil,
                }
            end
        end
    end
    for _, id in ipairs(ids) do
        local entry = entries[id] or {}
        local item = found[id]
        entry.cover = item and item.cover or nil
        entry.cover_lang = language
        entry.cover_at = now
        if item and item.icon and not entry.icon then
            entry.icon = item.icon
            entry.icon_at = now
        end
        entries[id] = entry
    end
end

function M.lookup(ids_json, include_covers, language_setting)
    local ids = parse_app_ids(ids_json)
    local want_covers = include_covers == true
    local language = normalize_language(language_setting)
    local entries = load_cache()
    local now = os.time()
    local missing_icons, missing_covers = {}, {}

    for _, id in ipairs(ids) do
        local entry = entries[id]
        if not fresh_icon(entry, now) then missing_icons[#missing_icons + 1] = id end
        if want_covers and not fresh_cover(entry, language, now) then missing_covers[#missing_covers + 1] = id end
    end

    local dirty = false
    local failed = false
    if #missing_icons > 0 then
        local ok = pcall(fetch_community_icons, missing_icons, entries, now)
        if ok then dirty = true else failed = true; logger:warn("fetch Steam community icons failed") end
    end
    if #missing_covers > 0 then
        local ok = pcall(fetch_store_assets, missing_covers, language, entries, now)
        if ok then dirty = true else failed = true; logger:warn("fetch Steam store artwork failed") end
    end
    if dirty then save_cache() end

    local items = {}
    for _, id in ipairs(ids) do
        local entry = entries[id]
        if type(entry) == "table" then
            local icon_urls = build_icon_urls(id, entry.icon)
            local cover_urls = type(entry.cover) == "string" and json.array({ entry.cover }) or nil
            if icon_urls or cover_urls then
                items[id] = { icons = icon_urls, covers = cover_urls }
            end
        end
    end
    return { items = items, failed = failed }
end

return M
