/** Read-side views over a repo's coordinator (active leases, events). */
export interface LeaseListResult {
  repo: string;
  activeCount: number;
  conflicted: number;
  stats: { active: number; granted: number; denied: number; expired: number };
  leases: unknown[];
}
