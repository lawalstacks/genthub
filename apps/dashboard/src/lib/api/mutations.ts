import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "./client";
import { queryKeys } from "./queries";
import type {
  Agent,
  DeclaredChange,
  LeaseToken,
  MintedAgentToken,
  MintedRepo,
  MintedToken,
  ModelSettings,
  ModelSettingsInput,
  PromoteResult,
  PushResult,
  ReviewRequest,
  Run,
  Scope,
  Task,
} from "./types";

/**
 * Write surface: the console's action layer. Every mutation goes through
 * `apiFetch` (same-origin, cookie-authenticated) and invalidates the read keys
 * it can affect, so the live console updates without a manual refresh.
 *
 * All actions are owner/admin-gated server-side; a signed-out caller gets 401
 * and the dialog surfaces it inline.
 */

export interface DeclareChangeInput {
  taskId: string;
  agentId: string;
  repoName: string;
  branch?: string;
  intent: string;
  scope: Scope;
  ttlMs?: number;
}

export function useCreateRepo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; description?: string; readOnly?: boolean }) =>
      apiFetch<MintedRepo>("/repos", { method: "POST", body: JSON.stringify(input) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.repos }),
  });
}

/** Import a public git remote (e.g. GitHub) into a new repo. */
export function useImportRepo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      url: string;
      name: string;
      branch?: string;
      depth?: number;
      description?: string;
    }) => apiFetch<MintedRepo>("/repos/import", { method: "POST", body: JSON.stringify(input) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.repos }),
  });
}

export function useRegisterAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; trustTier?: number; allowedScopes?: string[] }) =>
      apiFetch<{ agent: Agent; token?: string }>("/agents", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.agents }),
  });
}

/**
 * Mint or rotate an agent credential. The plaintext token is returned exactly
 * once, so the caller must show it immediately and never re-fetch it.
 */
export function useMintAgentToken() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (agentId: string) =>
      apiFetch<MintedAgentToken>(`/agents/${agentId}/token`, { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.agents }),
  });
}

export function useCreateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { goal: string; baselineRepo?: string; baselineCommit?: string }) =>
      apiFetch<{ task: Task }>("/tasks", { method: "POST", body: JSON.stringify(input) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.tasks }),
  });
}

/** Assign a task to a registered agent (the identity that will declare work). */
export function useAssignTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { taskId: string; agentId: string }) =>
      apiFetch<{ task: Task }>(`/tasks/${input.taskId}/assign`, {
        method: "POST",
        body: JSON.stringify({ agentId: input.agentId }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.tasks }),
  });
}

/**
 * Dispatch a task to the managed runner. Creates a durable run (Queue →
 * Workflow → sandbox); the run then streams on the live bus. We invalidate the
 * run list and the task list (dispatch flips the task to in_progress).
 */
export function useDispatchTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      taskId: string;
      repo?: string;
      paths?: string[];
      intent?: string;
      targetRef?: string;
    }) =>
      apiFetch<{ run: Run }>(`/tasks/${input.taskId}/dispatch`, {
        method: "POST",
        body: JSON.stringify({
          repo: input.repo,
          paths: input.paths,
          intent: input.intent,
          targetRef: input.targetRef,
        }),
      }),
    onSuccess: (_r, input) => {
      qc.invalidateQueries({ queryKey: queryKeys.runs() });
      qc.invalidateQueries({ queryKey: queryKeys.runs(input.taskId) });
      qc.invalidateQueries({ queryKey: queryKeys.tasks });
    },
  });
}

/**
 * Fan-out dispatch: run many tasks at once with one shared scope. Every call
 * fires in parallel (wall-clock stays ~one dispatch) and settles
 * independently — the mutation resolves to per-task results so a partial
 * failure is visible, not swallowed. Dispatch flips each task to
 * in_progress, so both lists are invalidated when the dust settles.
 */
export function useBatchDispatchTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      taskIds: string[];
      paths: string[];
      intent?: string;
      repo?: string;
      targetRef?: string;
    }) =>
      Promise.allSettled(
        input.taskIds.map((taskId) =>
          apiFetch<{ run: Run }>(`/tasks/${taskId}/dispatch`, {
            method: "POST",
            body: JSON.stringify({
              repo: input.repo,
              paths: input.paths,
              intent: input.intent,
              targetRef: input.targetRef,
            }),
          }),
        ),
      ),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: queryKeys.runs() });
      qc.invalidateQueries({ queryKey: queryKeys.tasks });
    },
  });
}

