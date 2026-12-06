-- Installed by the "Hello World" gmAdmin plugin (garrysmod/addons/gmadmin_plugin_hello-world)

hook.Add("gmAdmin_Event_plugin_hello_world_click", "HelloWorld_Click", function(data)
    PrintMessage(HUD_PRINTTALK, ("[Hello World] %s clicked the button (%d clicks)"):format(data.by or "?", data.clicks or 0))
    print("[Hello World] click event from gmAdmin", data.clicks)
end)

concommand.Add("hello_world_ping", function(ply)
    if IsValid(ply) and not ply:IsAdmin() then return end
    GMADMIN.SendPluginEvent("hello-world", { message = "ping from the server", map = game.GetMap(), players = #player.GetAll() })
    print("[Hello World] ping sent to gmAdmin")
end)
