import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { createApiClient, tokenFromRequest, type McpEnv } from "./client";
import { registerTools } from "./tools";

/**
 * Genthub MCP server: a remote Model Context Protocol endpoint on Workers.
 *
 * Any MCP client (Claude Code, Cursor, …) can point at `POST /mcp` and drive
 * genthub directly: declare intents, hold scoped leases, report activity, push
 * and promote, all with the client's own genthub token:
 *
 *   {
 *     "mcpServers": {
 *       "genthub": {
 *         "url": "https://genthub-mcp.<subdomain>.workers.dev/mcp",
 *         "headers": { "Authorization": "Bearer <genthub token>" }
 *       }
 *     }
 *   }
 *
 * Stateless by design (`createMcpHandler`): a fresh server per request, no
 * session state to leak. All coordination state lives in genthub's D1 +
 * RepoCoordinator, keyed by the token's identity, never in the MCP session.
 */

export type Env = McpEnv;

function createServer(env: Env, token?: string): McpServer {
  const server = new McpServer({ name: "genthub", version: "0.1.0" });
  registerTools(server, createApiClient(env, token));
  return server;
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const token = tokenFromRequest(request);
    const handler = createMcpHandler(() => createServer(env, token), {
      route: "/mcp",
      responseMode: "auto",
    });
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
