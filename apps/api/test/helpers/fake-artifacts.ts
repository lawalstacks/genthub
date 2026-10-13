/**
 * In-memory fake of the Cloudflare Artifacts binding, injected into the test
 * Env object we hand to the Hono app during tests.
 *
 * The REAL D1 binding is provided by @cloudflare/vitest-plugin (SQLite-backed,
 * migrations applied). Artifacts has no local emulation, and it is a remote
 * service anyway, so a structural fake is the correct test double — it lets us
 * exercise repo create → fork → mint flows without calling the network.
 */
export class FakeRepo {
  constructor(public name: string) {}

  async createToken(
    scope: "read" | "write",
    ttlSeconds: number,
  ): Promise<{ id: string; plaintext: string; scope: string; expiresAt: string }> {
    return {
      id: `${this.name}-${scope}`,
      plaintext: `tok-${this.name}-${scope}`,
      scope,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
    };
  }

  async fork(
    name: string,
    _opts: { description?: string; defaultBranchOnly?: boolean } = {},
  ): Promise<{ name: string; remote: string; defaultBranch: string; token: string }> {
    return {
      name,
      remote: `https://git.example.com/${name}.git`,
      defaultBranch: "main",
      token: `tok-${name}`,
    };
  }

  /** Read surface: the fake has no Git objects, so reads resolve to `null`. */
  async readCommit(_hash: string): Promise<null> {
    return null;
  }

  async readTree(_hash: string): Promise<null> {
    return null;
  }
}

export class FakeArtifacts {
  repos = new Map<string, FakeRepo>();

  async create(
    name: string,
    opts: { setDefaultBranch?: string } = {},
  ): Promise<{ name: string; remote: string; defaultBranch: string; token: string }> {
    this.repos.set(name, new FakeRepo(name));
    return {
      name,
      remote: `https://git.example.com/${name}.git`,
      defaultBranch: opts.setDefaultBranch ?? "main",
      token: `tok-${name}`,
    };
  }

  async get(name: string): Promise<FakeRepo> {
    const repo = this.repos.get(name);
    if (!repo) throw new Error("NOT_FOUND");
    return repo;
  }

  async list(opts: { limit?: number } = {}): Promise<{
    repos: Array<{ name: string; status: string }>;
    cursor: null;
  }> {
    const names = [...this.repos.keys()].slice(0, opts.limit ?? 100);
    return {
      repos: names.map((n) => ({ name: n, status: "ready" })),
      cursor: null,
    };
  }
}