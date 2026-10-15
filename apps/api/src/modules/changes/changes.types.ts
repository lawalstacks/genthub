import type { Scope } from "@genthub/contracts";

export interface DeclareChangeInput {
  taskId: string;
  agentId: string;
  repoName: string;
  branch?: string;
  intent: string;
  scope: Scope;
  ttlMs?: number;
  /**
   * The run-owned fork this change works in (fork-per-run). Verified against
   * dispatch's run record; omitted = shared-repo flow.
   */
  forkRepo?: string;
}
