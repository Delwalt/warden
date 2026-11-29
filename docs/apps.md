# Writing an app definition

An app is one JSON file. Warden reads every definition on each request, so a
new or changed app takes effect without a restart. Built-in apps live in
[`apps/`](../apps/); apps you add from the console are saved in the
`custom-apps` folder beside the database. The fastest way to start is to copy a
built-in file, such as [`apps/slack.json`](../apps/slack.json).

To put an existing MCP server behind Warden, you do not need a definition: use
**Apps → Add app → Add a custom app → MCP server**.

## Shape

```json
{
  "id": "acme",
  "metadata": {
    "name": "Acme",
    "description": "Read and file Acme tickets.",
    "icon": "ticket",
    "version": "1.0.0",
    "homepage": "https://acme.example.com"
  },
  "toolPrefix": "acme_",
  "authentication": {
    "type": "bearer",
    "helpUrl": "https://acme.example.com/settings/tokens"
  },
  "tools": [
    {
      "name": "acme_list_tickets",
      "description": "List open tickets, newest first.",
      "parameters": {
        "limit": { "type": "integer", "description": "How many to return." }
      },
      "execution": {
        "method": "GET",
        "url": "https://api.acme.example.com/v1/tickets",
        "headers": { "Authorization": "Bearer {{auth}}" },
        "query": { "limit": "{{parameters.limit}}" },
        "select": {
          "items": "tickets",
          "fields": ["id", "title", "owner.name"]
        }
      }
    },
    {
      "name": "acme_create_ticket",
      "description": "File a ticket.",
      "approval": "required",
      "parameters": {
        "title": {
          "type": "string",
          "description": "One line.",
          "required": true
        },
        "body": {
          "type": "string",
          "description": "Details.",
          "sensitive": true
        }
      },
      "execution": {
        "method": "POST",
        "url": "https://api.acme.example.com/v1/tickets",
        "headers": { "Authorization": "Bearer {{auth}}" },
        "body": {
          "title": "{{parameters.title}}",
          "body": "{{parameters.body}}"
        }
      }
    }
  ]
}
```

## Fields

**`id`** — lowercase letters, digits, `-` and `_`. It must not match a built-in
app.

**`toolPrefix`** — every tool name must start with it. A second account of the
same app gets its own prefix (`acme_work_list_tickets`), which is why tool names
are built from it.

**`authentication.type`**

| Type     | What the person adds            | In the request                                                                |
| -------- | ------------------------------- | ----------------------------------------------------------------------------- |
| `none`   | nothing                         | —                                                                             |
| `bearer` | a token                         | wherever you put `{{auth}}`, with the scheme you write (`Bearer`, `token`, …) |
| `apiKey` | a key                           | wherever you put `{{auth}}`                                                   |
| `oauth2` | an OAuth client, then a sign-in | `{{auth}}` is the access token, refreshed for you                             |

`oauth2` also takes `authorizationUrl`, `tokenUrl`, `scopes`, and optionally
`authorizationParams`, `pkce`, `tokenEndpointAuth`, `revocationUrl` and
`accountChooser`. The callback is `<WARDEN_PUBLIC_URL>/api/oauth/callback`
unless you set `redirectUri`. `help` and `helpUrl` on `bearer`/`apiKey` are
shown beside the token field.

**`identity`** — optional request that tells Warden which account a credential
belongs to, so two accounts of one app cannot be mixed up:
`{ "method": "GET", "url": "…/me", "headers": {…}, "show": "login", "key": "id" }`.

**`connection.fields`** — optional settings a person can change per account.
Today that is a base URL, for apps that live at more than one address:
`{ "baseUrl": { "type": "baseUrl", "label": "Server address", "default": "https://…" } }`.
Tool URLs that start with the default are rebased onto the person's value.

## Tools

**`parameters`** — each has a `type` (`string`, `number`, `integer`, `boolean`,
`array`, `object`) and a `description`, and may add:

- `required: true`
- `enum: [...]`
- `items: { "type": … }` — required for arrays
- `sensitive: true` — redacted in the audit log
- `segment: true` — a string that is one URL path segment, so `/` is encoded
- `encoding: "base64"` — the agent sends plain text, the provider gets base64
- `format: "file"` — an object of `{ name, mimeType, data }`

**`approval: "required"`** — the call is held for a person even when a rule
allows it. Use it for anything public or irreversible.

**`execution`** is an HTTP request or an MCP call.

- HTTP: `method`, `url`, and optional `headers`, `query`, `body`. Write
  `{{parameters.name}}` and `{{auth}}` anywhere in them. A parameter left empty
  drops its query key. `select` keeps only the named fields of the response (dot
  paths; `items` names the array inside an envelope), which keeps answers small
  for the model. `GET` tools count as reads; everything else as writes.
- MCP: `{ "mcp": { "url": "…", "tool": "server_tool_name", "readOnly": true } }`.
  Needs `bearer` or `none` authentication.

URLs must use `https`, or `http` to a private address (localhost, a private IP,
a `.local` name, or a single-label name such as a Docker service).

## Checking a definition

Paste it into **Add a custom app → Definition file**: Warden names the first
problem it finds. In a checkout, `npm test` also validates everything in
`apps/`.
