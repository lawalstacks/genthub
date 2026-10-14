export interface CreateAgentInput {
  id?: string;
  name: string;
  trustTier?: number;
  /** Path prefixes the agent may declare work in. Omit for the whole repo. */
  allowedScopes?: string[];
}
