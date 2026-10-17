import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CommandPalette } from "@cloudflare/kumo";
import {
  ArrowsClockwiseIcon,
  BookIcon,
  MagnifyingGlassIcon,
  StackIcon,
} from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";
import { useNavigate } from "react-router-dom";
import { NAV } from "./nav";
import { useRepo } from "../../lib/repo-context";
import { useLive } from "../../lib/live";

interface CommandItem {
  id: string;
  title: string;
  icon: Icon;
  run: () => void;
}

/**
 * ⌘K command palette — jump between pages, switch repositories, and toggle live
 * updates. Renders its own trigger button (a Cloudflare-style search pill).
 */
export function CommandMenu() {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const navigate = useNavigate();
  const { repos, setRepo } = useRepo();
  const { autoRefresh, setAutoRefresh } = useLive();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const items = useMemo<CommandItem[]>(() => {
    const pages: CommandItem[] = NAV.map((item) => ({
      id: `page:${item.path}`,
      title: `Go to ${item.label}`,
      icon: item.icon,
      run: () => navigate(item.path),
    }));
    const repositories: CommandItem[] = repos.map((repo) => ({
      id: `repo:${repo.name}`,
      title: `Switch to ${repo.name}`,
      icon: StackIcon,
      run: () => setRepo(repo.name),
    }));
    const actions: CommandItem[] = [
      {
        id: "action:auto-refresh",
        title: autoRefresh ? "Pause live updates" : "Resume live updates",
        icon: ArrowsClockwiseIcon,
        run: () => setAutoRefresh(!autoRefresh),
      },
      {
        id: "action:reference",
        title: "Open API reference",
        icon: BookIcon,
        run: () => window.open("/v1/reference", "_blank", "noopener,noreferrer"),
      },
    ];
    return [...pages, ...repositories, ...actions];
  }, [repos, navigate, setRepo, autoRefresh, setAutoRefresh]);

  // A palette selection can fire from both `onSelect` and the item's `onClick`
  // (mouse vs. keyboard); debounce by id so an action never runs twice in a tick.
  const lastRun = useRef<{ id: string; at: number }>({ id: "", at: 0 });
  const runItem = useCallback((item: CommandItem) => {
    const now = Date.now();
    if (lastRun.current.id === item.id && now - lastRun.current.at < 400) return;
    lastRun.current = { id: item.id, at: now };
    item.run();
    setOpen(false);
  }, []);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="hidden h-8 min-w-56 items-center gap-2 rounded-lg border border-kumo-hairline bg-kumo-recessed px-3 text-sm text-kumo-subtle outline-none transition-colors hover:bg-kumo-elevated focus-visible:ring-2 focus-visible:ring-kumo-brand md:flex"
      >
        <MagnifyingGlassIcon size={15} />
        <span className="flex-1 text-left">Search…</span>
        <kbd className="rounded border border-kumo-hairline bg-kumo-base px-1.5 py-0.5 font-mono text-[10px] text-kumo-inactive">
          ⌘K
        </kbd>
      </button>

      <CommandPalette.Root
        open={open}
        onOpenChange={setOpen}
        items={items}
        value={search}
        onValueChange={setSearch}
        itemToStringValue={(item: CommandItem) => item.title}
        // Kumo's palette defaults to showing everything (the consumer filters).
        // Without this, typing changed the input but never the results — the
        // header search silently matched nothing.
        filter={(item: CommandItem, query: string) => {
          const q = query.trim().toLowerCase();
          if (!q) return true;
          return item.title.toLowerCase().includes(q);
        }}
        onSelect={(item: CommandItem) => runItem(item)}
        getSelectableItems={(list: CommandItem[]) => list}
      >
        <CommandPalette.Input placeholder="Search pages, repositories, actions…" />
        <CommandPalette.List>
          <CommandPalette.Results>
            {(item: CommandItem) => (
              <CommandPalette.Item key={item.id} value={item} onClick={() => runItem(item)}>
                <span className="flex items-center gap-3">
                  <span className="text-kumo-subtle">
                    <item.icon size={16} />
                  </span>
                  <span>{item.title}</span>
                </span>
              </CommandPalette.Item>
            )}
          </CommandPalette.Results>
          <CommandPalette.Empty>No matches</CommandPalette.Empty>
        </CommandPalette.List>
      </CommandPalette.Root>
    </>
  );
}
