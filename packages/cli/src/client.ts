import type {
  Activity,
  ChangeStatus,
  Scope,
  Task,
  TaskStatus,
} from "@genthub/contracts";

/**
 * Typed client for the genthub HTTP API.
 *
 * This is the same surface an agent runner uses: declare an intent (and attempt
 * a scoped lease), mint the lease-scoped write token, push the resulting commit
 * for verification, then promote. No SDK lock-in — it is plain `fetch`, so an
 * agent can be written in any language against the same routes.
 */

export interface GenthubConfig {
  baseUrl: string;
  /** Admin token or an agent token (`agt_…`). Optional for public reads. */
  token?: string;
}

export interface ApiErrorBody {
  error?: string;
  code?: string;
  holders?: string[];
  reason?: string;
  retryAfter?: number;
  change?: { id: string; status: string };
  issues?: Array<{ path: string; message: string }>;
  [k: string]: unknown;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body?: ApiErrorBody,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface DeclareChangeInput {
  taskId: string;
  agentId: string;
  repoName: string;
  intent: string;
  scope: Scope;
  branch?: string;
  ttlMs?: number;
}

export interface DeclareResult {
  change: { id: string; status: ChangeStatus; scope: Scope };
  lease?: { id: string; expiresAt: number; [k: string]: unknown };
}

export class GenthubClient {
  private readonly baseUrl: string;
  private readonly token?: string;

  constructor(config: GenthubConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.token = config.token;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.token) headers.authorization = `Bearer ${this.token}`;

    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    const text = await res.text();
    const data = text ? (JSON.parse(text) as unknown) : undefined;

    if (!res.ok) {
      const err = (data ?? {}) as ApiErrorBody;
      throw new ApiError(
        res.status,
        err.code ?? err.error ?? "error",
        err.error ?? `request failed (${res.status})`,
        err,
      );
    }
    return data as T;
  }

  // — Health & identity -----------------------------------------------------

  health(): Promise<{ ok: boolean; service: string; version: string }> {
    return this.request("GET", "/v1/health");
  }

  // — Agents ----------------------------------------------------------------

  listAgents(limit = 100): Promise<{ agents: unknown[] }> {
    return this.request("GET", `/v1/agents?limit=${limit}`);
  }

  registerAgent(input: {
    id?: string;
    name: string;
    trustTier?: number;
  }): Promise<{ agent: Record<string, unknown>; token?: string }> {
    return this.request("POST", "/v1/agents", input);
  }

  mintAgentToken(id: string): Promise<{ token: string; prefix: string }> {
    return this.request("POST", `/v1/agents/${encodeURIComponent(id)}/token`);
  }

  // — Tasks -----------------------------------------------------------------

  listTasks(): Promise<{ tasks: Task[] }> {
    return this.request("GET", "/v1/tasks");
  }

  createTask(input: {
    goal: string;
    baselineRepo?: string;
    baselineCommit?: string;
  }): Promise<{ task: { id: string; goal: string; status: string } }> {
    return this.request("POST", "/v1/tasks", input);
  }

  taskDetail(id: string): Promise<{ task: Task; changes: unknown[] }> {
    return this.request("GET", `/v1/tasks/${encodeURIComponent(id)}`);
  }

  assignTask(id: string, agentId: string): Promise<{ task: Task }> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(id)}/assign`, { agentId });
  }

  setTaskStatus(id: string, status: TaskStatus): Promise<{ task: Task }> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(id)}/status`, { status });
  }

  // — Changes ---------------------------------------------------------------

  listChanges(filters: {
    repo?: string;
    status?: string;
    limit?: number;
  } = {}): Promise<{ changes: unknown[] }> {
    const q = new URLSearchParams();
    if (filters.repo) q.set("repo", filters.repo);
    if (filters.status) q.set("status", filters.status);
    if (filters.limit) q.set("limit", String(filters.limit));
    const qs = q.toString();
    return this.request("GET", `/v1/changes${qs ? `?${qs}` : ""}`);
  }

  /**
   * Declare an intent and attempt an atomic scoped lease. A 409 means the lease
   * was denied because an overlapping holder is active — surfaced with the
   * holders and when the earliest one frees up.
   */
  async declareChange(input: DeclareChangeInput): Promise<DeclareResult> {
    try {
      return await this.request<DeclareResult>("POST", "/v1/changes", input);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        throw new ApiError(409, "lease_denied", "lease denied — overlapping holder active", err.body);
      }
      throw err;
    }
  }

  changeDetail(id: string): Promise<{ change: Record<string, unknown>; reviews: unknown[] }> {
    return this.request("GET", `/v1/changes/${encodeURIComponent(id)}`);
  }

  releaseChange(id: string): Promise<{ changeId: string; released: boolean }> {
    return this.request("POST", `/v1/changes/${encodeURIComponent(id)}/release`);
  }

  mintChangeToken(id: string): Promise<{ token: string; expiresAt: number }> {
    return this.request("POST", `/v1/changes/${encodeURIComponent(id)}/token`);
  }

  pushChange(
    id: string,
    body: { headCommit: string; changedPaths?: string[] },
  ): Promise<Record<string, unknown>> {
    return this.request("POST", `/v1/changes/${encodeURIComponent(id)}/push`, body);
  }

  promoteChange(
    id: string,
    body: { mergeCommit?: string; ref?: string } = {},
  ): Promise<Record<string, unknown>> {
    return this.request("POST", `/v1/changes/${encodeURIComponent(id)}/promote`, body);
  }

  // — Activity --------------------------------------------------------------

  recordActivity(
    changeId: string,
    input: { type: string; message?: string; detail?: unknown; milestone?: boolean },
  ): Promise<{ activity: Activity }> {
    return this.request("POST", `/v1/changes/${encodeURIComponent(changeId)}/activity`, input);
  }

  listActivity(filters: {
    repo?: string;
    change?: string;
    limit?: number;
  }): Promise<{ activity: Activity[] }> {
    const q = new URLSearchParams();
    if (filters.repo) q.set("repo", filters.repo);
    if (filters.change) q.set("change", filters.change);
    if (filters.limit) q.set("limit", String(filters.limit));
    return this.request("GET", `/v1/activity?${q.toString()}`);
  }

  // — Coordination reads ----------------------------------------------------

  leases(repo: string): Promise<Record<string, unknown>> {
    return this.request("GET", `/v1/leases?repo=${encodeURIComponent(repo)}`);
  }

  events(repo: string, limit = 50): Promise<{ events: unknown[] }> {
    return this.request(
      "GET",
      `/v1/leases/events?repo=${encodeURIComponent(repo)}&limit=${limit}`,
    );
  }

  // — Repos -----------------------------------------------------------------

  listRepos(): Promise<{ repos: unknown[] }> {
    return this.request("GET", "/v1/repos");
  }

  createRepo(input: {
    name: string;
    description?: string;
  }): Promise<Record<string, unknown>> {
    return this.request("POST", "/v1/repos", input);
  }

  importRepo(input: {
    url: string;
    name: string;
    branch?: string;
    description?: string;
  }): Promise<Record<string, unknown>> {
    return this.request("POST", "/v1/repos/import", input);
  }

  repoInfo(name: string): Promise<Record<string, unknown>> {
    return this.request("GET", `/v1/repos/${encodeURIComponent(name)}`);
  }

  mintRepoToken(name: string, scope: "read" | "write" = "write"): Promise<{
    token: string;
    expiresAt: string;
  }> {
    return this.request("POST", `/v1/repos/${encodeURIComponent(name)}/tokens`, { scope });
  }
}
