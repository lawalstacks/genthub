/**
 * Tiny typed client for the genthub HTTP API.
 *
 * The MCP server is just another genthub client (like the CLI and the fleet
 * runner): it holds no coordination logic. Every tool call becomes a normal
 * `fetch` against `/v1/*`, authenticated with the caller's genthub token.
 * Leases, scope verification and promotion all happen server-side, so an agent
 * driving genthub over MCP cannot bypass them.
 */

export interface McpEnv {
  /** Origin of the genthub deployment, e.g. `https://genthub.miiglu.com`. */
  GENTHUB_URL?: string;
  ENVIRONMENT?: string;
}

export interface ApiErrorBody {
  error?: string;
  code?: string;
  holders?: string[];
  [k: string]: unknown;
}

export class GenthubApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = "GenthubApiError";
  }
}

export interface ApiClient {
  origin: string;
  /** Whether a caller token was supplied (writes require one). */
  hasToken: boolean;
  request<T = unknown>(method: string, path: string, body?: unknown): Promise<T>;
}

const DEFAULT_ORIGIN = "https://genthub.miiglu.com";

/** Normalise `…/v1`, `…/`, or a bare host to a single origin prefix. */
export function normaliseOrigin(url: string): string {
  return url.trim().replace(/\/+$/, "").replace(/\/v1$/, "");
}

export function createApiClient(env: McpEnv, token?: string): ApiClient {
  const origin = normaliseOrigin(env.GENTHUB_URL ?? DEFAULT_ORIGIN);

  const request = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${origin}${path}`, {
      method,
      headers: {
        accept: "application/json",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = text;
    }

    if (!res.ok) {
      const b = (json ?? {}) as ApiErrorBody;
      throw new GenthubApiError(
        res.status,
        String(b.code ?? "http_error"),
        String(b.error ?? `${method} ${path} failed (${res.status})`),
        json,
      );
    }
    return json as T;
  };

  return { origin, hasToken: Boolean(token), request };
}

/** Extract a genthub token from a request: Bearer header, `x-genthub-token`, or `?token=`. */
export function tokenFromRequest(request: Request): string | undefined {
  const auth = request.headers.get("authorization");
  if (auth && auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim() || undefined;
  const explicit = request.headers.get("x-genthub-token");
  if (explicit?.trim()) return explicit.trim();
  const q = new URL(request.url).searchParams.get("token");
  return q?.trim() || undefined;
}
