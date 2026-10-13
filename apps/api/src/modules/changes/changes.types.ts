import type { Scope } from "@genthub/contracts";

export interface DeclareChangeInput {
  taskId: string;
  agentId: string;
  repoName: string;
  branch?: string;
  intent: string;
  scope: Scope;
  ttlMs?: number;
}
