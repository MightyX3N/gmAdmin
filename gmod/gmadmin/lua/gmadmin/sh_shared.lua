local GA = GMADMIN

GA.NET = {
    announcement = "gmadmin_announcement",
    directMessage = "gmadmin_dm",
    warning = "gmadmin_warning",
    ackWarning = "gmadmin_ack_warning",
    setAdmin = "gmadmin_set_admin",
    menuRequest = "gmadmin_menu_req",
    menuResponse = "gmadmin_menu_resp",
    openMenu = "gmadmin_open_menu",
    notify = "gmadmin_notify",
    frozen = "gmadmin_frozen",
    drunk = "gmadmin_drunk",
    mapState = "gmadmin_map_state",
}

GA.COLOR = Color(76, 175, 230)
GA.COLOR_WARN = Color(255, 170, 60)
GA.COLOR_ERR = Color(255, 90, 90)

function GA.Print(...)
    MsgC(GA.COLOR, "[gmAdmin] ", color_white, ...)
    MsgN()
end

function GA.PrintError(...)
    MsgC(GA.COLOR, "[gmAdmin] ", GA.COLOR_ERR, ...)
    MsgN()
end

--- Fills %{name} placeholders, and picks the plural form of "a |||| b" texts
function GA.Format(text, vars)
    text = tostring(text or "")
    vars = vars or {}
    if text:find("||||", 1, true) then
        local parts = string.Explode("||||", text, false)
        local count = tonumber(vars.smart_count) or 1
        text = (count == 1) and parts[1] or (parts[2] or parts[1])
    end
    for k, v in pairs(vars) do
        text = text:Replace("%{" .. k .. "}", tostring(v))
    end
    return string.Trim(text)
end

function GA.HasPerm(perms, perm)
    if not istable(perms) then return false end
    for _, p in ipairs(perms) do
        if p == "all_permissions" or p == perm then return true end
    end
    return false
end
