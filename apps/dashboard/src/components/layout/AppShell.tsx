import { useState } from "react";
import {
  Badge,
  Button,
  PoweredByCloudflare,
  RefreshButton,
  Sidebar,
} from "@cloudflare/kumo";
import { BroadcastIcon, SignInIcon, StackIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { NAV } from "./nav";
import { ApiStatus } from "./ApiStatus";
import { LiveStatus } from "./LiveStatus";
import { CommandMenu } from "./CommandMenu";
import { CothinkPanel, CothinkToggle } from "./CothinkPanel";
import { RepoPicker } from "./RepoPicker";
import { SignInDialog } from "./SignInDialog";
import { ThemeToggle } from "./ThemeToggle";
import { UserMenu } from "./UserMenu";
import { useHealth } from "../../lib/api/queries";
import { useLive } from "../../lib/live";
import { useRepoStream } from "../../lib/stream";
import { useSession } from "../../lib/session";

/** App chrome: a collapsible Kumo sidebar plus a top bar of live controls. */
export function AppShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const { autoRefresh, setAutoRefresh } = useLive();
  const health = useHealth();
  const { status, user } = useSession();

  const [signInOpen, setSignInOpen] = useState(false);
  // The cothink column: docked right on desktop (main view animates beside
  // it), full-width sheet on mobile. State lives here so it survives routes.
  const [cothinkOpen, setCothinkOpen] = useState(false);

  // Follow the coordinator's event stream for the selected repo.
  useRepoStream();

  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);

  // Only spin on an explicit refresh — not on every background refetch, which
  // would make the button look like a perpetual "live" indicator.
  const refresh = async () => {
    setRefreshing(true);
    try {
      await queryClient.invalidateQueries();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <Sidebar.Provider className="h-screen" defaultOpen collapsible="icon">
      <Sidebar>
        <Sidebar.Header>
          <div className="flex items-center gap-2">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-[#ff5e1f] text-white">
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
          Collapse control + Cloudflare badge sit on one row. Kumo's Footer is a
          fixed `h-12 ... overflow-hidden` row, so we let it auto-size; the badge
          is compacted so it and the trigger fit side by side at 260px.
        */}
        <Sidebar.Footer className="h-auto items-center justify-between gap-2 px-3 py-2 group-data-[state=collapsed]/sidebar:justify-center">
          <PoweredByCloudflare className="min-w-0 px-2 py-1.5 text-xs group-data-[state=collapsed]/sidebar:hidden" />
          <Sidebar.Trigger className="shrink-0" />
        </Sidebar.Footer>
      </Sidebar>
      <Sidebar.Rail />

      <main className="flex min-w-0 flex-1 flex-col bg-kumo-canvas">
        {/*
          Top bar, mobile-first: the picker shrinks, and status/search controls
          progressively hide so the header stays usable from 320px up.
          Kumo's Sidebar auto-collapses to a sheet below 768px (mobileBreakpoint).
        */}
        <header className="flex h-14 shrink-0 items-center gap-2 overflow-x-auto border-b border-kumo-hairline px-3 sm:gap-3 sm:px-4">
          {/* Mobile: the sidebar collapses to a sheet, so the header needs its
              own trigger — the one in Sidebar.Footer only exists when open. */}
          <Sidebar.Trigger className="shrink-0 md:hidden" />
          <RepoPicker />
          <div className="hidden md:block">
            <CommandMenu />
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            <CothinkToggle
              open={cothinkOpen}
              onToggle={() => setCothinkOpen((o) => !o)}
            />
            {status === "ready" && !user ? (
              <Button
                variant="secondary"
                size="sm"
                icon={SignInIcon}
                title="Sign in to act on the workspace"
                onClick={() => setSignInOpen(true)}
              >
                <span className="hidden sm:inline">Sign in</span>
              </Button>
            ) : null}
            {health.data ? (
              <span className="hidden text-xs text-kumo-subtle sm:inline">
                v{health.data.version}
              </span>
            ) : null}
            <div className="hidden md:block">
              <ApiStatus />
            </div>
            <div className="hidden sm:block">
              <LiveStatus />
            </div>
            <Button
              variant="ghost"
              shape="square"
              size="sm"
              className="hidden sm:inline-flex"
              aria-label={autoRefresh ? "Pause live updates" : "Resume live updates"}
              title={autoRefresh ? "Pause live updates" : "Resume live updates"}
              onClick={() => setAutoRefresh(!autoRefresh)}
              icon={
                <BroadcastIcon
                  size={15}
                  weight={autoRefresh ? "fill" : "regular"}
                  className={autoRefresh ? "text-kumo-brand" : undefined}
                />
              }
            />
            <RefreshButton
              aria-label="Refresh data"
              title="Refresh data"
              size="sm"
              loading={refreshing}
              onClick={refresh}
            />
            <ThemeToggle />
            <UserMenu onSignIn={() => setSignInOpen(true)} />
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-auto p-4 sm:p-6">
          <Outlet />
        </div>
      </main>

      {/* Docked cothink column — its own grid track; shrinks the view. */}
      <CothinkPanel
        open={cothinkOpen}
        onClose={() => setCothinkOpen(false)}
        signedIn={Boolean(user)}
      />

      <SignInDialog open={signInOpen} onOpenChange={setSignInOpen} />
    </Sidebar.Provider>
  );
}