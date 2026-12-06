-- Converts Garry's Mod Lua syntax (!=, !, &&, ||, //, /* */, continue) to plain Lua, outside strings and comments
local M = {}
function M.convert(src)
    local out, i, n = {}, 1, #src
    local function emit(s) out[#out + 1] = s end
    -- block tracking for `continue`: each loop body gets its own label
    local stack, pendingLoop, labelN = {}, false, 0
    while i <= n do
        local c, c2 = src:sub(i, i), src:sub(i, i + 1)
        if c2 == "--" then
            local lvl = src:match("^%-%-%[(=*)%[", i)
            if lvl then
                local close = "]" .. lvl .. "]"
                local e = src:find(close, i, true) or n
                emit(src:sub(i, e + #close - 1)) i = e + #close
            else
                local e = src:find("\n", i, true) or n + 1
                emit(src:sub(i, e - 1)) i = e
            end
        elseif c2 == "//" then
            local e = src:find("\n", i, true) or n + 1
            emit("--" .. src:sub(i + 2, e - 1)) i = e
        elseif c2 == "/*" then
            local e = src:find("*/", i + 2, true) or n
            emit("--[==[" .. src:sub(i + 2, e - 1) .. "]==]") i = e + 2
        elseif c == '"' or c == "'" then
            local j = i + 1
            while j <= n do
                local d = src:sub(j, j)
                if d == "\\" then j = j + 2 elseif d == c then break else j = j + 1 end
            end
            emit(src:sub(i, j)) i = j + 1
        elseif c == "[" and src:match("^%[=*%[", i) then
            local lvl = src:match("^%[(=*)%[", i)
            local close = "]" .. lvl .. "]"
            local e = src:find(close, i, true) or n
            emit(src:sub(i, e + #close - 1)) i = e + #close
        elseif c2 == "!=" then emit("~=") i = i + 2
        elseif c2 == "&&" then emit(" and ") i = i + 2
        elseif c2 == "||" then emit(" or ") i = i + 2
        elseif c == "!" then emit(" not ") i = i + 1
        else
            local word = src:match("^[%a_][%w_]*", i)
            local prev = src:sub(i - 1, i - 1)
            if word and (prev == "." or prev == ":") then
                emit(word) i = i + #word
            elseif word then
                if word == "for" or word == "while" then
                    pendingLoop = true
                    emit(word)
                elseif word == "do" then
                    stack[#stack + 1] = { loop = pendingLoop }
                    pendingLoop = false
                    emit(word)
                elseif word == "if" or word == "function" or word == "repeat" then
                    stack[#stack + 1] = { kind = word }
                    emit(word)
                elseif word == "until" then
                    table.remove(stack)
                    emit(word)
                elseif word == "end" then
                    local b = table.remove(stack)
                    if b and b.label then emit("::" .. b.label .. ":: ") end
                    emit(word)
                elseif word == "continue" then
                    local target
                    for k = #stack, 1, -1 do if stack[k].loop then target = stack[k] break end end
                    if target then
                        if not target.label then labelN = labelN + 1 target.label = "continue_" .. labelN end
                        emit("goto " .. target.label)
                    else
                        emit(word)
                    end
                else
                    emit(word)
                end
                i = i + #word
            else
                emit(c) i = i + 1
            end
        end
    end
    return table.concat(out)
end
function M.dofile(path)
    local f = assert(io.open(path))
    local src = f:read("*a")
    f:close()
    local fn = assert(loadstring(M.convert(src), "@" .. path))
    return fn()
end
return M
