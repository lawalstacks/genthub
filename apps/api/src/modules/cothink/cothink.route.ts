import { createRoute, z } from "@hono/zod-openapi";
import { requireActor, sessionKeyOf, type Actor } from "../../lib/actor";
import { AppError } from "../../lib/errors";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { settingsService } from "../settings/settings.service";
import { CothinkHistorySchema } from "../settings/settings.validator";
import { cothinkRepository, type CothinkSessionRow } from "./cothink.repository";
import {
  CothinkBody,
  CothinkReplySchema,
  CothinkSessionSchema,
  CothinkSessionsSchema,
  NewSessionBody,
} from "./cothink.validator";

/**
 * Operator ↔ Thinker chat relay — P2 cothink (sessions edition).
 *
 * The dashboard sends the operator's message here (their sign-in is checked
 * at THIS boundary — any authenticated actor), and the API relays it to the
 * Thinker with the supervisor connection: dashboard-configured hosted
 * Thinker first (settings), worker env fallback (own deployments). The
 * Thinker never sees the operator's session; the API is the only party
 * that holds both.
 *
 * Threads are sessions, one per id: created explicitly (POST /sessions),
 * listed for their owner only (GET /sessions), titled by the first message
 * that lands, and switched freely. The transcript is durable on the Thinker
 * (mirrored into its DO storage); the D1 index here only holds ownership,
 * titles, and recency — so history survives refreshes, devices, and
 * new-session hops.
 *
 * Fail-closed: no connection configured → 503 with a plain-language reason
 * (the panel shows the connect card, never a broken chat). A history read
 * for a deployment with no sessions at all short-circuits to an empty list
 * without ever calling the Thinker.
 */
export const cothinkRouter = createRouter();

const SESSION_NOT_FOUND = new AppError(404, "session not found", "session_not_found");

