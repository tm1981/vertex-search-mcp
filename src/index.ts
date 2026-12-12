import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";

// Initialize config and logger first
import { config } from "./config/env.js";
import { logger } from "./utils/logger.js";
import { registerSearchTool } from "./tools/search.js";
import { registerStatusRoutes } from "./web/status.js";

// Ensure required config handles are loaded (which env.ts already enforces)
if (!config.projectId) {
  process.exit(1);
}

// Factory function to create a fresh McpServer instance per connection
function getServer() {
  const server = new McpServer({
    name: "vertex-search",
    version: "1.2.0",
  });

  // Register tools
  registerSearchTool(server);
  return server;
}

// Global server for stdio mode that requires it as a singleton
let stdioServer: McpServer | null = null;
// Active HTTP session transports, closed on shutdown
let httpTransports: Map<string, StreamableHTTPServerTransport> | null = null;

async function main() {
  if (config.port) {
    // HTTP mode: Streamable HTTP transport
    // Use host 0.0.0.0 to disable localhost DNS rebinding protection (fixes 403 on remote servers)
    const app = createMcpExpressApp({ host: "0.0.0.0" });

    // Store active sessions mapping sessionId to transport
    const transports = new Map<string, StreamableHTTPServerTransport>();
    httpTransports = transports;
    const lastSeen = new Map<string, number>();

    // Reap sessions whose clients vanished without sending DELETE (otherwise they leak forever)
    const reaper = setInterval(() => {
      const cutoff = Date.now() - config.sessionIdleTimeoutMs;
      for (const [sid, seen] of lastSeen) {
        if (seen < cutoff) {
          logger.info(`Closing idle session ${sid}`);
          lastSeen.delete(sid);
          transports.get(sid)?.close().catch(() => {});
          transports.delete(sid);
        }
      }
    }, 60_000);
    reaper.unref();

    app.all("/mcp", async (req, res) => {
      try {
        const sessionId = req.headers["mcp-session-id"] as string | undefined;
        let transport: StreamableHTTPServerTransport;

        if (sessionId && transports.has(sessionId)) {
          // 1. Existing Session (GET, POST, DELETE)
          transport = transports.get(sessionId)!;
          lastSeen.set(sessionId, Date.now());
        } else if (sessionId) {
          // Unknown/expired session (e.g. after a server restart). Spec requires 404 so the
          // client knows to re-initialize; a 400 leaves many clients stuck.
          res.status(404).json({
            jsonrpc: "2.0",
            error: { code: -32001, message: "Session not found" },
            id: null,
          });
          return;
        } else if (!sessionId && req.method === "POST") {
          // 2. New Session Initialization (POST without session ID)
          transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (sid) => {
              logger.info(`StreamableHTTP session initialized with ID: ${sid}`);
              transports.set(sid, transport);
              lastSeen.set(sid, Date.now());
            }
          });

          transport.onclose = () => {
            if (transport.sessionId) {
              logger.info(`Transport closed for session ${transport.sessionId}`);
              transports.delete(transport.sessionId);
              lastSeen.delete(transport.sessionId);
            }
          };

          // Crucial fix: The MCP protocol requires ONE server instance per transport.
          // We must spin up a fresh server closure for this specific HTTP client session.
          const sessionServer = getServer();
          await sessionServer.connect(transport);
        } else {
          // 3. Invalid Request
          res.status(400).json({
            jsonrpc: "2.0",
            error: { code: -32000, message: "Invalid session ID or request missing initialization parameters" },
            id: null
          });
          return;
        }

        // Delegate handling of this specific HTTP request to the transport layer
        await transport.handleRequest(req, res, req.body);
      } catch (error) {
        logger.error("Error handling MCP request:", error);
        if (!res.headersSent) {
          res.status(500).json({
            jsonrpc: "2.0",
            error: { code: -32603, message: "Internal server error" },
            id: null,
          });
        }
      }
    });

    // Status dashboard + JSON API
    registerStatusRoutes(app, () =>
      [...lastSeen].map(([id, seen]) => ({ id, lastSeen: seen }))
    );

    // Health check for load balancers / container orchestrators
    app.get("/health", (_req, res) => {
      res.json({ status: "ok" });
    });

    const httpServer = app.listen(config.port, () => {
      console.error(`vertex-search MCP server running at http://0.0.0.0:${config.port}/mcp`);
      console.error(`Status dashboard: http://0.0.0.0:${config.port}/status`);
      logger.info(`Vertex Search MCP server listening on port ${config.port}`);
    });
    httpServer.on("error", (err) => {
      logger.error(`HTTP server error: ${err.message}`);
      process.exit(1);
    });
  } else {
    // stdio mode: single transport managed by the AI client
    const transport = new StdioServerTransport();
    stdioServer = getServer();
    await stdioServer.connect(transport);
    console.error("vertex-search MCP server running on stdio");
    logger.info("Vertex Search MCP server started on stdio");
  }
}

// Graceful shutdown
async function shutdown() {
  logger.info("Shutting down...");
  if (stdioServer) {
    await stdioServer.close();
  }
  if (httpTransports) {
    await Promise.allSettled([...httpTransports.values()].map((t) => t.close()));
  }
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
