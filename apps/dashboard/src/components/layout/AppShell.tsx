import { Badge, PoweredByCloudflare, RefreshButton, Sidebar, Switch } from "@cloudflare/kumo";
import { StackIcon } from "@phosphor-icons/react";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { NAV } from "./nav";
import { ApiStatus } from "./ApiStatus";
import { LiveStatus } from "./LiveStatus";
import { CommandMenu } from "./CommandMenu";
import { RepoPicker } from "./RepoPicker";
import { ThemeToggle } from "./ThemeToggle";
import { UserMenu } from "./UserMenu";
import { useHealth } from "../../lib/api/queries";
import { useLive } from "../../lib/live";
import { useRepoStream } from "../../lib/stream";

/** App chrome: a collapsible Kumo sidebar plus a top bar of live controls. */
export function AppShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const { autoRefresh, setAutoRefresh } = useLive();
  const health = useHealth();

  // Follow the coordinator's event stream for the selected repo.
  useRepoStream();

  const queryClient = useQueryClient();
  const isFetching = useIsFetching() > 0;

  return (
    <Sidebar.Provider className="h-screen" defaultOpen collapsible="icon">
      <Sidebar>
        <Sidebar.Header>
          <div className="flex items-center gap-2">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-kumo-brand text-white">
              <StackIcon size={16} weight="fill" />
            </span>
            <span className="flex items-center gap-2 group-data-[state=collapsed]/sidebar:hidden">
              <span className="text-sm font-semibold tracking-tight text-kumo-strong">Genthub</span>
              <Badge variant="beta">Beta</Badge>
            </span>
          </div>
        </Sidebar.Header>

        <Sidebar.Content>
          <Sidebar.Group>
            <Sidebar.Menu>
              {NAV.map(({ path, label, icon }) => (
                <Sidebar.MenuButton
                  key={path}
                  icon={icon}
                  active={location.pathname === path}
                  tooltip={label}
                  onClick={() => navigate(path)}
                >
                  {label}
                </Sidebar.MenuButton>
              ))}
            </Sidebar.Menu>
          </Sidebar.Group>
        </Sidebar.Content>

        {/*
          Collapse control + Cloudflare badge live on the sidebar itself. Kumo's
          Sidebar.Footer is a fixed `h-12 ... overflow-hidden` row, which clips
          anything taller than one line — so we let it auto-size and stack.
        */}
        <Sidebar.Footer className="h-auto flex-col gap-2 py-2.5">
          <div className="group-data-[state=collapsed]/sidebar:hidden">
            <PoweredByCloudflare />
          </div>
          <Sidebar.Trigger />
        </Sidebar.Footer>
      </Sidebar>
      <Sidebar.Rail />

      <main className="flex min-w-0 flex-1 flex-col bg-kumo-canvas">
        <header className="flex items-center gap-3 border-b border-kumo-hairline px-4 py-2.5">
          <RepoPicker />
          <div className="ml-auto flex items-center gap-2">
            {health.data ? (
              <span className="hidden text-xs text-kumo-subtle sm:inline">
                v{health.data.version}
              </span>
            ) : null}
            <ApiStatus />
            <LiveStatus />
            <div className="hidden sm:flex">
              <Switch
                size="sm"
                label="Live"
                checked={autoRefresh}
                onCheckedChange={setAutoRefresh}
              />
            </div>
            <RefreshButton
              aria-label="Refresh data"
              loading={isFetching}
              onClick={() => queryClient.invalidateQueries()}
            />
            <CommandMenu />
            <ThemeToggle />
            <UserMenu />
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-auto p-6">
          <Outlet />
        </div>
      </main>
    </Sidebar.Provider>
  );
}
