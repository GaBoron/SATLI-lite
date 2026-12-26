local fs = require("fs")
local millennium = require("millennium")
local json = require("json_codec")
local utils = require("utils")
local M = {}
local root

function M.root()
    if not root then
        root = fs.join(millennium.get_install_path(), "config", "satli-lite")
        local ok, err = fs.create_directories(root)
        assert(ok ~= nil, "无法建立 SATLI lite 数据目录: " .. tostring(err))
    end
    return root
end

function M.path(...)
    return fs.join(M.root(), ...)
end

function M.token()
    -- Reloading within the same second must not reuse an edit/cache path.
    return utils.uuid()
end

function M.read(path, limit)
    local file = io.open(path, "rb")
    if not file then return nil end
    local size = file:seek("end")
    if not size or size > (limit or 32 * 1024 * 1024) then
        file:close()
        error("本地数据超过大小限制")
    end
    file:seek("set", 0)
    local text = file:read("*a")
    file:close()
    return text
end

function M.load(name, fallback)
    local path = M.checked(name)
    local text = M.read(path)
    if not text then
        assert(not fs.exists(path), "无法读取 " .. name)
        if name == "state.json" then
            assert(not fs.exists(M.checked("previous-state.json")), "状态文件缺失，请先检查 previous-state.json")
        end
        return fallback
    end
    -- Preserve damaged files and report their error instead of overwriting state.
    return json.decode(text)
end

-- Check every component, including junctions whose canonical target differs.
function M.checked(relative)
    local path = fs.parent_path(M.root())
    local expected = fs.join(assert(fs.canonical(millennium.get_install_path())), "config")
    local function check()
        assert(not fs.is_symlink(path), "拒绝链接: " .. relative)
        if fs.exists(path) then
            local actual = assert(fs.canonical(path))
            if package.config:sub(1, 1) == "\\" then
                assert(actual:lower() == expected:lower(), "路径重定向: " .. relative)
            else
                assert(actual == expected, "路径重定向: " .. relative)
            end
        end
    end
    check()
    path, expected = M.root(), fs.join(expected, "satli-lite")
    check()
    for part in relative:gmatch("[^/]+") do
        assert(part:match("^[%w_.%-]+$") and not part:match("%.$"))
        path, expected = fs.join(path, part), fs.join(expected, part)
        check()
    end
    return path
end

local warned = {}
function M.optional(category, operation)
    local ok, err = pcall(operation)
    if not ok and not warned[category] then
        warned[category] = true
        require("logger"):warn("SATLI lite " .. category .. ": " .. tostring(err))
    end
end

-- Only the writer owns this UUID. Never remove an existing destination on failure.
function M.publish(path, text, marker)
    local temporary = path .. (marker or ".pending-") .. M.token()
    assert(not fs.exists(temporary) and not fs.is_symlink(temporary))
    local file = assert(io.open(temporary, "wb"), "无法写入 SATLI lite 数据")
    local wrote, write_error = file:write(text)
    local closed, close_error = file:close()
    local ok, err = pcall(function()
        assert(wrote and closed, tostring(write_error or close_error))
        assert(fs.rename(temporary, path), "数据写入失败: " .. fs.filename(path))
    end)
    if not ok then
        M.optional("temporary", function()
            local prefix = M.root():gsub("\\", "/") .. "/"
            local normalized = temporary:gsub("\\", "/")
            assert(normalized:sub(1, #prefix) == prefix)
            local checked = M.checked(normalized:sub(#prefix + 1))
            if fs.is_file(checked) then assert(fs.remove(checked)) end
        end)
        error(err)
    end
end

function M.write(path, text)
    assert(type(text) == "string", "文件内容无效")
    local ok, err = fs.create_directories(fs.parent_path(path))
    assert(ok ~= nil, tostring(err))
    M.publish(path, text)
end

function M.save(name, value)
    local path = M.checked(name)
    local text = json.encode(value)
    assert(#text <= 32 * 1024 * 1024, "本地数据超过大小限制")
    if fs.exists(path) then
        local old = assert(M.read(path), "无法读取 " .. name)
        if old == text then return end
        -- Publish the previous generation first. Both renames leave a usable main file.
        local backup = M.checked("previous-" .. name)
        if M.read(backup) ~= old then M.publish(backup, old) end
    end
    M.publish(path, text)
end

function M.clone(value)
    return json.decode(json.encode(value))
end

return M
