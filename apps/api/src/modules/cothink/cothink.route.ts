import { createRoute } from "@hono/zod-openapi";
import { requireActor } from "../../lib/actor";
import { AppError } from "../../lib/errors";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { CothinkBody, CothinkReplySchema } from "./cothink.validator";

/**
 * Operator ↔ Thinker chat relay — P2 cothink.
 *
 * The dashboard sends the operator's message here (their sign-in is checked
 * at THIS boundary — any authenticated actor), and the API relays it to the
 * Thinker worker over the wire with the LEDGER_TOKEN. The Thinker never sees
 * the operator's session; the API is the only party that holds both.
 *
 * The Thinker answers from its Session memory (soul + ledger context) and
 * acts through its own tools — its ledger writes (notify verdicts) show up
 * in the Cothink feed independently of this round trip.
 *
 * Fail-closed: without LEDGER_TOKEN configured there is no supervisor to
 * talk to, and the route says so instead of guessing a target.
 */
export const cothinkRouter = createRouter();

/** Prod default; THINKER_URL overrides (tests, self-hosting). */
const THINKER_FALLBACK = "https://genthub-thinker.lawalqozim.workers.dev";

const cothinkRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["cothink"],
  summary: "Send the operator's message to the Thinker and return its reply",
  description:
    "Authenticated relay: the API checks the operator's identity, then calls the Thinker with the supervisor credential. One synchronous chat turn.",
  middleware: [requireActor],
  request: { body: { content: { "application/json": { schema: CothinkBody } } } },
  responses: {
    200: { description: "Reply", content: { "application/json": { schema: CothinkReplySchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    502: { description: "The Thinker did not answer", content: { "application/json": { schema: ErrorSchema } } },
    503: { description: "Supervisor not configured", content: { "application/json": { schema: ErrorSchema } } },
  },
});

cothinkRouter.openapi(cothinkRoute, async (c) => {
  const { message, sessionId } = c.req.valid("json");
  const token = c.env.LEDGER_TOKEN;
  const base = (c.env as { THINKER_URL?: string }).THINKER_URL ?? THINKER_FALLBACK;
  if (!token) {
    throw new AppError(
      503,
      "the supervisor is not configured on this deployment (LEDGER_TOKEN unset)",
      "supervisor_not_configured",
    );
  }

  let res: Response;
  try {
    res = await fetch(`${base}/cothink`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ message, sessionId }),
    });
  } catch (err) {
    throw new AppError(
      502,
      `the Thinker could not be reached: ${err instanceof Error ? err.message : String(err)}`,
      "thinker_unreachable",
    );
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new AppError(
      502,
      `the Thinker answered ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`,
      "thinker_error",
    );
  }

  const { reply } = (await res.json()) as { reply: string };
  return c.json({ reply }, 200);
});
