# Vertex Search MCP Server

The **Vertex Search MCP Server** is a Model Context Protocol (MCP) server that connects AI assistants to real-time web information. It leverages Google Vertex AI with Google Search Grounding to provide accurate, up-to-date, and cited answers to user queries.

This solves the problem of AI models lacking real-time information and helps eliminate hallucinations by grounding responses in live Google Search results.

## Features

- **Google Search Grounding**: Automatically searches the web to synthesize answers.
- **Real-Time Knowledge**: Enables AI agents to access information beyond their training data cutoff.
- **Inline Citations + Source List**: Answers include inline citations plus a numbered **Sources** list built from Vertex grounding data, so links don't depend on the model's formatting.
- **Token & Cost Tracking**: Every request logs prompt/output/thinking tokens and an estimated cost.
- **Response Cache**: Identical searches within 10 minutes are answered from memory at no cost.
- **Status Dashboard** (HTTP mode): Live page at `/status` with usage, latency, errors, recent requests, sources and a test-search box.
- **Thinking Models**: Uses high-reasoning Gemini models to handle complex queries.
- **Robust Error Handling**: Exponential-backoff retries on 429/5xx and timeouts, a per-request timeout, and clear MCP errors for safety blocks.
- **Multi-session HTTP mode**: One MCP server instance per client session, idle sessions reaped automatically, and stale session IDs answered with `404` so clients re-initialize after a server restart.

## Prerequisites

- An **MCP-compatible client** (e.g., Claude Desktop, LM Studio, Cursor, Claude Code) to interact with the server.
- Node.js 20+ (v24 LTS recommended)
- A Google Cloud Project with the following APIs enabled:
  - **Vertex AI API**
- Google Cloud credentials (JSON service account key) with the **Vertex AI User** role.

## Installation

1. Clone or download this repository.
2. Install the project dependencies:

   ```bash
   npm install
   ```

3. Build the TypeScript code:

   ```bash
   npm run build
   ```

## Configuration

Create a `.env` file in the root of the project and add the following configuration values:

```env
# Your Google Cloud Project ID
GOOGLE_CLOUD_PROJECT=your-project-id

# The Google Cloud region (e.g., us-central1)
GOOGLE_CLOUD_LOCATION=us-central1

# Absolute path to your Google Cloud Service Account JSON key
GOOGLE_APPLICATION_CREDENTIALS=/path/to/your/service-account-key.json

# Optional: The Gemini model to use (defaults to gemini-3-flash-preview)
GEMINI_MODEL=gemini-3-flash-preview

# Optional: Custom system instructions to override the default behavior
# MODEL_SYSTEM_INSTRUCTION="Your custom system instructions..."

# Optional: Run as a Streamable HTTP Server (instead of standard I/O) by defining a port
# PORT=3000

# Optional: AI generation tuning (defaults shown)
# MAX_OUTPUT_TOKENS=30090
# TEMPERATURE=1
# TOP_P=0.95
# MAX_RETRIES=3
# Per-attempt timeout for a Vertex AI call, in ms (default 120000)
# REQUEST_TIMEOUT_MS=120000
# HTTP mode: close sessions idle longer than this, in ms (default 1800000 = 30 min)
# SESSION_IDLE_TIMEOUT_MS=1800000

# Optional: cache identical searches for this long, in ms (default 600000 = 10 min, 0 disables)
# CACHE_TTL_MS=600000
# Optional: how many recent requests the /status page keeps in memory (default 200)
# STATS_HISTORY_SIZE=200

# Optional: pricing used for the cost estimate on /status and in logs (USD).
# Defaults are rough figures for a Gemini Flash model; check current Vertex AI pricing.
# PRICE_INPUT_PER_M=0.5
# PRICE_OUTPUT_PER_M=3
# PRICE_SEARCH_PER_REQUEST=0.014
```

## Usage

This MCP server supports two distinct deployment modes. **The mode is automatically determined by your `.env` file.** If you define a `PORT` variable, it runs as an HTTP Server (Option 2). If you omit the `PORT` variable, it runs as a command-line utility (Option 1).

### Option 1: Standard I/O (Integration Mode)
*Use this option if you want your AI client (like Claude Desktop or LM Studio) to automatically manage and run the server in the background for you.*

**Important:** Make sure `PORT` is deleted or commented out in your `.env` file.

Add the following JSON configuration to your client's settings (e.g., `claude_desktop_config.json` or LM Studio's `mcp.json`/`mcp_config.json`):

