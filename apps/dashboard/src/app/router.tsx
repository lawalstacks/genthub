import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { AppShell } from "../components/layout/AppShell";
import { RepoProvider } from "../lib/repo-context";
import { OverviewPage } from "../features/overview/OverviewPage";
import { CoordinationPage } from "../features/coordination/CoordinationPage";
import { FleetPage } from "../features/fleet/FleetPage";
import { ChangesPage } from "../features/changes/ChangesPage";
import { ReposPage } from "../features/repos/ReposPage";

const router = createBrowserRouter([
  {
    path: "/",
    element: (
      <RepoProvider>
        <AppShell />
      </RepoProvider>
    ),
    children: [
      { index: true, element: <OverviewPage /> },
      { path: "coordination", element: <CoordinationPage /> },
      { path: "fleet", element: <FleetPage /> },
      { path: "changes", element: <ChangesPage /> },
      { path: "repos", element: <ReposPage /> },
    ],
  },
]);

export function AppRouter() {
  return <RouterProvider router={router} />;
}
