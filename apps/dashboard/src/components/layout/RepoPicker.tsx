import { Combobox } from "@cloudflare/kumo";
import { useRepo } from "../../lib/repo-context";

interface RepoOption {
  label: string;
  value: string;
}

/** The `""` (All repositories) option — rendered as the default. */
const ALL: RepoOption = { label: "All repositories", value: "" };

/**
 * Repository selector — the axis every coordination view is scoped to.
 *
 * A Combobox, not a Select: the list is searchable (type to filter) and the
 * dropdown is height-capped, so 200 repos stay one keystroke away instead of
 * a full-screen menu. Selection flows through the shared repo context exactly
 * as before.
 */
export function RepoPicker() {
  const { repos, repo, setRepo, isLoading } = useRepo();

  if (isLoading) {
    return <span className="text-sm text-kumo-subtle">Loading repositories…</span>;
  }
  if (repos.length === 0) {
    return <span className="text-sm text-kumo-subtle">No repositories yet</span>;
  }

  const items: RepoOption[] = [ALL, ...repos.map((r) => ({ label: r.name, value: r.name }))];
  const selected = items.find((i) => i.value === repo) ?? ALL;

  return (
    <Combobox
      items={items}
      value={selected}
      onValueChange={(v) => {
        const picked = v as RepoOption | null;
        setRepo(typeof picked?.value === "string" ? picked.value : "");
      }}
    >
      {/* `label` on the Root would render a visible field label — squeeze in
          the header; keep the accessible name on the input instead. */}
      <Combobox.TriggerInput
        aria-label="Repository"
        placeholder="All repositories"
        className="w-40 min-w-0 sm:w-64"
      />
      <Combobox.Content className="max-h-72 overflow-y-auto">
        <Combobox.List>
          {(item: RepoOption) => <Combobox.Item value={item}>{item.label}</Combobox.Item>}
        </Combobox.List>
        <Combobox.Empty>No repositories</Combobox.Empty>
      </Combobox.Content>
    </Combobox>
  );
}
