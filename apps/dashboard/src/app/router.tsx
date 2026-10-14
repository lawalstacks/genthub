import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { AppShell } from "../components/layout/AppShell";
import { RepoProvider } from "../lib/repo-context";
import { SessionProvider } from "../lib/session";
import { OverviewPage } from "../features/overview/OverviewPage";
import { CoordinationPage } from "../features/coordination/CoordinationPage";
import { FleetPage } from "../features/fleet/FleetPage";
import { RunsPage } from "../features/runs/RunsPage";
import { ChangesPage } from "../features/changes/ChangesPage";
import { ReposPage } from "../features/repos/ReposPage";
import { RepoDetailPage } from "../features/repos/RepoDetailPage";
import { ConnectPage } from "../features/connect/ConnectPage";
import { SettingsPage } from "../features/settings/SettingsPage";
import { LandingPage } from "../features/landing/LandingPage";
import { DocsPage } from "../features/docs/DocsPage";
import { consoleBase, showLanding } from "../lib/app-config";

/**
 * Route tree (console mount is configurable — see `lib/app-config.ts`):
 *  /             → public landing (hosted only) + console at root (self-host)
 *  <console>/*   → the console (sign-in to act, read-only anonymous)
 *  /docs         → self-host / deploy guide
 *  /v1/*         → served by the API worker (assets fall through to SPA)
 */
const consoleShell = (
  <SessionProvider>
    <RepoProvider>
      <AppShell />
    </RepoProvider>
  </SessionProvider>
);

const router = createBrowserRouter([
  ...(showLanding ? [{ path: "/", element: <LandingPage /> }] : []),
  {
    path: consoleBase || "/",
    element: consoleShell,
    children: [
      { index: true, element: <OverviewPage /> },
      { path: "coordination", element: <CoordinationPage /> },
      { path: "fleet", element: <FleetPage /> },
      { path: "runs", element: <RunsPage /> },
      { path: "changes", element: <ChangesPage /> },
      { path: "repos", element: <ReposPage /> },
      { path: "repos/:name", element: <RepoDetailPage /> },
      { path: "connect", element: <ConnectPage /> },
      { path: "settings", element: <SettingsPage /> },
    ],
  },
  { path: "/docs", element: <DocsPage /> },
]);

export function AppRouter() {
  return <RouterProvider router={router} />;
}