/** Row → API shape (identical fields; keeps the row type private). */
const toSession = (row: CothinkSessionRow) => ({
  id: row.id,
  title: row.title,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

/**
 * Ownership check: another actor's session id behaves exactly like a
 * missing one (404) — session ids are never confirmed across actors.
 */
async function ownSession(
  env: Env,
  actor: Actor,
  sessionId: string,
): Promise<CothinkSessionRow | undefined> {
  const [row] = await cothinkRepository(env).get(sessionId);
  if (!row || row.actorKey !== sessionKeyOf(actor)) return undefined;
  return row;
}

/** Fresh thread id — "cs_" + 16 hex; also the Thinker DO name. */
function newSessionId(): string {
  return `cs_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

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
        "The Thinker is not connected on this deployment yet. Add one in the Cothink panel, or set THINKER_URL and LEDGER_TOKEN on the API worker.",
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

/* ── Session index ──────────────────────────────────────────────────────── */

const listSessionsRoute = createRoute({
  method: "get",
  path: "/sessions",
  tags: ["cothink"],
  summary: "List the signed-in actor's cothink sessions",
  description:
    "The panel's session history: threads owned by the caller, most recently active first. Works with no Thinker connected (pure D1 index).",
  middleware: [requireActor],
  responses: {
    200: {
      description: "Sessions",
      content: { "application/json": { schema: CothinkSessionsSchema } },
    },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
  },
});

cothinkRouter.openapi(listSessionsRoute, async (c) => {
  const actor = c.get("actor");
  const rows = await cothinkRepository(c.env).listFor(sessionKeyOf(actor));
  return c.json({ sessions: rows.map(toSession) }, 200);
});

const newSessionRoute = createRoute({
  method: "post",
  path: "/sessions",
  tags: ["cothink"],
  summary: "Start a new cothink session",
  description:
    "Creates an empty thread owned by the caller. Its transcript accumulates on the Thinker under this id; the title fills in from the first message that lands (or the title passed here).",
  middleware: [requireActor],
  request: { body: { content: { "application/json": { schema: NewSessionBody } } } },
  responses: {
    200: {
      description: "Created",
      content: { "application/json": { schema: CothinkSessionSchema } },
    },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
  },
});

cothinkRouter.openapi(newSessionRoute, async (c) => {
  const actor = c.get("actor");
  const body = c.req.valid("json");
  const now = Date.now();
  const [row] = await cothinkRepository(c.env).create({
    id: newSessionId(),
    actorKey: sessionKeyOf(actor),
    title: body.title?.trim() ?? "",
    createdAt: now,
    updatedAt: now,
  });
  return c.json(toSession(row), 200);
});

/* ── Chat turn ──────────────────────────────────────────────────────────── */

const cothinkRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["cothink"],
  summary: "Send the operator's message to the Thinker and return its reply",
  description:
    "Authenticated relay: the API checks the operator's identity, resolves the thread (explicit sessionId → the actor's most recent → a fresh one), then calls the Thinker with the supervisor connection. The first delivered message titles an untitled thread.",
  middleware: [requireActor],
  request: { body: { content: { "application/json": { schema: CothinkBody } } } },
  responses: {
    200: { description: "Reply", content: { "application/json": { schema: CothinkReplySchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    404: { description: "Session not found", content: { "application/json": { schema: ErrorSchema } } },
    502: { description: "The Thinker did not answer", content: { "application/json": { schema: ErrorSchema } } },
    503: { description: "Supervisor not connected", content: { "application/json": { schema: ErrorSchema } } },
  },
});

cothinkRouter.openapi(cothinkRoute, async (c) => {
  const { message, sessionId } = c.req.valid("json");
  const actor = c.get("actor");
  const repo = cothinkRepository(c.env);

  // Resolve the thread: explicit (ownership-checked) → actor's most recent →
  // brand new. Sessions never cross actors.
  let session: CothinkSessionRow;
  if (sessionId) {
    const own = await ownSession(c.env, actor, sessionId);
    if (!own) throw SESSION_NOT_FOUND;
    session = own;
  } else {
    const [latest] = await repo.listFor(sessionKeyOf(actor));
    if (latest) {
      session = latest;
    } else {
      const now = Date.now();
      const [created] = await repo.create({
        id: newSessionId(),
        actorKey: sessionKeyOf(actor),
        title: "",
        createdAt: now,
        updatedAt: now,
      });
      session = created;
    }
  }

  const relay = await callThinker(c.env, "/cothink", {
    method: "POST",
    body: JSON.stringify({ message, sessionId: session.id }),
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

  const { reply, status, error } = (await relay.res.json()) as {
    reply: string;
    status?: string;
    error?: string;
  };

  // A turn only counts when it completed with real text. The Thinker reports
  // the true status and error (a parked continuation, a failed model call, an
  // empty completion) — the panel shows that reason verbatim instead of a
  // placeholder, and a failed turn never titles or bumps recency.
  const turnStatus = status ?? "completed";
  if (turnStatus !== "completed") {
    throw new AppError(
      502,
      error || `the Thinker turn ended with status "${turnStatus}"`,
      "thinker_error",
    );
  }
  if (!reply.trim()) {
    throw new AppError(
      502,
      "the Thinker returned an empty message. Try sending that again.",
      "thinker_error",
    );
  }

  // The turn actually landed: name an untitled thread from it and bump
  // recency (failed attempts never title — the transcript stays honest).
  const trimmed = message.trim();
  const title =
    session.title === "" && trimmed
      ? trimmed.slice(0, 60) + (trimmed.length > 60 ? "…" : "")
      : undefined;
  await repo.touch(session.id, Date.now(), title);

  return c.json({ reply }, 200);
});

/* ── Durable history ────────────────────────────────────────────────────── */

/** Optional thread selector for the history read. */
const HistoryQuery = z.object({
  sessionId: z.string().max(64).optional().openapi({
    param: { name: "sessionId", in: "query" },
    description:
      "Thread to replay (ownership-checked); defaults to the actor's most recent session.",
  }),
});

const historyRoute = createRoute({
  method: "get",
  path: "/history",
  tags: ["cothink"],
  summary: "The operator's conversation history with the Thinker",
  description:
    "Durable turns replayed from the Thinker's storage for one owned thread. The panel loads this on session open, so history survives refreshes, devices, and new-session hops. No sessions yet → empty list without calling the Thinker.",
  middleware: [requireActor],
  request: { query: HistoryQuery },
  responses: {
    200: { description: "History", content: { "application/json": { schema: CothinkHistorySchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    404: { description: "Session not found", content: { "application/json": { schema: ErrorSchema } } },
    502: { description: "The Thinker did not answer", content: { "application/json": { schema: ErrorSchema } } },
    503: { description: "Supervisor not connected", content: { "application/json": { schema: ErrorSchema } } },
  },
});

cothinkRouter.openapi(historyRoute, async (c) => {
  const actor = c.get("actor");
  const explicit = c.req.query("sessionId");

  let sessionId: string;
  if (explicit) {
    const own = await ownSession(c.env, actor, explicit);
    if (!own) throw SESSION_NOT_FOUND;
    sessionId = own.id;
  } else {
    const [latest] = await cothinkRepository(c.env).listFor(sessionKeyOf(actor));
    // No thread yet → nothing to replay, and no reason to ring the Thinker.
    if (!latest) return c.json({ turns: [] }, 200);
    sessionId = latest.id;
  }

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
