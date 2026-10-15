/**
 * In-memory fake of the Cloudflare Artifacts binding, injected into the test
 * Env object we hand to the Hono app during tests.
 *
 * The REAL D1 binding is provided by @cloudflare/vitest-plugin (SQLite-backed,
 * migrations applied). Artifacts has no local emulation, and it is a remote
 * service anyway, so a structural fake is the correct test double — it lets us
 * exercise repo create → fork → mint, and (via `seed`) the content read surface
 * (tree / blob / history) without calling the network.
 */

export interface SeededFile {
  content: string;
  type?: string;
}

const MIME_BY_EXT: Record<string, string> = {
  ts: "text/plain",
  tsx: "text/plain",
  js: "application/javascript",
  json: "application/json",
  md: "text/markdown",
  css: "text/css",
  html: "text/html",
  txt: "text/plain",
  yml: "application/x-yaml",
  yaml: "application/x-yaml",
  svg: "image/svg+xml",
  png: "image/png",
  lock: "text/plain",
};

function guessType(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

/** A mutable directory used only by the tree builder. */
interface DirNode {
  files: Map<string, string>; // name -> blob hash
  dirs: Map<string, DirNode>;
}

export class FakeRepo {
  /**
   * `registry` is the owning namespace (so `fork` can register its child the
   * way `ARTIFACTS.fork` creates a real repo). Absent = a detached repo.
   */
  constructor(public name: string, private registry?: Map<string, FakeRepo>) {}

  private trees = new Map<string, ArtifactsTreeEntry[]>();
  private blobs = new Map<string, Blob>();
  private pathHash = new Map<string, string>();
  private commits: ArtifactsCommitMetadata[] = [];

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
    // Like the real binding: forking an existing name fails instead of
    // silently replacing it (dispatch treats this as idempotent success).
    if (this.registry?.has(name)) throw new Error("ALREADY_EXISTS");
    const child = new FakeRepo(name, this.registry);
    // defaultBranchOnly: the fork carries the baseline's content and history,
    // so validation reads (log/changedPaths) behave like Artifacts.
    child.trees = new Map(this.trees);
    child.blobs = new Map(this.blobs);
    child.pathHash = new Map(this.pathHash);
    child.commits = [...this.commits];
    this.registry?.set(name, child);
    return {
      name,
      remote: `https://git.example.com/${name}.git`,
      defaultBranch: "main",
      token: `tok-${name}`,
    };
  }

  /**
   * Seed the repo with a flat set of files, building a real nested Git tree so
   * `readTree` / `readCommit` / `readFile` / `log` all behave like Artifacts.
   */
  seed(files: Record<string, string | SeededFile>): void {
    this.trees.clear();
    this.blobs.clear();
    this.pathHash.clear();

    const root: DirNode = { files: new Map(), dirs: new Map() };
    for (const [path, value] of Object.entries(files)) {
      const spec = typeof value === "string" ? { content: value } : value;
      const segments = path.split("/").filter(Boolean);
      let dir = root;
      for (let i = 0; i < segments.length - 1; i++) {
        const seg = segments[i]!;
        if (!dir.dirs.has(seg)) dir.dirs.set(seg, { files: new Map(), dirs: new Map() });
        dir = dir.dirs.get(seg)!;
      }
      const name = segments[segments.length - 1]!;
      const hash = `blob:${path}`;
      this.blobs.set(hash, new Blob([spec.content], { type: spec.type ?? guessType(path) }));
      this.pathHash.set(path, hash);
      dir.files.set(name, hash);
    }

    const rootHash = "root-tree";
    const visit = (dir: DirNode, prefix: string): string => {
      const hash = prefix === "" ? rootHash : `tree:${prefix}`;
      const entries: ArtifactsTreeEntry[] = [];
      for (const [name, blobHash] of dir.files) {
        entries.push({ name, mode: "100644", hash: blobHash, type: "blob" });
      }
      for (const [name, child] of dir.dirs) {
        const childPath = prefix ? `${prefix}/${name}` : name;
        entries.push({ name, mode: "40000", hash: visit(child, childPath), type: "tree" });
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      this.trees.set(hash, entries);
      return hash;
    };
    visit(root, "");

    this.commits = [
      {
        hash: "c".repeat(40),
        treeHash: rootHash,
        message: "seed commit",
        author: { name: "Seeder", email: "seed@example.com" },
        committer: { name: "Seeder", email: "seed@example.com" },
        parents: [],
        authoredAt: 1_700_000_000,
        committedAt: 1_700_000_000,
      },
    ];
  }

  async readCommit(hash: string): Promise<ArtifactsCommitMetadata | null> {
    return this.commits.find((c) => c.hash === hash) ?? null;
  }

  /** Test hook: record a landed commit (e.g. a promotion's merge) so event
   *  review can read it exactly as it would read a real Artifacts push. */
  addCommit(meta: ArtifactsCommitMetadata): void {
    this.commits.push(meta);
  }

  async readTree(hash: string): Promise<ArtifactsTreeEntry[] | null> {
    return this.trees.get(hash) ?? null;
  }

  async readFile({ path }: { ref: string; path: string }): Promise<Blob | null> {
    const hash = this.pathHash.get(path);
    return hash ? (this.blobs.get(hash) ?? null) : null;
  }

  async log(
    opts: { ref?: string; limit?: number; offset?: number } = {},
  ): Promise<ArtifactsCommitMetadata[]> {
    const offset = opts.offset ?? 0;
    const limit = opts.limit ?? 50;
    return this.commits.slice(offset, offset + limit);
  }

  async info(): Promise<ArtifactsRepoInfo> {
    return {
      id: `id-${this.name}`,
      name: this.name,
      description: null,
      defaultBranch: "main",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      lastPushAt: this.commits.length ? "2026-01-01T00:00:00.000Z" : null,
      source: null,
      readOnly: false,
      remote: `https://git.example.com/${this.name}.git`,
    };
  }
}

export class FakeArtifacts {
  repos = new Map<string, FakeRepo>();

  async create(
    name: string,
    opts: { setDefaultBranch?: string } = {},
  ): Promise<{ name: string; remote: string; defaultBranch: string; token: string }> {
    this.repos.set(name, new FakeRepo(name, this.repos));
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

  async import(params: {
    source: { url: string; branch?: string; depth?: number };
    target: { name: string; opts?: { description?: string; readOnly?: boolean } };
  }): Promise<{ name: string; remote: string; defaultBranch: string; token: string }> {
    const name = params.target.name;
    this.repos.set(name, new FakeRepo(name, this.repos));
    return {
      name,
      remote: `https://git.example.com/${name}.git`,
      defaultBranch: "main",
      token: `tok-${name}`,
    };
  }

  async delete(name: string): Promise<boolean> {
    return this.repos.delete(name);
  }

  /** Seed content into an existing fake repo (test convenience). */
  async seed(name: string, files: Record<string, string | SeededFile>): Promise<FakeRepo> {
    const repo = await this.get(name);
    repo.seed(files);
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
