import {
  GearIcon,
  GitPullRequestIcon,
  HouseIcon,
  PlugsConnectedIcon,
  PulseIcon,
  RocketLaunchIcon,
  StackIcon,
  UsersThreeIcon,
} from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";
import { consoleBase } from "../../lib/app-config";

/** Join the console base with a sub-path (empty base → root-relative). */
const at = (sub?: string): string => (sub ? `${consoleBase}/${sub}` : consoleBase || "/");

export interface NavItem {
  path: string;
  label: string;
  description: string;
  icon: Icon;
}

/**
 * Route map — single source of truth for every link in the app.
 * The console base is configurable (`app-config.ts`): the hosted demo mounts it
 * at `/playground/*` so `/` stays a Cloudflare-style landing page, while a
 * self-host can set `VITE_APP_BASE=""` to serve the console at its own root.
 */
export const routes = {
  landing: "/",
  overview: at(),
  coordination: at("coordination"),
  fleet: at("fleet"),
  runs: at("runs"),
  changes: at("changes"),
  repos: at("repos"),
  connect: at("connect"),
  settings: at("settings"),
  docs: "/docs",
  apiReference: "/v1/reference",
} as const;

/** Detail routes are parameterized — not part of the flat `routes` map. */
export const repoDetailPath = (name: string) => at(`repos/${name}`);

/** Primary navigation — used by the sidebar, ⌘K palette, and overview "View all" links. */
export const NAV: NavItem[] = [
  {
    path: routes.overview,
    label: "Overview",
    description: "Live coordination summary",
    icon: HouseIcon,
  },
  {
    path: routes.coordination,
    label: "Coordination",
    description: "Leases and the coordinator event log",
    icon: PulseIcon,
  },
  {
    path: routes.fleet,
    label: "Fleet",
    description: "Registered agents",
    icon: UsersThreeIcon,
  },
  {
    path: routes.runs,
    label: "Runs",
    description: "Tasks executed by the managed runner",
    icon: RocketLaunchIcon,
  },
  {
    path: routes.changes,
    label: "Changes",
    description: "Change proposals and declared scope",
    icon: GitPullRequestIcon,
  },
  {
    path: routes.repos,
    label: "Repositories",
    description: "Repos and their coordination state",
    icon: StackIcon,
  },
  {
    path: routes.connect,
    label: "Connect",
    description: "MCP, CLI, and agent credentials",
    icon: PlugsConnectedIcon,
  },
  {
    path: routes.settings,
    label: "Settings",
    description: "Model provider and platform configuration",
    icon: GearIcon,
  },
];