/** Error thrown for any non-2xx API response, carrying the status + JSON body. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Same-origin base path. In prod the API Worker serves the SPA, so this is relative. */
const BASE = "/v1";

/**
 * Operator-token mode: the deployment's admin token pasted into the console
 * (localStorage) and sent as a Bearer header on every request. This is the
 * zero-email path for judges/self-hosters — cookie sessions remain the
 * default when no token is stored.
 */
const OPERATOR_TOKEN_KEY = "genthub_operator_token";

export function getOperatorToken(): string | null {
  try {
    return localStorage.getItem(OPERATOR_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setOperatorToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(OPERATOR_TOKEN_KEY, token);
    else localStorage.removeItem(OPERATOR_TOKEN_KEY);
  } catch {
    /* private mode — token just won't persist */
  }
}

/**
 * Thin fetch wrapper: same-origin, JSON in/out, cookie-aware, structured errors.
 * Every feature goes through this — no ad-hoc fetch calls in components.
 */
export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      accept: "application/json",
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...init?.headers,
    },
  });

  if (!res.ok) {
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      /* non-JSON error body */
    }
    const message =
      (body as { error?: string } | undefined)?.error ?? `request failed (${res.status})`;
    throw new ApiError(res.status, message, body);
  }

  return (await res.json()) as T;
}

/** Build a query string, dropping empty values. */
export function qs(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") search.set(k, String(v));
  }
  const s = search.toString();
  return s ? `?${s}` : "";
}
