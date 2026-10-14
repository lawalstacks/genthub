import { Select } from "@cloudflare/kumo";
import { useRepo } from "../../lib/repo-context";

/** Repository selector — the axis every coordination view is scoped to. */
export function RepoPicker() {
  const { repos, repo, setRepo, isLoading } = useRepo();

  if (isLoading) {
    return <span className="text-sm text-kumo-subtle">Loading repositories…</span>;
  }
  if (repos.length === 0) {
    return <span className="text-sm text-kumo-subtle">No repositories yet</span>;
  }

  // `""` (All repositories) renders as the placeholder — same wording, so the
  // trigger reads "All repositories" either way.
  const items = [
    { label: "All repositories", value: "" },
    ...repos.map((r) => ({ label: r.name, value: r.name })),
  ];

  // `label` + `hideLabel` still renders a "Repository" label above the control,
  // squeezing it in the header — use `aria-label` for the accessible name only.
  return (
    <Select
      aria-label="Repository"
      className="w-28 min-w-0 sm:w-64"
      items={items}
      value={repo}
      onValueChange={(v) => setRepo(String(v ?? ""))}
      placeholder="All repositories"
    />
  );
}
