# Connect your AI tools

Every tool connects the same way: to Warden's MCP endpoint, with an agent key
you create under **Agents → New agent**. Create one agent per tool, so each has
its own rules and you can revoke one without touching the others.

| Tool                                         | Runs where          | Works with a Warden on…           |
| -------------------------------------------- | ------------------- | --------------------------------- |
| Claude Code                                  | your computer       | localhost, your network, anywhere |
| Claude Desktop (config file)                 | your computer       | localhost, your network, anywhere |
| Cursor, VS Code, Windsurf, Codex CLI         | your computer       | localhost, your network, anywhere |
| Claude.ai and Claude apps (custom connector) | Anthropic's servers | the public internet only          |
| ChatGPT                                      | OpenAI's servers    | the public internet only          |

Below, `https://warden.example.com` stands for your `WARDEN_PUBLIC_URL`, and
`wdn_…` for the agent key.

## Claude Code

```bash
claude mcp add --transport http warden https://warden.example.com/mcp \
  --header "Authorization: Bearer wdn_…"
```

Run `/mcp` inside Claude Code to check that it connected and to see the tools.

## Claude Desktop

Settings → Developer → Edit Config, then add Warden through the `mcp-remote`
bridge, which runs locally and reaches a Warden on your own machine or network:

```json
{
  "mcpServers": {
    "warden": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://warden.example.com/mcp",
        "--header",
        "Authorization:${WARDEN_KEY}"
      ],
      "env": { "WARDEN_KEY": "Bearer wdn_…" }
    }
  }
}
```

Restart Claude Desktop. The same snippet is on the agent's page in Warden,
filled in for you when you create the key.

## Cursor, VS Code, Windsurf and other MCP clients

Clients that speak Streamable HTTP take the URL and a header directly:

```json
{
  "mcpServers": {
    "warden": {
      "type": "http",
      "url": "https://warden.example.com/mcp",
      "headers": { "Authorization": "Bearer wdn_…" }
    }
  }
}
```

For clients that only run local commands, use the `mcp-remote` form above.

## Claude.ai (custom connector)

Claude.ai connects from Anthropic's servers, so Warden must be reachable on the
public internet over HTTPS (see [Reaching Warden from the internet](#reaching-warden-from-the-internet)).

1. Settings → Connectors → **Add custom connector**.
2. URL: `https://warden.example.com/mcp`.
3. Under **Request headers**, add `Authorization` with the value
   `Bearer wdn_…` — including the word `Bearer` and the space.

Request headers are a beta option and may not show on every plan. Where it is
missing, use the key-in-address form described for ChatGPT below.

## ChatGPT

ChatGPT connects from OpenAI's servers and cannot send a custom header, so it
needs Warden on the public internet _and_ the key in the address.

1. Set `WARDEN_KEY_IN_URL=true` in `.env` and restart Warden.
2. In ChatGPT, add a custom MCP server (Settings → Apps / Plugins → add your
   own; the menu has moved between releases).
3. URL: `https://warden.example.com/mcp/wdn_…`. Authentication: **None**.

Treat that address as the key: anyone who has it can act as that agent, within
its rules. Give the ChatGPT agent tight rules, keep approval on anything that
writes, and delete the agent in Warden if the address leaks.

## Reaching Warden from the internet

Only needed for Claude.ai and ChatGPT. Pick one:

- **Tailscale Funnel**: `tailscale funnel --bg 3000` publishes Warden at your
  machine's `*.ts.net` address with HTTPS.
- **Cloudflare Tunnel**: `cloudflared tunnel --url http://localhost:3000`, or a
  named tunnel on your own domain.
- **Your own domain**: the bundled Caddy (`docker compose --profile https up -d`).

Set `WARDEN_PUBLIC_URL` to that address. Everything except `/mcp` still needs
the console password, and a request without a valid agent key gets nothing —
but you are now running an internet-facing service holding live credentials.
Keep Warden updated, use a long console password, and set
`WARDEN_TRUSTED_PROXY=true` behind a proxy that overwrites `X-Real-IP` with the client address so repeated bad
keys are throttled per client.
