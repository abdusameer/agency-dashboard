# Lume connections: Slack and other MCP servers

Lume can search and read outside services for the person who is asking. Each staff member connects **their own** account in **Settings → Lume & data → My connections**. Nobody can use someone else's connection. Removing someone from the workspace deletes their saved connections and signs them out.

Lume only reads through these connections. It can't post, send, schedule, react, upload, or change anything in a connected service. When you ask for a Slack reply or an email, Lume writes a draft for you to paste. The only things Lume saves are workspace records (tasks, events, client log entries), and each one is shown as a preview that waits for your **Confirm**.

## Supported connection types

| Type (`auth`) | How a person connects | Credential stored | Renewal |
| --- | --- | --- | --- |
| `slack` (built in) | **Connect Slack** opens Slack's own sign-in (OAuth 2.0 user flow with PKCE) and returns to Settings | Slack user token, plus a refresh token if your Slack app uses token rotation | Refreshed automatically when it is about to expire. If refresh fails, the person is asked to reconnect |
| `bearer` | Paste a personal access token issued by the provider into the password field in Settings | That token | None. When it expires, the person reconnects with a new token |
| `none` | Click **Connect** (the server needs no credential) | Nothing secret | n/a |

All servers must be **remote MCP servers over Streamable HTTP at an `https://` address**. Local (stdio) MCP servers and SSE-only servers aren't supported. Run them behind a hosted Streamable HTTP endpoint instead. Providers that require their own interactive OAuth sign-in (other than Slack) need a small adapter like the Slack one in `server/lume/connections.ts`. Until then, use the provider's personal access token with `bearer` if it offers one.

## Which tools Lume can use

- **Slack:** only tools whose names start with `slack_search_` or `slack_read_`, such as searching public messages and reading a channel or thread. Every write tool (`slack_send_message`, scheduling, canvases, reactions, uploads, channel creation) is filtered out before Lume sees the list. The connection asks Slack for the user scopes `search:read.public` and `channels:history` only, so Slack itself also limits reads to public channels.
- **Other servers:** only the tool names listed in that server's `readTools`. The server may offer more tools, but Lume never sees or calls them. A connection is refused if none of the listed tools exist.

When it answers, Lume first lists the connected accounts (`list_connections`). Then it calls `read_connection` with a provider, a permitted tool and its arguments. Results are capped at 18,000 characters per call and labelled with the service as a source in the chat.

## Slack setup (once, by an owner)

1. At api.slack.com, create (or reuse) an **internal** Slack app in the Lumera workspace. Slack allows MCP only for internal or directory-published apps.
2. **OAuth & Permissions → Redirect URLs:** add `<APP_URL>/app/settings/lume`, where `APP_URL` includes the site's base path. Examples:
   - Hosted: `https://lumeracreativecrm.dev/app/settings/lume`
   - Local: `http://localhost:5173/app/settings/lume`
3. **User Token Scopes:** add `search:read.public` and `channels:history`. Add no bot scopes.
4. Optional: turn on **token rotation**. Lume then stores the refresh token and renews automatically.
5. Put the app's **Client ID** and **Client Secret** on the server:
   - Local: in `.env` as `SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET`.
   - Hosted on Supabase: Dashboard → Project Settings → Edge Functions → Secrets.
   - Never paste them into chat or commit them.
6. If your Slack workspace requires app approval, a Slack admin approves the app.
7. Each person then clicks **Connect Slack** in Settings → Lume & data and approves with their own work account. **Disconnect** deletes the saved token. People can also revoke the app from Slack.

Slack's details: MCP endpoint `https://mcp.slack.com/mcp`, sign-in at `https://slack.com/oauth/v2_user/authorize`, and token exchange at `https://slack.com/api/oauth.v2.user.access` ([Slack MCP server docs](https://docs.slack.dev/ai/slack-mcp-server/)).

## Adding another MCP server

Set `LUME_MCP_SERVERS` on the server to a JSON array. Example:

```json
[
  {
    "id": "docs",
    "label": "Company docs",
    "url": "https://docs.example.com/mcp",
    "auth": "bearer",
    "readTools": ["search_docs", "get_doc"]
  }
]
```

- `id`: lowercase letters, digits, `-` or `_` (up to 50 characters). It must be unique, and `slack` is taken.
- `label`: the name shown in Settings.
- `url`: an `https://` Streamable HTTP endpoint with no username, password, query string or `#fragment`. Requests never follow redirects and time out after 15 seconds.
- `auth`: `bearer` (each person pastes their own token) or `none`.
- `readTools`: the exact names of tools Lume may call. **Only list tools that read.** Check each tool's description with the provider. Anything listed here is callable by Lume for every connected person.

The server checks the list when it starts. A malformed entry stops the connection settings from loading, so check the JSON. Restart the server, or redeploy the Supabase function, after changing it.

**Write access:** no connection type lets Lume write to an outside service. Adding a write tool to `readTools` would bypass the confirm-first rule, so don't. If you want Lume to post or send, that needs a separate change with a preview-and-confirm step, like the client log entries.

## Keeping credentials private

- Tokens are encrypted with AES-256-GCM before they are saved (`mcp_connections.credential`). The key is derived from `BETTER_AUTH_SECRET` and tied to the workspace, the person, the provider and the server URL. A copied row can't be used for another person or another server. Rotating `BETTER_AUTH_SECRET` means everyone reconnects.
- Tokens are never sent to the browser, written to logs, included in exports, or sent to Claude. Only the text a tool returns is sent to Claude.
- The Slack sign-in "state" is encrypted, expires after 10 minutes, and only completes for the person who started it.
- Row-level security is enabled on `mcp_connections`, like every other table.

## Tests

`npm run test:mcp` runs against a simulated Slack and a simulated `docs` server. Nothing real is contacted. It covers:

- Slack's authorization URL (PKCE, redirect, scopes)
- the return to Settings and the code exchange
- token renewal
- a permitted search
- write tools filtered out
- a bearer-token server listing and reading
- refusal of unlisted tools
- the other staff member being unable to use the connection
- disconnect
- deletion when someone is removed from the workspace
