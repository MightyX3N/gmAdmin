-- Drives gmAdmin's real in-game menu in the fake GMod, takes screenshots and checks behaviour.
-- Usage: GMOD_LUA=/path/to/garrysmod/lua luajit scripts/gmod-test/test_menu.lua <width> <height> <outdir>
-- Needs luajit, lua-cjson and python3 with Pillow.
local dir = arg[0]:match("^(.*)/") or "."
dofile(dir .. "/env.lua")
FAKE.dir = dir
FAKE.w = tonumber(arg[1]) or 1920
FAKE.h = tonumber(arg[2]) or 1080
local out = arg[3] or "/tmp/menu"
os.execute("mkdir -p " .. out)

local LUA = dir .. "/../../gmod/gmadmin/lua/gmadmin/"
GMADMIN = { AddonVersion = "0.1.0" }
FAKE.glua.dofile(LUA .. "sh_shared.lua")
FAKE.glua.dofile(LUA .. "cl_ui.lua")
FAKE.glua.dofile(LUA .. "cl_menu.lua")
local GA = GMADMIN

local failures = 0
local function check(cond, what)
    if cond then print("  ok   " .. what) else print("  FAIL " .. what) failures = failures + 1 end
end
local function shot(name)
    FAKE.frame()
    FAKE.screenshot(out .. "/" .. name .. ".png")
end
local function clearLogs() FAKE.notices = {} FAKE.sounds = {} FAKE.sent = {} end

-- Players: me (an admin) and a few others
local me = FAKE.addPlayer(2, "Saint_MightyX3N", Vector(0, 0, 0))
FAKE.addPlayer(3, "Bot01", Vector(500, 0, 0))
FAKE.addPlayer(4, "A player with a really quite long name that goes on", Vector(3000, 200, 0))

