import { createRoute, z } from "@hono/zod-openapi";
import { requireActor } from "../../lib/actor";
import { AppError } from "../../lib/errors";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { settingsService } from "../settings/settings.service";
import { CothinkHistorySchema } from "../settings/settings.validator";
import { CothinkBody, CothinkReplySchema } from "./cothink.validator";

/**
 * Operator ↔ Thinker chat relay — P2 cothink.
 *
 * The dashboard sends the operator's message here (their sign-in is checked
 * at THIS boundary — any authenticated actor), and the API relays it to the
 * Thinker with the supervisor connection: dashboard-configured hosted
 * Thinker first (settings), worker env fallback (own deployments). The
 * Thinker never sees the operator's session; the API is the only party
 * that holds both.
 *
 * Conversation history is durable on the Thinker side (Session memory) and
 * mirrored into its DO storage; GET /history replays it so the panel is
 * refresh-safe and multi-device.
 *
 * Fail-closed: no connection configured → 503 with a plain-language reason
 * (the panel shows the connect card, never a broken chat).
 */
export const cothinkRouter = createRouter();

/** One relay call — shared by the chat and history routes. */
async function callThinker(
  env: Env,
  path: string,
  init: RequestInit = {},
): Promise<{ conn: true; res: Response } | { conn: false; error: AppError }> {
  const conn = await settingsService(env).supervisorConnection();
  if (conn.source === "none" || !conn.url || !conn.token) {
    return {
      conn: false,
      error: new AppError(
        503,
        "the supervisor is not connected on this deployment — connect a Thinker in the Cothink panel, or set THINKER_URL + LEDGER_TOKEN on the API worker",
        "supervisor_not_configured",
      ),
    };
  }
  try {
    const res = await fetch(`${conn.url}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${conn.token}`,
        "content-type": "application/json",
        ...init.headers,
      },
    });
    return { conn: true, res };
  } catch (err) {
    return {
      conn: false,
      error: new AppError(
        502,
        `the Thinker could not be reached: ${err instanceof Error ? err.message : String(err)}`,
        "thinker_unreachable",
      ),
    };
  }
}

const cothinkRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["cothink"],
  summary: "Send the operator's message to the Thinker and return its reply",
  description:
    "Authenticated relay: the API checks the operator's identity, then calls the Thinker with the supervisor connection. One synchronous chat turn; the session is keyed by the signed-in actor, so conversations are per-person.",
  middleware: [requireActor],
  request: { body: { content: { "application/json": { schema: CothinkBody } } } },
  responses: {
    200: { description: "Reply", content: { "application/json": { schema: CothinkReplySchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    502: { description: "The Thinker did not answer", content: { "application/json": { schema: ErrorSchema } } },
    503: { description: "Supervisor not connected", content: { "application/json": { schema: ErrorSchema } } },
  },
});

cothinkRouter.openapi(cothinkRoute, async (c) => {
  const { message } = c.req.valid("json");
  const actor = c.get("actor");
  // Per-person memory: the signed-in actor selects the Thinker session, so
  // two operators never continue each other's thread. Explicit sessionId
  // (batch threads) still wins.
  const sessionId =
    c.req.valid("json").sessionId ??
    (actor.kind === "user" ? `user:${actor.user.id}` : actor.kind === "agent" ? `agent:${actor.agent.id}` : "operator");

  const relay = await callThinker(c.env, "/cothink", {
    method: "POST",
    body: JSON.stringify({ message, sessionId }),
  });
  if (!relay.conn) throw relay.error;

  if (!relay.res.ok) {
    const detail = await relay.res.text().catch(() => "");
    throw new AppError(
      502,
      `the Thinker answered ${relay.res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`,
      "thinker_error",
    );
  }

  const { reply } = (await relay.res.json()) as { reply: string };
  return c.json({ reply }, 200);
});

/** Optional thread selector for the history read. */
const HistoryQuery = z.object({
  sessionId: z.string().max(64).optional().openapi({
    param: { name: "sessionId", in: "query" },
    description: "Replay a specific thread; defaults to the signed-in actor's session.",
  }),
});

const historyRoute = createRoute({
  method: "get",
  path: "/history",
  tags: ["cothink"],
  summary: "The operator's conversation history with the Thinker",
  description:
    "Durable turns replayed from the Thinker's memory for the signed-in actor's session (or ?sessionId=). The panel loads this on open, so history survives refreshes and devices.",
  middleware: [requireActor],
  request: { query: HistoryQuery },
  responses: {
    200: { description: "History", content: { "application/json": { schema: CothinkHistorySchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    502: { description: "The Thinker did not answer", content: { "application/json": { schema: ErrorSchema } } },
    503: { description: "Supervisor not connected", content: { "application/json": { schema: ErrorSchema } } },
  },
});

cothinkRouter.openapi(historyRoute, async (c) => {
  const actor = c.get("actor");
  const explicit = c.req.query("sessionId");
  const sessionId =
    explicit ??
    (actor.kind === "user" ? `user:${actor.user.id}` : actor.kind === "agent" ? `agent:${actor.agent.id}` : "operator");

  const relay = await callThinker(c.env, `/cothink/history?sessionId=${encodeURIComponent(sessionId)}`, {
    method: "GET",
  });
  if (!relay.conn) throw relay.error;
  if (!relay.res.ok) {
    const detail = await relay.res.text().catch(() => "");
    throw new AppError(
      502,
      `the Thinker answered ${relay.res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`,
      "thinker_error",
    );
  }
  const { turns } = (await relay.res.json()) as { turns: unknown };
  return c.json({ turns: Array.isArray(turns) ? turns : [] }, 200);
});
