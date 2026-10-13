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

/** Primary navigation — the single source of truth for routes, sidebar, and palette. */
export const NAV: NavItem[] = [
  { path: "/", label: "Overview", description: "Live coordination summary", icon: HouseIcon },
  {
    path: "/coordination",
    label: "Coordination",
    description: "Leases and the coordinator event log",
    icon: PulseIcon,
  },
  { path: "/fleet", label: "Fleet", description: "Registered agents", icon: UsersThreeIcon },
  {
    path: "/changes",
    label: "Changes",
    description: "Change proposals and declared scope",
    icon: GitPullRequestIcon,
  },
  {
    path: "/repos",
    label: "Repositories",
    description: "Repos and their coordination state",
    icon: StackIcon,
  },
];
