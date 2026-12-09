# Discord Status Embed

The Discord bot can keep a status message in a channel, updated every minute, with the server's status, players, connect command and next restart.
To add it, type `/status add` in a channel where the bot can send messages. To remove it, use `/status remove`.

Each server has its own bot: its **Settings → Discord** (the bot token, the Discord server ID, a channel for warnings, and the status message's two JSON boxes). The host can turn Discord status off for every server in **Host area → Extensions → Discord status**.


## Placeholders
These are replaced every time the embed updates:
- `{{serverName}}`: The server name from *Settings > General*.
- `{{serverAddress}}`: The public `ip:port` players connect to, like `203.0.113.10:27015`. Shows `unknown` until the server has connected to Steam after a start.
- `{{serverJoinUrl}}`: A `steam://connect/ip:port` link. Discord doesn't allow `steam://` links in buttons or as the embed URL, so use `connect {{serverAddress}}` in the text instead.
- `{{serverClients}}`: Players online.
- `{{serverMaxClients}}`: The server's player slots.
- `{{statusColor}}`: A hex color from the config JSON, for the current status.
- `{{statusString}}`: The status text from the config JSON.
- `{{uptime}}`: How long the server has been online, like `1 hr, 50 mins`.
- `{{nextScheduledRestart}}`: When the next scheduled restart is, like `in 2 hrs, 48 mins`.


## Embed JSON
The embed itself. It must be valid Discord embed JSON; [discohook.org](https://discohook.org/) is a handy editor (click `JSON Data Editor` at the bottom and paste it inside `embeds: [...]`).
You don't need `color` or `footer`, gmAdmin sets those.

> [!IMPORTANT]
> gmAdmin can't fully check the embed until it sends it to Discord. If it doesn't show up, look for errors on the *System Logs* page.

The default:
```json
{
    "title": "{{serverName}}",
    "description": "You can change this message in the server's Settings › Discord, and edit everything from it (except footer).",
    "fields": [
        {
            "name": "> STATUS",
            "value": "```\n{{statusString}}\n```",
            "inline": true
        },
        {
            "name": "> PLAYERS",
            "value": "```\n{{serverClients}}/{{serverMaxClients}}\n```",
            "inline": true
        },
        {
            "name": "> CONSOLE CONNECT COMMAND",
            "value": "```\nconnect {{serverAddress}}\n```"
        },
        {
            "name": "> NEXT RESTART",
            "value": "```\n{{nextScheduledRestart}}\n```",
            "inline": true
        },
        {
            "name": "> UPTIME",
            "value": "```\n{{uptime}}\n```",
            "inline": true
        }
    ]
}
```

You can add `"image": { "url": "https://..." }` and `"thumbnail": { "url": "https://..." }` with your own pictures.


## Embed Config JSON
The status texts and colors, and up to 5 link buttons.
Button URLs must start with `http://`, `https://` or `discord://`. For a button emoji, use a normal emoji character or a custom emoji ID from your server (type the emoji in Discord with a `\` in front and send it to see its full code, like `<:name:1062339910654246964>`).

```json
{
    "onlineString": "🟢 Online",
    "onlineColor": "#0BA70B",
    "partialString": "🟡 Partial",
    "partialColor": "#FFF100",
    "offlineString": "🔴 Offline",
    "offlineColor": "#A70B28",
    "buttons": [
        {
            "emoji": "💬",
            "label": "Our Discord",
            "url": "https://discord.gg/your-invite"
        },
        {
            "emoji": "🌐",
            "label": "Website",
            "url": "https://example.com"
        }
    ]
}
```
