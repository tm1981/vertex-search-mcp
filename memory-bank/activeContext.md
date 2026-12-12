# Active Context: Vertex Search MCP Server

## Current Focus
Validating the stateless Streamable HTTP transport pattern and per-request chat isolation.

## Recent Changes
*   **2026-12-08 observability (v1.2.0)**: Added `/status` dashboard + `/api/status`, `/api/test`, `/api/cache/clear` (src/web/status.ts, HTTP mode only, unauthenticated). In-memory request history and short-TTL response cache live in src/utils/stats.ts. Vertex responses now capture `usageMetadata` (tokens + estimated cost via `PRICE_*` env) and `groundingMetadata` (sources, Gemini search queries); the MCP tool appends a `Sources:` list. Grounding URIs are vertexaisearch redirect links with the domain as title.
*   **2026-12-08 review & maintenance (v1.1.0)**: Fixed escaped template literals that logged literal `${sid}`; unknown session IDs now return 404 (spec) instead of 400; idle HTTP sessions reaped after `SESSION_IDLE_TIMEOUT_MS`; HTTP transports closed on shutdown; listen errors (e.g. port in use) exit loudly; Vertex calls switched to stateless `models.generateContentStream` with `REQUEST_TIMEOUT_MS` abort and retries on 429/5xx/timeouts; env validation tightened (int PORT, empty PORT = stdio). Upgraded deps (@google/genai 3.x, MCP SDK 1.32, zod 4, express 5.3), removed unused `cors`/`google-auth-library`, 0 audit vulnerabilities. Docker: node 24, `--omit=dev`, fixed `.dockerignore` inline-comment bug.
*   **Dual Deployment Architecture**: The MCP supports two distinct modes dictated by `.env`:
    1.  **Standard I/O**: Runs as a CLI script managed by the AI Client (when `PORT` is omitted).
    2.  **Streamable HTTP**: Runs as a standalone background service via a single `/mcp` endpoint using `createMcpExpressApp` (bounded to `0.0.0.0`) and `StreamableHTTPServerTransport` in stateful mode with session ID routing (when `PORT` is defined).
*   **Per-Request Chat Isolation**: Each `vertex_search` call creates a fresh Gemini chat session, preventing conversation history from leaking across unrelated queries.
*   **Real-time Logging**: Added `winston.transports.Console` routed to `stderr` to allow users to view live server logs without breaking the MCP STDOUT/STDIN communication protocol.
*   **Rich MCP Errors**: Replaced generic text errors with standard `McpError` throws mapped to `ErrorCode.InvalidRequest` and `ErrorCode.InternalError` for better client parsing.
*   **Search Filters**: Added `site_filter` and `time_range` arguments to the `vertex_search` MCP tool schema, allowing Claude to intelligently scope down searches.
*   **Structured Logging**: Replaced custom `Logger` with `winston` and `winston-daily-rotate-file` for JSON-structured logs and daily rotation (`server-YYYY-MM-DD.log`).
*   **Configurable Model**: Added `GEMINI_MODEL` and `MODEL_SYSTEM_INSTRUCTION` environment variables to allow model swapping without code changes.
*   **Configurable Generation Parameters**: Added optional `MAX_OUTPUT_TOKENS`, `TEMPERATURE`, `TOP_P`, and `MAX_RETRIES` environment variables to tune AI generation behavior without code changes.
*   **Added Retry Logic**: Implemented exponential backoff for `503` and `429` errors in Vertex AI calls.
*   **Improved Error Handling**: Added specific handling for safety blocks and critical stream errors.
*   **Fixed Authentication**: Resolved previous credential issues.
*   **Graceful Shutdown**: Added `SIGINT`/`SIGTERM` handlers to cleanly close the MCP server before exit.
*   **Logs Directory**: Log files now write to a dedicated `logs/` subdirectory instead of the project root.
*   **Cross-Platform Path Resolution**: Replaced manual path prefix checks with `path.isAbsolute()` for reliable credential path detection on both Unix and Windows.

## Open Tasks
*   Optional: persist request history (SQLite) so the dashboard survives restarts.
*   Optional: limit concurrent Vertex calls; per-call thinking level/model override.
*   Consider implementing unit tests with vitest to mock Vertex AI responses.
*   Consider optional bearer-token auth for HTTP mode (currently unauthenticated on 0.0.0.0).

## Next Steps
Deploy updated server and verify log output during active usage.
