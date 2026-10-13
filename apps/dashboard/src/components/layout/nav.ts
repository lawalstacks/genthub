import {
  GitPullRequestIcon,
  HouseIcon,
  PulseIcon,
  StackIcon,
  UsersThreeIcon,
} from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";

export interface NavItem {
  path: string;
  label: string;
  description: string;
  icon: Icon;
}

/**
 * Route map — single source of truth for every link in the app.
 * The console lives under /playground/* so `/` stays a Cloudflare-style landing
 * page and `/docs` holds the self-host/deploy guide.
 */
export const routes = {
  landing: "/",
  overview: "/playground",
  coordination: "/playground/coordination",
  fleet: "/playground/fleet",
  changes: "/playground/changes",
  repos: "/playground/repos",
  docs: "/docs",
  apiReference: "/v1/reference",
} as const;

/** Detail routes are parameterized — not part of the flat `routes` map. */
export const repoDetailPath = (name: string) => `/playground/repos/${name}`;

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
];