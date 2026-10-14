/**
 * Client connection details, shared by the docs page and the console's Connect
 * page so the MCP endpoint and CLI package are described in exactly one place.
 *
 * Both are runtime/environment aware so a self-host build points at its own
 * services: `VITE_MCP_URL` overrides the MCP endpoint, and the origin is read
 * from the browser so the CLI snippet always names the deployment you are on.
 */

const rawMcpUrl = import.meta.env.VITE_MCP_URL as string | undefined;

/** Hosted MCP endpoint: the agent-native way to drive genthub from any assistant. */
export const MCP_URL =
  rawMcpUrl?.trim() || "https://genthub-mcp.lawalqozim.workers.dev/mcp";

/** The origin this console is served from (correct for hosted and self-host). */
export const GENTHUB_ORIGIN =
  typeof window !== "undefined" ? window.location.origin : "https://genthub.miiglu.com";

/** Published CLI package: the primary way agent runners drive genthub. */
export const CLI_PACKAGE = "@genthub/cli";
export const CLI_NPM_URL = `https://www.npmjs.com/package/${CLI_PACKAGE}`;