```json
{
  "mcpServers": {
    "vertex-search": {
      "command": "node",
      "args": [
        "C:/dev/vertex-search-mcp/dist/index.js"
      ],
      "env": {
        "GOOGLE_CLOUD_PROJECT": "your-project-id",
        "GOOGLE_CLOUD_LOCATION": "us-central1",
        "GOOGLE_APPLICATION_CREDENTIALS": "C:/path/to/your/service-account-key.json"
      }
    }
  }
}
```
*Note: Replace the file paths and project details with your actual system paths.*


### Option 2: Network Server (Streamable HTTP)
*Use this option if you want to host the server yourself (in a separate terminal, a Docker container, or on another machine) and point clients to its URL. This is the best fit for sharing one server across your network; see [Connecting Clients](#connecting-clients) for per-client setup.*

**Important:** You **must** define a `PORT` in your `.env` file (e.g., `PORT=3000`).

**Step 1:** Start the server manually.
```bash
npm run build
node dist/index.js
```
*(You should see an output indicating the server is running on `http://0.0.0.0:3000/mcp`)*

The server binds to **all interfaces** (`0.0.0.0`) so other machines on your LAN can reach it at `http://<server-ip>:<PORT>/mcp`.

> **Security note:** HTTP mode has **no authentication** and DNS-rebinding protection is disabled. Anyone who can reach the port can run searches billed to your Google Cloud project. Only expose it on a trusted network, and firewall the port (e.g. `ufw allow from 192.168.1.0/24 to any port 3000`). Do not port-forward it to the internet.

### Option 3: Docker

```bash
docker build -t vertex-search-mcp .
docker run -d --name vertex-search -p 3000:3000 \
  -e PORT=3000 -e GOOGLE_CLOUD_PROJECT=your-project-id \
  -e GOOGLE_APPLICATION_CREDENTIALS=/creds/key.json \
  -v /path/to/key.json:/creds/key.json:ro \
  vertex-search-mcp
```

The image never contains your key: `.dockerignore` excludes all `*.json` except `package*.json` and `tsconfig.json`, so mount it at runtime.

**Step 2:** Configure your client.
In LM Studio (or any other MCP client), edit your `mcp.json` / `mcp_config.json` to include the `url` rather than a `command`:

```json
{
  "mcpServers": {
    "vertex-search-http": {
      "url": "http://localhost:3000/mcp"
    }
  }
}
```

## Connecting Clients

These examples assume the server runs in **HTTP mode** on another machine on your network. Replace `192.168.1.10:3031` with your server's IP and `PORT`. You can confirm the server is up by opening `http://192.168.1.10:3031/status` in a browser.

The endpoint is always `http://<server-ip>:<PORT>/mcp`, uses Streamable HTTP and has no authentication.

> Client config formats change often. These were checked against each client's docs in December 2026; if one stops working, check that client's current MCP documentation.

### Claude Code

```bash
claude mcp add --transport http --scope user vertex-search http://192.168.1.10:3031/mcp
```

`--scope user` makes it available in every project; leave it out to add it to the current project only. Check it with `claude mcp list`.

### Claude Desktop

Claude Desktop's **Settings → Connectors** only accepts public HTTPS URLs, so for a LAN server use the [`mcp-remote`](https://www.npmjs.com/package/mcp-remote) bridge (needs Node.js on the client machine). Add this to `claude_desktop_config.json` and restart Claude Desktop:

```json
{
  "mcpServers": {
    "vertex-search": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://192.168.1.10:3031/mcp", "--allow-http"]
    }
  }
}
```

`--allow-http` is needed because the URL is plain `http://` on a non-localhost address.

### OpenAI Codex CLI

```bash
codex mcp add vertex-search --url http://192.168.1.10:3031/mcp
```

Or add it to `~/.codex/config.toml`:

```toml
[mcp_servers.vertex-search]
url = "http://192.168.1.10:3031/mcp"
```

### OpenCode

```bash
opencode mcp add vertex-search --url http://192.168.1.10:3031/mcp --global
```

Or add it to your `opencode.jsonc` (project) or global OpenCode config. Remote servers try OAuth by default, so turn it off for this server:

```jsonc
{
  "mcp": {
    "servers": {
      "vertex-search": {
        "type": "remote",
        "url": "http://192.168.1.10:3031/mcp",
        "oauth": false
      }
    }
  }
}
```

### Gemini CLI

Add to `~/.gemini/settings.json` (all projects) or `.gemini/settings.json` (current project). Use `httpUrl`, not `url`: in Gemini CLI, `url` means the older SSE transport.

```json
{
  "mcpServers": {
    "vertex-search": {
      "httpUrl": "http://192.168.1.10:3031/mcp",
      "timeout": 180000
    }
  }
}
```

The `timeout` (ms) is raised because grounded searches with high thinking can take 15–60 seconds.

### Cursor

Add to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (current project):

```json
{
  "mcpServers": {
    "vertex-search": {
      "url": "http://192.168.1.10:3031/mcp"
    }
  }
}
```

### VS Code (GitHub Copilot agent mode)

Add to `.vscode/mcp.json` in your workspace (note the top-level key is `servers`, not `mcpServers`):

```json
{
  "servers": {
    "vertex-search": {
      "type": "http",
      "url": "http://192.168.1.10:3031/mcp"
    }
  }
}
```

### LM Studio

Edit `mcp.json` (Program tab → Install → Edit mcp.json):

```json
{
  "mcpServers": {
    "vertex-search": {
      "url": "http://192.168.1.10:3031/mcp"
    }
  }
}
```

### Other clients

Any client that supports Streamable HTTP can connect to `http://<server-ip>:<PORT>/mcp`. Clients that only launch local commands can use the `mcp-remote` bridge shown for Claude Desktop, or run the server in stdio mode on the same machine (Option 1).

### Troubleshooting

- **Connection refused / timeout:** check the server is running (`/health` should return `{"status":"ok"}`) and that the port is open in the server's firewall.
- **Tool calls time out:** searches can take up to a minute; raise the client's MCP tool timeout if it has one.
- **Errors after the server restarts:** the server answers stale sessions with `404`, so most clients reconnect on their own; if one doesn't, restart or reload that client.
- **Requests not showing up:** every call appears on the `/status` page, which makes it easy to tell whether a client is reaching the server at all.

## Available Tools

When running, the server exposes exactly one tool to the connected MCP client:

- `vertex_search`: A powerful search tool that takes a user query, performs a grounded Google Search using Vertex AI, and returns a verified answer with inline citations.
  - The answer ends with a `Sources:` list. Links are Vertex AI grounding redirect URLs (`vertexaisearch.cloud.google.com/grounding-api-redirect/...`) that forward to the real page; the link text shows the site's domain.
  - **Optional Arguments**:
    - `site_filter`: Restrict the search results to a specific domain (e.g., `stackoverflow.com`).
    - `time_range`: Restrict the search results to a specific timeframe (e.g., `past 24 hours`).

## Status Dashboard (HTTP Mode Only)

Open `http://<server-ip>:<PORT>/status` in a browser. It auto-refreshes every 5 seconds and shows:

- **Today's totals**: requests, cache hits, errors and error rate, average/p95 latency, tokens, estimated cost, uptime and open sessions.
- **Recent requests** (last `STATS_HISTORY_SIZE`, default 200): time, status (`success`, `cached`, `empty`, `blocked`, `error`), query, duration, retries, tokens, source count and cost. Click a row for the full query, error, token breakdown, the Google searches Gemini ran, the sources and an answer preview.
- **Test search**: run a query from the browser without an MCP client.
- **Clear cache** button.

History is kept in memory and resets when the server restarts; the log files keep everything.

JSON endpoints used by the page (handy for scripts):

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/status` | Summary, sessions, recent requests |
| `POST` | `/api/test` | Run a search: `{ "query": "...", "site_filter"?: "...", "time_range"?: "..." }` |
| `POST` | `/api/cache/clear` | Empty the response cache |

**Cost estimate:** computed from the token counts Gemini returns, using `PRICE_INPUT_PER_M`, `PRICE_OUTPUT_PER_M` (thinking tokens are billed at the output rate) and `PRICE_SEARCH_PER_REQUEST`. The defaults are rough; set them from current Vertex AI pricing for your model. Your Google Cloud billing report is the real source of truth.

> Like `/mcp`, the dashboard and `/api/test` are unauthenticated: anyone on your network who can reach the port can view queries and run searches.

## Logging & Observability

The server uses [winston](https://github.com/winstonjs/winston) with daily rotation. Logs are written to `logs/server-YYYY-MM-DD.log` and streamed to `stderr` for live monitoring. Each successful request logs its duration, source count, token breakdown and estimated cost, for example:

```
[<request-id>] Success (17429ms, 7 sources) tokens in=192 out=1586 think=1545 tool=0 total=3323 ~$0.0235
``` Check these files if you encounter issues.

### Updating

After pulling changes or editing source, rebuild and restart the running process (`npm run build`, then restart your service/container) — the server runs the compiled `dist/` output.

### Health Check (HTTP Mode Only)

When running in HTTP mode, a health endpoint is available for load balancers and container orchestrators:

```
GET /health → { "status": "ok" }
```
