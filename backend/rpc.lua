local json = require("json_codec")
local logger = require("logger")
local state = require("state")
local catalog = require("catalog")
local translations = require("translations")
local updater = require("updater")
local steam_library = require("steam_library")
local steam_artwork = require("steam_artwork")
local external_requests = require("external_requests")

local function response(workflow, operation)
    logger:info(workflow .. " start")
    local success, result = pcall(operation)
    if success then
        logger:info(workflow .. " complete")
        return json.encode({ ok = true, data = result })
    end
    -- Validation messages contain no achievement text, credentials or network URL.
    local detail = ""
    if operation == updater.check or operation == updater.install then
        detail = ": " .. tostring(result):gsub("[\r\n]", " "):sub(1, 512)
    end
    logger:error(workflow .. " failed" .. detail)
    return json.encode({ ok = false, error = tostring(result) })
end

---@ffi
---@return string
function getState()
    return response("read state", function() return { state = state.get(), catalog = catalog.get(), update = updater.status() } end)
end

---@ffi
---@return string
function getInstalledGames()
    return response("scan installed games", steam_library.scan)
end

---@ffi
---@param ids_json string
---@param include_covers boolean
---@return string
function getAppArtwork(ids_json, include_covers)
    -- Artwork loads opportunistically as lists render; keep RPC quiet on repeated scrolls.
    local ok, result = pcall(function()
        return steam_artwork.lookup(ids_json, include_covers, state.get().settings.language)
    end)
    return json.encode(ok and { ok = true, data = result }
        or { ok = false, error = tostring(result) })
end

---@ffi
---@param diagnostics string
---@return string
function pollExternalRequests(diagnostics)
    -- Polling is frequent; report failures without logging every heartbeat.
    local ok, result = pcall(external_requests.poll, diagnostics)
    return json.encode(ok and { ok = true, data = result }
        or { ok = false, error = "外部请求队列不可用，请检查目录权限与插件日志" })
end

---@ffi
---@return string
function refreshDesktopLibrary()
    return response("publish desktop library", external_requests.refresh_library)
end

---@ffi
---@return string
function refreshCatalog()
    return response("refresh catalog", function() return catalog.refresh(state.get().settings) end)
end

---@ffi
---@param app_id string
---@param variant_id string
---@return string
function previewTranslation(app_id, variant_id)
    return response("preview translation", function() return translations.preview(app_id, variant_id) end)
end

---@ffi
---@param app_id string
---@param variant_id string
---@param language string
---@return string
function installTranslation(app_id, variant_id, language)
    return response("apply translation ", function() return translations.install(app_id, variant_id, language) end)
end

---@ffi
---@param app_id string
---@param enabled boolean
---@return string
function toggleTranslation(app_id, enabled)
    return response("toggle translation ", function() return translations.toggle(app_id, enabled) end)
end

---@ffi
---@param app_id string
---@return string
function restoreTranslation(app_id)
    return response("restore previous translation ", function() return translations.restore(app_id) end)
end

---@ffi
---@param text string
---@return string
function configure(text)
    return response("save settings", function() return state.configure(text) end)
end

---@ffi
---@param text string
---@param language string
---@return string
function importTranslation(text, language)
    return response("import translation", function() return translations.import(text, language) end)
end

---@ffi
---@param app_id string
---@return string
function exportTranslation(app_id)
    return response("export translation ", function() return translations.export(app_id) end)
end

---@ffi
---@param app_id string
---@param api_name string
---@param name string
---@param description string
---@return string
function editTranslation(app_id, api_name, name, description)
    return response("edit translation ", function() return translations.edit(app_id, api_name, name, description) end)
end

---@ffi
---@return string
function checkPluginUpdate()
    return response("check plugin update", updater.check)
end

---@ffi
---@return string
function installPluginUpdate()
    return response("install plugin update", updater.install)
end

---@ffi
---@return string
function getBridgeSnapshot()
    return translations.bridge_transport()
end

---@ffi
---@param token string
---@param index number
---@return string
function getBridgeSnapshotChunk(token, index)
    return translations.bridge_chunk(token, index)
end
