import { describe, expect, it } from "vitest";
import { forkNameFor } from "../src/lib/fork-name";
import { REPO_NAME_RE } from "../src/modules/repos/repos.validator";

const runId = "10fc3222-0a47-4e06-b64c-9af4de90524e";

describe("forkNameFor — readable, deterministic fork names", () => {
  it("names the fork after the repo and a short run id", () => {
    expect(forkNameFor({ repoName: "demo-repo", runId })).toBe(
      "fork-demo-repo-10fc32220a47",
    );
  });

  it("includes the agent when one is known at dispatch", () => {
    expect(forkNameFor({ repoName: "demo-repo", agentId: "runner-637ed5e5", runId })).toBe(
      "runner-637ed5e5-fork-demo-repo-10fc32220a47",
    );
  });

  it("is deterministic: same inputs reuse the same fork (retry-safe)", () => {
    const a = forkNameFor({ repoName: "demo-repo", runId });
    const b = forkNameFor({ repoName: "demo-repo", runId });
    expect(a).toBe(b);
  });

  it("differs per run", () => {
    const other = forkNameFor({ repoName: "demo-repo", runId: "b7d1c9a2-1111-2222-3333-444455556666" });
    expect(other).not.toBe(forkNameFor({ repoName: "demo-repo", runId }));
  });

  it("slugs hostile input into a valid repo name", () => {
    const name = forkNameFor({
      repoName: "My Repo! with spaces/and·weird—chars",
      agentId: "Agent_UPPER",
      runId,
    });
    expect(name).toMatch(REPO_NAME_RE);
  });

  it("always produces a name that passes the repo-name rule", () => {
    const long = "a".repeat(120);
    const names = [
      forkNameFor({ repoName: "x", runId }),
      forkNameFor({ repoName: long, agentId: long, runId }),
      forkNameFor({ repoName: "---", agentId: "!!!", runId: "----" }),
    ];
    for (const name of names) {
      expect(name).toMatch(REPO_NAME_RE);
      expect(name.length).toBeLessThanOrEqual(128);
    }
  });

  it("caps length while keeping the agent and run id intact", () => {
    const long = "r".repeat(120);
    const name = forkNameFor({ repoName: long, agentId: "runner-abc12345", runId });
    expect(name.length).toBeLessThanOrEqual(128);
    expect(name.startsWith("runner-abc12345-fork-")).toBe(true);
    expect(name.endsWith("-10fc32220a47")).toBe(true);
  });
});