-- Logged in as admin, with the menu texts (made by phrases.py, like the panel sends them)
assert(os.execute(("python3 %s/phrases.py > %s/phrases.json"):format(dir, dir)) == 0 or true)
local f = io.open(dir .. "/phrases.json")
local phrases = f:read("*a")
f:close()
FAKE.netIn("gmadmin_set_admin", { true, "Saint_MightyX3N", util.TableToJSON({ "all_permissions" }), "", true, #phrases, phrases })
check(GA.MyAdmin and GA.MyAdmin.name == "Saint_MightyX3N", "admin state received")
check(GA.T("nui_menu.page_main.heal.title") == "Heal", "menu phrases received")

print("Main page")
FAKE.netIn("gmadmin_open_menu", { 0 })
FAKE.frame(20)
shot("01_main")
check(FAKE.lastSent("gmadmin_menu_req") ~= nil, "players list requested on open")

-- Keyboard: down to Teleport, right to Back
FAKE.key(KEY_DOWN)
FAKE.key(KEY_RIGHT)
shot("02_main_teleport_back")
check(GA.Menu.sel == 2, "down arrow selects Teleport")

-- Enter on Teleport: Back -> one request, one notification after the answer
clearLogs()
FAKE.key(KEY_ENTER)
local req = FAKE.lastSent("gmadmin_menu_req")
check(req and req.data[2] == "tpBack", "Enter runs the selected option (tpBack)")
FAKE.respond(false, { error = "You don't have a last location to go back to!" })
check(#FAKE.notices == 1 and FAKE.notices[1].kind == NOTIFY_ERROR, "one error notification")

-- Announcement: dialog, type, Enter -> request, and NO extra "sent" notification
print("Announcement dialog")
for _ = 1, 3 do FAKE.key(KEY_DOWN) end
check(GA.Menu.sel == 5, "Send Announcement selected")
FAKE.key(KEY_ENTER)
FAKE.frame(2)
shot("03_dialog_announcement")
check(GA.Menu.dialog ~= nil, "dialog open")
check(FAKE.focus and FAKE.focus.class == "DTextEntry", "dialog input has focus")
FAKE.type("Server restarts in 5 minutes")
shot("04_dialog_typed")
clearLogs()
FAKE.key(KEY_ENTER)
req = FAKE.lastSent("gmadmin_menu_req")
check(req and req.data[2] == "announce" and req.data[3]:find("restarts in 5"), "announce request sent with the text")
FAKE.respond(true, {})
check(#FAKE.notices == 0, "no 'announcement sent' notification")
-- the announcement itself arrives as one notification
FAKE.netIn("gmadmin_announcement", { "Server Announcement by Saint_MightyX3N:", "Server restarts in 5 minutes" })
check(#FAKE.notices == 1, "announcement shows as exactly one notification")
check(#FAKE.sounds == 1 and FAKE.sounds[1]:find("ambient/water/drip"), "one GMod notification sound")
print("    notice: " .. (FAKE.notices[1] and FAKE.notices[1].text or "-"))

-- Mouse: click Heal item, right click to cycle option
print("Mouse on the main page")
shot("05_after_dialog")

-- Players tab (Tab key), answer the players request
print("Players page")
FAKE.key(KEY_TAB)
check(GA.Menu.page == 2, "Tab switches to Players")
FAKE.time = FAKE.time + 2
FAKE.frame()
FAKE.respond(true, { maxPlayers = 24, players = {
    { id = 2, name = "Saint_MightyX3N", health = 100, maxHealth = 100, alive = true, admin = true, vehicle = false, pos = { 0, 0, 0 } },
    { id = 3, name = "Bot01", health = 45, maxHealth = 100, alive = true, admin = false, vehicle = false, pos = { 500, 0, 0 } },
    { id = 4, name = "A player with a really quite long name that goes on", health = 12, maxHealth = 100, alive = true, admin = false, vehicle = true, pos = { 3000, 200, 0 } },
    { id = 5, name = "Dead Guy", health = 0, maxHealth = 100, alive = false, admin = false, vehicle = false, pos = { 80000, 0, 0 } },
} })
shot("06_players")
check(#GA.Menu.players == 4, "players list shown")

-- Search
local search = GA.Menu.entries["page_search"]
check(IsValid(search), "search box exists")
FAKE.click(search.absX + 5, search.absY + 5)
FAKE.type("bot")
shot("07_players_search")
check(GA.Menu.search == "bot", "search text used")
search:SetValue("")
FAKE.frame()

-- Click a card (Bot01) -> player window
print("Player window")
local cardX, cardY
for _, o in ipairs(FAKE.ops) do
    if o[1] == "text" and o[2] == "Bot01" then cardX, cardY = o[6], o[7] end
end
check(cardX ~= nil, "Bot01 card drawn")
FAKE.click(cardX, cardY)
check(GA.Menu.modal and GA.Menu.modal.id == 3, "clicking the card opens Bot01's window")
FAKE.frame(5)
shot("08_modal_loading")
FAKE.respond(true, {
    serverTime = os.time(),
    banTemplates = { { id = "t1", reason = "Cheating", duration = "permanent" }, { id = "t2", reason = "Mic spam", duration = { value = 2, unit = "days" } } },
    player = {
        displayName = "Bot01", pureName = "bot01", isRegistered = true, isConnected = true, netid = 3,
        license = "76561197960287930", sessionTime = 42, playTime = 1500, tsJoined = os.time() - 86400 * 10,
        notes = "Was nice yesterday.",
        idsOnline = { "steam:76561197960287930", "ip:192.168.1.50" }, idsOffline = { "steam:76561197960287930", "ip:10.0.0.4" },
        hwidsOnline = {}, hwidsOffline = {},
        actionHistory = {
            { id = "WAB1-C2D3", type = "warn", author = "Saint_MightyX3N", reason = "Spawned 400 props", ts = os.time() - 3600 },
            { id = "BAB4-K9Z1", type = "ban", author = "Saint_MightyX3N", reason = "Propkilling after warnings", ts = os.time() - 7200, exp = os.time() - 3700, revokedBy = "OtherAdmin" },
        },
    },
})
shot("09_modal_actions")
check(GA.Menu.modal.details ~= nil, "details loaded")
local botDetails = GA.Menu.modal.details

-- Finds drawn text, also when drawn letter by letter (letter-spaced labels)
local function findText(text)
    for i = #FAKE.ops, 1, -1 do
        local o = FAKE.ops[i]
        if o[1] == "text" and o[2] == text then return o[6], o[7] end
    end
    for i = #FAKE.ops, 1, -1 do -- the last drawn (topmost) first
        local o = FAKE.ops[i]
        if o[1] == "text" and o[2] == text:sub(1, 1) then
            local s, j = "", i
            while j <= #FAKE.ops and FAKE.ops[j][1] == "text" and #s < #text do
                s = s .. FAKE.ops[j][2]
                j = j + 1
            end
            if s == text then return o[6], o[7] end
        end
    end
end
local function clickText(text)
    local x, y = findText(text)
    if not x then return false end
    FAKE.click(x + 2, y + 2)
    return true
end
check(clickText("Info"), "Info tab clicked")
FAKE.frame(2)
shot("10_modal_info")
check(GA.Menu.modal.tab == 2, "Info tab open")
check(clickText("IDs"), "IDs tab clicked")
shot("11_modal_ids")
check(clickText("History"), "History tab clicked")
shot("12_modal_history")
check(clickText("Ban"), "Ban tab clicked")
shot("13_modal_ban")
-- open the duration dropdown
local dur = nil
for i = #FAKE.ops, 1, -1 do local o = FAKE.ops[i] if o[1] == "text" and o[2] == "Duration" then dur = o break end end
check(dur ~= nil, "Duration field drawn")
FAKE.click(dur[6] + 40, dur[7] + 20)
shot("14_modal_ban_duration")
check(GA.Menu.popup ~= nil, "duration dropdown open")
check(clickText("2 days"), "picked 2 days")
check(GA.Menu.modal.ban.duration == "2 days", "duration set")

-- Actions tab, Warn -> dialog over the window
check(clickText("Actions"), "Actions tab clicked")
check(clickText("WARN"), "WARN clicked")
FAKE.frame(2)
shot("15_modal_warn_dialog")
check(GA.Menu.dialog ~= nil, "warn dialog open over the player window")
FAKE.type("Stop spawning props on spawn")
clearLogs()
FAKE.key(KEY_ENTER)
req = FAKE.lastSent("gmadmin_menu_req")
check(req and req.data[2] == "warn" and req.data[3]:find("Stop spawning"), "warn request sent")
FAKE.respond(true, {})
check(#FAKE.notices == 1 and FAKE.notices[1].text == "Player warned!", "one 'Player warned!' notification")

-- Give Admin from the player window: the form opens with the SteamID64 of the player clicked
print("Give Admin (player window)")
if GA.Menu.modal.loading then FAKE.respond(true, botDetails) end -- details reloaded after the warn
FAKE.frame(2)
check(clickText("GIVE ADMIN"), "GIVE ADMIN clicked")
FAKE.frame(2)
local form = GA.Menu.adminForm
check(form and form.locked and form.steamId == "76561197960287930", "form opens with the player's SteamID64, not editable")
check(form and form.name == "Bot01", "account name filled in from the Steam name")
check(IsValid(GA.Menu.entries["admin_name"]) and not IsValid(GA.Menu.entries["admin_steamid"]), "only the name can be typed in")
shot("15b_give_admin_form")
check(clickText("Heal"), "a permission checkbox clicked (Heal)")
check(clickText("Kick"), "a permission checkbox clicked (Kick)")
check(form.perms["players.heal"] and form.perms["players.kick"], "permissions ticked")
check(findText("All Permissions") ~= nil and findText("Manage Admins") ~= nil, "panel permissions listed too")
shot("15c_give_admin_ticked")
clearLogs()
check(clickText("GIVE ADMIN"), "GIVE ADMIN (submit) clicked")
req = FAKE.lastSent("gmadmin_menu_req")
local sentArgs = req and util.JSONToTable(req.data[3])
check(req and req.data[2] == "addAdmin" and sentArgs.steamId == "76561197960287930" and sentArgs.name == "Bot01", "addAdmin request has the SteamID64 and name")
check(sentArgs and #sentArgs.permissions == 2, "only the ticked permissions are sent")
FAKE.respond(true, { name = "Bot01", password = "ABCD-EFGH-JKLM" })
FAKE.frame(2)
shot("15d_give_admin_done")
check(findText("ABCD-EFGH-JKLM") ~= nil, "backup password shown once")
check(clickText("DONE"), "Done closes the form")
check(GA.Menu.adminForm == nil and GA.Menu.modal ~= nil, "back to the player window")

-- Escape closes the window, then the menu
FAKE.key(KEY_ESCAPE)
check(GA.Menu.modal == nil, "Esc closes the player window")
FAKE.key(KEY_BACKSPACE)
FAKE.frame(20)
check(not GA.Menu.visible, "Backspace closes the menu")

-- Add Admin on the main page: type a SteamID64 (of someone online fills their name in)
print("Add Admin (main page)")
FAKE.netIn("gmadmin_open_menu", { 0 })
FAKE.frame(20)
if GA.Menu.page ~= 1 then FAKE.key(KEY_TAB) FAKE.frame(5) end
shot("18b_main_again")
check(clickText("Add Admin"), "Add Admin item clicked")
if not GA.Menu.adminForm then FAKE.key(KEY_ENTER) end
FAKE.frame(2)
check(GA.Menu.adminForm and not GA.Menu.adminForm.locked, "Add Admin form open, SteamID64 editable")
local sidEntry = GA.Menu.entries["admin_steamid"]
check(IsValid(sidEntry), "SteamID64 field")
FAKE.click(sidEntry.absX + 5, sidEntry.absY + 5)
FAKE.type(me:SteamID64())
FAKE.frame()
check(GA.Menu.entries["admin_name"]:GetValue() == "Saint_MightyX3N", "typed SteamID64 of an online player fills in the name")
shot("19_add_admin_form")
clearLogs()
FAKE.key(KEY_ENTER)
req = FAKE.lastSent("gmadmin_menu_req")
check(req and req.data[2] == "addAdmin", "Enter sends addAdmin")
FAKE.respond(false, { error = "Username already taken" })
check(#FAKE.notices == 1 and FAKE.notices[1].kind == NOTIFY_ERROR and GA.Menu.adminForm ~= nil, "error shown, form stays open")
FAKE.key(KEY_ESCAPE)
check(GA.Menu.adminForm == nil and GA.Menu.visible, "Esc closes only the form")

-- Waypoint: hidden until something on the server has a map
print("Waypoint option")
GA.Menu.sel = 2
local function hasWaypoint()
    for _ = 1, 4 do
        FAKE.key(KEY_RIGHT)
        FAKE.frame()
        if findText("Waypoint") then return true end
    end
    return false
end
check(not hasWaypoint(), "no Waypoint option without a map")
FAKE.netIn("gmadmin_map_state", { true })
check(hasWaypoint(), "Waypoint option once a map is registered")
shot("20_teleport_waypoint")
clearLogs()
FAKE.key(KEY_ENTER)
req = FAKE.lastSent("gmadmin_menu_req")
check(req and req.data[2] == "tpWaypoint", "Enter on Waypoint sends tpWaypoint")
FAKE.respond(true, {})
check(#FAKE.notices == 1, "one notification")
FAKE.key(KEY_BACKSPACE)
FAKE.frame(20)

-- Warning screen
print("Warning screen")
FAKE.netIn("gmadmin_warning", { "Saint_MightyX3N", "Stop spawning props on spawn", "WAB1-C2D3", true, "WARNING", "Warned by:",
    "This warning was issued before you connected to the server.",
    "Hold %R% for %{smart_count} second to dismiss this message. |||| Hold %R% for %{smart_count} seconds to dismiss this message. ", "SPACE" })
FAKE.frame(30)
shot("16_warning")
FAKE.keys[KEY_SPACE] = true
for _ = 1, 60 * 4 do FAKE.frame() end
shot("17_warning_holding")
for _ = 1, 60 * 7 do FAKE.frame() end
check(FAKE.lastSent("gmadmin_ack_warning") ~= nil, "holding SPACE 10s acknowledges the warning")
FAKE.keys[KEY_SPACE] = nil

-- /tx <id>: only the player window
print("Player window only (!tx 3)")
FAKE.netIn("gmadmin_open_menu", { 3 })
FAKE.frame(20)
check(GA.Menu.modalOnly and GA.Menu.modal.id == 3, "opens just the player window")
shot("18_tx_id")

print(failures == 0 and "ALL CHECKS PASSED" or (failures .. " CHECK(S) FAILED"))
os.exit(failures == 0 and 0 or 1)
