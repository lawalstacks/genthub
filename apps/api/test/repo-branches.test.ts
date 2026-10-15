import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../src/index";
import { parseRefAdvertisement } from "../src/modules/repos/repos.repository";
import { adminHeaders, testEnv } from "./env";

const env = testEnv();
const request = (path: string, init?: RequestInit) => app.request(path, init ?? {}, env);

/** Encode one pkt-line the way the Git smart-HTTP protocol does. */
function pkt(payload: string): string {
  return `${(payload.length + 4).toString(16).padStart(4, "0")}${payload}`;
}

const SHA_MAIN = "1".repeat(40);
const SHA_FEATURE = "2".repeat(40);
const SHA_TAG = "3".repeat(40);

/** A realistic v0 advertisement: banner + HEAD(caps) + two branches + a tag. */
function advertisement(): string {
  return (
    pkt("# service=git-upload-pack\n") +
    "0000" +
    pkt(`${SHA_MAIN} HEAD\0multi_ack symref=HEAD:refs/heads/main agent=gitty/1.0\n`) +
    pkt(`${SHA_MAIN} refs/heads/main\n`) +
    pkt(`${SHA_FEATURE} refs/heads/feature/login\n`) +
    pkt(`${SHA_TAG} refs/tags/v1.0.0\n`) +
    "0000"
  );
}

describe("parseRefAdvertisement", () => {
  it("reads HEAD, the default-branch symref, and every ref", () => {
    const ad = parseRefAdvertisement(advertisement());
    expect(ad.head).toBe(SHA_MAIN);
    expect(ad.defaultBranch).toBe("main");
    expect(ad.refs).toEqual([
      { name: "refs/heads/main", hash: SHA_MAIN },
      { name: "refs/heads/feature/login", hash: SHA_FEATURE },
      { name: "refs/tags/v1.0.0", hash: SHA_TAG },
    ]);
  });

  it("tolerates an empty stream", () => {
    expect(parseRefAdvertisement("0000")).toEqual({
      head: null,
      defaultBranch: null,
      refs: [],
    });
  });
});

describe("GET /v1/repos/{name}/branches", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("lists branches from the git ref advertisement", async () => {
    await request("/v1/repos", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ name: "branchy" }),
    });

    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(advertisement(), {
          status: 200,
          headers: { "content-type": "application/x-git-upload-pack-advertisement" },
        }),
    );

    const res = await request("/v1/repos/branchy/branches");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      repo: string;
      defaultBranch: string;
      head: string | null;
      branches: { name: string; hash: string }[];
    };
    expect(body.repo).toBe("branchy");
    expect(body.defaultBranch).toBe("main");
    expect(body.head).toBe(SHA_MAIN);
    // Tags are filtered out; branches are sorted by name.
    expect(body.branches).toEqual([
      { name: "feature/login", hash: SHA_FEATURE },
      { name: "main", hash: SHA_MAIN },
    ]);
  });

  it("404s for an unknown repo", async () => {
    const res = await request("/v1/repos/nope/branches");
    expect(res.status).toBe(404);
  });

  it("502s when the remote advertisement fails", async () => {
    await request("/v1/repos", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ name: "branchy-bad" }),
    });
    vi.stubGlobal("fetch", async () => new Response("nope", { status: 500 }));

    const res = await request("/v1/repos/branchy-bad/branches");
    expect(res.status).toBe(502);
    expect(((await res.json()) as { code: string }).code).toBe("git_error");
  });
});
