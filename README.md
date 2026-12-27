# Submitator MCP server

Submit your own or your clients' products to web directories from Claude, ChatGPT or VS Code.

The server is at `https://mcp.submitator.com/mcp`, the same address for everyone. The account you sign in
with decides what your assistant works on:

- [Your own products](#your-own-products), with any [Submitator plan](https://submitator.com/#pricing).
- [Your clients' products](#agencies), with an agency account on the
  [white label plan](https://submitator.com/white-label). An agency can also run the server on its own
  machine, with this npm package and an API key.

## Your own products

Ask which of your listings are live, have a project submitted to more directories, or have the badge
installed on your site. You sign in with your Submitator account: there is nothing to install and no key to
copy.

- **claude.ai**: [open the connector dialog](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Submitator&connectorUrl=https%3A%2F%2Fmcp.submitator.com%2Fmcp)
  with the name and the URL filled in. The connector then works in Claude Desktop and the Claude phone
  apps too.
- **Claude Code**: add the server, then type `/mcp`, pick **submitator** and press **Authenticate**.

  ```sh
  claude mcp add --scope user --transport http submitator https://mcp.submitator.com/mcp
  ```

- **ChatGPT, Codex, VS Code and Cursor**: follow [the steps for your client](https://submitator.com/docs/personal-mcp).

| Tool | What it does |
|---|---|
| `whoami` | What this connection may do, how many projects you have and how many credits are free |
| `list_projects`, `get_project` | Your projects with their progress and credits, and what waits for you |
| `project_directories` | The directories for a project: suggested, open, locked with the reason, and the ones it is on |
| `preview_launch` | Free dry run of a submission: which directories, and the credits it takes and leaves |
| `add_directories` | Submits a project. Refuses unless the number and the code are the ones `preview_launch` gave for the same arguments |
| `list_listings` | A project's listings with their status and links |
| `get_badge`, `verify_badge` | The badge install text for a coding assistant, and a check of your site. Listings that stopped for a badge go out again once it is there |

- Each new directory takes one credit of the project's plan, and a rejected one gives it back. An All
  Directories plan has no credits to count.
- A submission cannot be withdrawn, so keep your client's approval prompt on for `add_directories`.
- Pick **Read only** at the sign-in for an assistant that only checks status.
- You create projects and buy plans in the [app](https://app.submitator.com). Your assistant never sees
  directory logins, passwords or payments.
- To disconnect an assistant, press **Disconnect** on the [MCP page](https://app.submitator.com/mcp) of the
  app.

## Agencies

On Submitator's white label plan your assistant creates a client project from a URL, shows which
directories it would reach, launches it on up to 50, 100 or 200 of them once you agree, and follows the
listings as they go live. The badge, the report and the client page carry your agency's brand. The server
calls the [Submitator API](https://submitator.com/docs) with your agency key and does nothing the API does not.

### What you need

- An agency account: [app.submitator.com/agency/start](https://app.submitator.com/agency/start).
- An API key from **Developers** in the agency console. With claude.ai or ChatGPT, the sign-in creates
  one (see [Remote server](#remote-server)).
  - A `sbm_test_` key is free from the day you create the agency. It runs in test mode: projects and
    listings are test data, nothing is submitted, and its test launches are not bought ones.
  - A `sbm_live_` key comes with your first purchase. Each `launch_project` spends one launch.

A launch covers 50, 100 or 200 directories: `launch_type` (`starter`, `growth` or `scale`) says which, and
without it a launch is of the largest size you have bought. While you have launches of more than one size
left, `launch_project` refuses a live launch that does not name one. The size is final: a project launched
on 50 directories cannot be raised to 200 later.

### Install

The package, and every config below that holds a key, is for agencies. For your own products
[sign in](#your-own-products) instead.

The package runs on your machine with `npx` (Node.js 20 or newer). Keep the key in your user-level
config, never in a file that lives in a repository.

**Claude Code** (user scope, so the key stays out of the project's `.mcp.json`)

```sh
claude mcp add --scope user submitator --env SUBMITATOR_API_KEY=sbm_test_... -- npx -y submitator-mcp
```

**Cursor** (`~/.cursor/mcp.json`, the user-level file)

```json
{
  "mcpServers": {
    "submitator": {
      "command": "npx",
      "args": ["-y", "submitator-mcp"],
      "env": { "SUBMITATOR_API_KEY": "sbm_test_..." }
    }
  }
}
```

**VS Code** (`~/.copilot/mcp-config.json`, the user-level file its Copilot chats read)

```json
{
  "mcpServers": {
    "submitator": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "submitator-mcp"],
      "env": { "SUBMITATOR_API_KEY": "sbm_test_..." },
      "tools": ["*"]
    }
  }
}
```

Copilot chats leave out a server in `.vscode/mcp.json` that asks for a key.

**Claude Desktop** (`claude_desktop_config.json`): the same block as Cursor, under `mcpServers`. Claude
Desktop starts servers in the disk root, so add `"SUBMITATOR_FILES_DIR": "/path/to/client/images"` to `env`
if you want to upload local images.

**Devin Desktop (formerly Windsurf), Cline and other MCP clients**: run `npx -y submitator-mcp` with
`SUBMITATOR_API_KEY` in its environment, or use the remote server below.

### Remote server

The remote server at `https://mcp.submitator.com/mcp` needs no install. There are two ways in: sign in to
Submitator, or send an agency key in a header.

#### claude.ai: sign in

1. In claude.ai, open **Customize > Connectors**, press **+ Add**, then **Add custom connector**.
2. Enter the name `Submitator` and the URL `https://mcp.submitator.com/mcp`, then press **Continue**, and
   once more if the dialog asks.
3. Under **Authentication** pick **Sign in now**, or **OAuth** if your dialog calls it that. As the OAuth
   client keep **Use Claude's published identity (Recommended)**, or **Claude's OAuth client (CIMD)**. Add
   no request headers and press **Add**. If Claude then shows **Connect**, press it.
4. Submitator's sign-in opens: log in to the agency console. If you also have a plan of your own, pick
   your agency first. The consent page names the client and its host (Claude, claude.ai). Pick **Test** or
   **Live** and **Full** or **Read only**, then press **Allow Claude**.
5. In a chat, open **+**, then **Connectors**, and switch Submitator on.

[This link](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Submitator&connectorUrl=https%3A%2F%2Fmcp.submitator.com%2Fmcp)
opens the dialog of step 1 with the name and the URL filled in.

The sign-in creates a key labelled `MCP: Claude` on the console's **Developers** page. Revoke it there
to disconnect: the next call asks to sign in again. Live needs an agency that has bought launches, so a
new agency gets Test only, and test mode submits nothing.

On Team and Enterprise plans an Owner adds the connector first, under **Organization settings >
Connectors**: **Add**, **Custom**, **Web**. Members then press **Connect** under **Customize >
Connectors**, and each of them signs in.

#### ChatGPT: sign in

1. In ChatGPT on the web, open **Plugins** ([chatgpt.com/plugins](https://chatgpt.com/plugins)), press
   the plus button, then **Add custom MCP server**. Not every ChatGPT account has it.
2. Enter the name `Submitator` and, under **Connection**, the **Server URL**
   `https://mcp.submitator.com/mcp`.
3. For authentication pick **OAuth** with a Client ID Metadata Document (CIMD), and enter no client ID
   or secret: Submitator's sign-in reads ChatGPT's published client document and needs no client
   registration.
4. Review the risk warning, select **I understand and want to continue**, then **Create as a plugin**.
5. Install the plugin, then in a chat type `@` and pick it.

When ChatGPT sends you to Submitator's sign-in, log in to the agency console (pick your agency first if you
also have a plan of your own), pick **Test** or **Live** and **Full** or **Read only** on the consent page,
and allow ChatGPT. As with claude.ai, the sign-in creates a key whose label starts with `MCP:` on the
console's **Developers** page (revoke it there to disconnect), and a new agency gets Test only.

[OpenAI's documentation](https://developers.openai.com/api/docs/guides/custom-mcp-server) says ChatGPT
asks for confirmation before write actions by default and treats a tool without `readOnlyHint` as a
write. Here the tools that only read carry `readOnlyHint: true`, and every other tool `false`. In a
workspace, its permissions and security settings apply to adding and using custom MCP servers.

#### Claude Code, Cursor, VS Code and other clients: a key in a header

```
URL:    https://mcp.submitator.com/mcp
Header: Authorization: Bearer <your key>   (X-API-Key: <your key> works too)
```

**Claude Code**

```sh
claude mcp add --scope user --transport http submitator https://mcp.submitator.com/mcp \
  --header "Authorization: Bearer $SUBMITATOR_API_KEY"
```

**Cursor** (`~/.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "submitator": {
      "url": "https://mcp.submitator.com/mcp",
      "headers": { "Authorization": "Bearer sbm_test_..." }
    }
  }
}
```

**VS Code** (`~/.copilot/mcp-config.json`)

```json
{
  "mcpServers": {
    "submitator": {
      "type": "http",
      "url": "https://mcp.submitator.com/mcp",
      "headers": { "Authorization": "Bearer sbm_test_..." },
      "tools": ["*"]
    }
  }
}
```

Other clients that connect over HTTP take the same URL and header.

The remote server keeps nothing between requests: it passes the key, from the header or from the
sign-in's access token, on to the Submitator API and forgets it. Files cannot be read or saved there,
so `save_report_file` and local image paths work only with the `npx` package.

### Tools

| Tool | What it does |
|---|---|
| `whoami` | The agency and mode behind the key, its permissions, launches left of each type and the hourly budget |
| `list_projects`, `get_project` | Find client projects; read one in full |
| `create_project`, `update_project`, `delete_draft` | Create a project from a URL, change its fields, delete a draft |
| `set_logo`, `add_screenshot`, `remove_image` | Images from a public URL, or a local file with the `npx` package |
| `preview_launch` | Free dry run of a launch or an add with the same arguments: how many directories, what is missing, the cost, plus the top and median DR of the auto pick |
| `find_directories`, `project_directories` | Search the catalog; see one project's directory choices |
| `launch_project` | Start submissions. Spends one launch; refuses unless `confirm_selected` equals the count `preview_launch` shows for the same arguments |
| `add_directories` | Reach more directories from a launched project's free allowance, with the same check |
| `list_listings`, `list_events` | Follow listings and what changed since a given time |
| `get_badge`, `verify_badge` | The badge install code for the client's site, and a check that it is there |
| `create_report`, `get_report`, `save_report_file` | Build a PDF or XLSX report; save it to disk with the `npx` package |
| `get_share_link`, `create_share_link`, `delete_share_link` | The client's progress page (live keys) |
| `advance_test_listing`, `set_test_launches` | Test mode helpers (test keys) |

Prompts: `launch_client_project` walks through a launch, and `client_progress_update` drafts a note for
your client that does not name Submitator.

### Keys and safety

- Keep your client's approval prompt on for `launch_project`, `add_directories` and `update_project`
  instead of allowing them always: a launch spends one of the launches you bought, and with auto-recharge
  on, the one that takes the last is followed by a charge to your saved card, which the preview names. The
  server starts no payment itself and cannot turn auto-recharge on or off. These three, like
  every tool that overwrites or deletes data or submits to directories, carry `destructiveHint: true`, so
  clients that read the hint ask before each call. Tools that only add or check, such as `create_project`,
  `add_screenshot` and `verify_badge`, carry `false`. With a live key, clients that support questions to
  their user (MCP elicitation) also ask you before a launch or an add, and the answer never passes through
  the model. The remote server keeps no session, so there this question reaches only clients on MCP
  protocol 2026-07-28.
- The `npx` package reads the key from its environment and sends it only to `https://api.submitator.com`.
- Local images are read only from `SUBMITATOR_FILES_DIR` (or the folder the client starts the server in),
  only real PNG, JPEG, GIF or WebP files, and never through a link. Reports are saved to Downloads by
  default and never over an existing file; reports that include logins are not saved here.
- A read-only key fits an assistant that only checks status: projects, listings, events and existing
  reports. Building a report or a client page link needs a key with full permissions.
- Logins and their passwords are not exposed through this server. Read them in the agency console.
- Every call to the API shows up in **Developers, Request log** with a request id that starts with `mcp-`.
  Revoke a key there at any time.

## Security

Report a vulnerability by email to vlad@submitator.com, not in a public issue
([SECURITY.md](https://github.com/submitator/submitator-mcp/blob/main/SECURITY.md)).

## Development

```sh
npm install
npm test               # unit, contract and protocol tests
npm run build
npm run sync:openapi   # refresh openapi/v1.json and src/v1.d.ts from the public contract
npm run check:pack     # pack, install in an empty folder, run the stdio handshake
```

When the API ships a new release, `npm run sync:openapi` and `npm test` show which new operations need
a tool or a line in `EXCLUDED` (`src/tools/index.ts`).

## License

MIT
