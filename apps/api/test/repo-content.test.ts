import { beforeAll, describe, expect, it } from "vitest";
import app from "../src/index";
import { adminHeaders, testEnv } from "./env";
import { FakeArtifacts } from "./helpers/fake-artifacts";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);
const fake = env.ARTIFACTS as unknown as FakeArtifacts;

interface TreeEntry {
  name: string;
  path: string;
  type: string;
  mode: string;
  hash: string;
}

const REPO = "code-view-demo";

beforeAll(async () => {
  const res = await request("/v1/repos", {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify({ name: REPO, description: "code view" }),
  });
  expect([201, 409]).toContain(res.status);

  await fake.seed(REPO, {
    "README.md": "# Demo\n",
    "src/index.ts": "export const x = 1;\n",
    "src/lib/util.ts": "export const y = 2;\n",
    "assets/logo.png": { content: "PNG", type: "image/png" },
  });
});

describe("repos — content read surface", () => {
  it("lists the root tree with navigable paths", async () => {
    const res = await request(`/v1/repos/${REPO}/tree`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      entries: TreeEntry[];
      commit: { hash: string };
      path: string;
    };

    const names = body.entries.map((e) => e.name);
    expect(names).toContain("README.md");
    expect(names).toContain("src");
    expect(names).toContain("assets");
    expect(body.path).toBe("");
    expect(body.commit.hash).toBe("c".repeat(40));

    const src = body.entries.find((e) => e.name === "src")!;
    expect(src.type).toBe("tree");
    expect(src.path).toBe("src");

    const readme = body.entries.find((e) => e.name === "README.md")!;
    expect(readme.type).toBe("blob");
    expect(readme.path).toBe("README.md");
  });

  it("lists a subdirectory by path", async () => {
    const res = await request(`/v1/repos/${REPO}/tree?path=src`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { path: string; entries: TreeEntry[] };

    expect(body.path).toBe("src");
    expect(body.entries.map((e) => e.name).sort()).toEqual(["index.ts", "lib"]);
    const index = body.entries.find((e) => e.name === "index.ts")!;
    expect(index.path).toBe("src/index.ts");
    expect(index.type).toBe("blob");
  });

  it("404s for a missing path", async () => {
    const res = await request(`/v1/repos/${REPO}/tree?path=does/not/exist`);
    expect(res.status).toBe(404);
  });

  it("reads a text file inline", async () => {
    const res = await request(`/v1/repos/${REPO}/blob?path=src/index.ts`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      content: string | null;
      binary: boolean;
      truncated: boolean;
      mime: string;
      size: number;
    };
    expect(body.content).toBe("export const x = 1;\n");
    expect(body.binary).toBe(false);
    expect(body.truncated).toBe(false);
    expect(body.mime).toBe("text/plain");
    expect(body.size).toBeGreaterThan(0);
  });

  it("describes a binary file without inlining it", async () => {
    const res = await request(`/v1/repos/${REPO}/blob?path=assets/logo.png`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { binary: boolean; content: string | null; mime: string };
    expect(body.binary).toBe(true);
    expect(body.content).toBeNull();
    expect(body.mime).toBe("image/png");
  });

  it("404s for a missing file", async () => {
    const res = await request(`/v1/repos/${REPO}/blob?path=nope.txt`);
    expect(res.status).toBe(404);
  });

  it("returns commit history", async () => {
    const res = await request(`/v1/repos/${REPO}/log`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      commits: Array<{ message: string; author: { name: string } }>;
    };
    expect(body.commits).toHaveLength(1);
    expect(body.commits[0]!.message).toBe("seed commit");
    expect(body.commits[0]!.author.name).toBe("Seeder");
  });

  it("returns repo metadata", async () => {
    const res = await request(`/v1/repos/${REPO}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { name: string; defaultBranch: string };
    expect(body.name).toBe(REPO);
    expect(body.defaultBranch).toBe("main");
  });

  it("404s for an unknown repo", async () => {
    const res = await request(`/v1/repos/does-not-exist/tree`);
    expect(res.status).toBe(404);
  });
});