/** Mint a repo-scoped git token (read public, write owner-only). */
export function useMintRepoToken() {
  return useMutation({
    mutationFn: (input: { repo: string; scope: "read" | "write"; ttl?: number }) =>
      apiFetch<MintedToken>(`/repos/${input.repo}/tokens`, {
        method: "POST",
        body: JSON.stringify({ scope: input.scope, ttl: input.ttl }),
      }),
  });
}

export function useDeclareChange() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: DeclareChangeInput) =>
      apiFetch<DeclaredChange>("/changes", { method: "POST", body: JSON.stringify(input) }),
    onSuccess: (_result, input) => {
      qc.invalidateQueries({ queryKey: ["changes"] });
      qc.invalidateQueries({ queryKey: queryKeys.leases(input.repoName) });
      qc.invalidateQueries({ queryKey: queryKeys.eventsRoot(input.repoName) });
    },
  });
}

export function useReleaseChange() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; repo: string }) =>
      apiFetch<{ changeId: string; released: boolean }>(`/changes/${input.id}/release`, {
        method: "POST",
      }),
    onSuccess: (_r, input) => {
      qc.invalidateQueries({ queryKey: ["changes"] });
      qc.invalidateQueries({ queryKey: queryKeys.leases(input.repo) });
      qc.invalidateQueries({ queryKey: queryKeys.eventsRoot(input.repo) });
    },
  });
}

/** Mint the lease-scoped write token an agent uses to push. */
export function useMintChangeToken() {
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<LeaseToken>(`/changes/${id}/token`, { method: "POST" }),
  });
}

export function usePushChange() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; repo: string; headCommit: string }) =>
      apiFetch<PushResult>(`/changes/${input.id}/push`, {
        method: "POST",
        body: JSON.stringify({ headCommit: input.headCommit }),
      }),
    onSuccess: (_r, input) => {
      qc.invalidateQueries({ queryKey: ["changes"] });
      qc.invalidateQueries({ queryKey: queryKeys.leases(input.repo) });
      qc.invalidateQueries({ queryKey: queryKeys.eventsRoot(input.repo) });
      // The review verdict lands in the change's own detail view.
      qc.invalidateQueries({ queryKey: ["change", input.id] });
    },
  });
}

export function usePromoteChange() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; repo: string; ref?: string }) =>
      apiFetch<PromoteResult>(`/changes/${input.id}/promote`, {
        method: "POST",
        body: JSON.stringify({ ref: input.ref }),
      }),
    onSuccess: (_r, input) => {
      qc.invalidateQueries({ queryKey: ["changes"] });
      qc.invalidateQueries({ queryKey: queryKeys.leases(input.repo) });
      qc.invalidateQueries({ queryKey: queryKeys.eventsRoot(input.repo) });
      // The default branch moved, so the whole repo read surface is stale.
      qc.invalidateQueries({ queryKey: ["repo", input.repo] });
    },
  });
}

/** Save the platform model configuration (BYOK). Owner/admin-gated server-side. */
export function useSaveModelSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ModelSettingsInput) =>
      apiFetch<ModelSettings>("/settings/model", {
        method: "PUT",
        body: JSON.stringify(input),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.modelSettings }),
  });
}

/** Request a second-party review of a change (Phase 3). */
export function useRequestReview() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { changeId: string; requestedFrom?: string }) =>
      apiFetch<ReviewRequest>(`/reviews/${input.changeId}/request`, {
        method: "POST",
        body: JSON.stringify({ requestedFrom: input.requestedFrom || undefined }),
      }),
    onSuccess: (_r, input) => {
      qc.invalidateQueries({ queryKey: queryKeys.reviews(input.changeId) });
    },
  });
}

/** Approve or reject a pending review request (Phase 3). */
export function useRespondReview() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      requestId: string;
      changeId: string;
      verdict: "approved" | "rejected";
      reason?: string;
    }) =>
      apiFetch<ReviewRequest>(`/reviews/${input.requestId}/respond`, {
        method: "POST",
        body: JSON.stringify({ verdict: input.verdict, reason: input.reason || undefined }),
      }),
    onSuccess: (_r, input) => {
      qc.invalidateQueries({ queryKey: queryKeys.reviews(input.changeId) });
    },
  });
}
