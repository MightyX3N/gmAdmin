-- gmAdmin companion addon. Installed and updated by gmAdmin every time it starts the server.
-- Do not edit, your changes are replaced on the next start.

GMADMIN = GMADMIN or {}
if file.Exists("gmadmin/sh_version.lua", "LUA") then
    if SERVER then AddCSLuaFile("gmadmin/sh_version.lua") end
    include("gmadmin/sh_version.lua")
end

if SERVER then
    resource.AddFile("materials/gmadmin/icons.png")
    resource.AddFile("materials/gmadmin/logo.png")
    resource.AddFile("sound/gmadmin/warning_open.mp3")
    resource.AddFile("sound/gmadmin/warning_pulse.mp3")

    AddCSLuaFile("gmadmin/sh_shared.lua")
    AddCSLuaFile("gmadmin/cl_ui.lua")
    AddCSLuaFile("gmadmin/cl_menu.lua")

    include("gmadmin/sh_shared.lua")
    include("gmadmin/sv_core.lua")
    include("gmadmin/sv_logger.lua")
    include("gmadmin/sv_map.lua")
    include("gmadmin/sv_players.lua")
    include("gmadmin/sv_admins.lua")
else
    include("gmadmin/sh_shared.lua")
    include("gmadmin/cl_ui.lua")
    include("gmadmin/cl_menu.lua")
end
