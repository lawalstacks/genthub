import { useEffect, useRef, useState } from "react";
import { Badge, Button } from "@cloudflare/kumo";
import {
  BrainIcon,
  ClockCounterClockwiseIcon,
  PaperPlaneRightIcon,
  PlugsIcon,
  PlusIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../../lib/api/client";
import {
  queryKeys,
  useCothinkHistory,
  useCothinkSessions,
  useSupervisorFeed,
  useSupervisorSettings,
} from "../../lib/api/queries";
import { useLive } from "../../lib/live";
import { useRepo } from "../../lib/repo-context";
import type { CothinkSession, CothinkTurn } from "../../lib/api/types";

/** Compact relative time for feed/chat rows ("12s", "4m", "2h"). */
function ago(ts: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** Verdict = the supervisor's decision, on the one accent. Everything else stays neutral. */
const KIND_STYLE: Record<string, string> = {
  "supervisor.verdict": "border-[#ff5e1f]/40 bg-[#ff5e1f]/10 text-[#ff5e1f]",
  "supervisor.warning": "border-kumo-warning/40 bg-kumo-warning/10 text-kumo-warning",
  "supervisor.note": "border-kumo-hairline bg-kumo-subtle/10 text-kumo-subtle",
};

/**
 * Header toggle — opens/closes the docked cothink column. The dot marks a
 * deployment with no Thinker connected yet.
 */
export function CothinkToggle({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}) {
  const settings = useSupervisorSettings();
  const connected = settings.data?.connected ?? false;
  return (
    <Button
      variant="ghost"
      size="sm"
      icon={BrainIcon}
      aria-label="Cothink — chat with the platform supervisor"
      aria-expanded={open}
      title="Cothink — chat with the Thinker; see its verdicts"
      onClick={onToggle}
      className={open ? "text-kumo-brand" : undefined}
    >
      <span className="hidden lg:inline">Cothink</span>
      {!connected && settings.data ? (
        <span className="ml-1 inline-flex size-1.5 rounded-full bg-kumo-subtle" aria-hidden />
      ) : null}
    </Button>
  );
}

/**
 * Cothink — a docked right column, not a floating dropdown (P2 sessions).
 *
 * - Layout: takes its own column on desktop while the main view animates to
 *   its remaining width; full-width sheet below 768px. Lives in AppShell, so
 *   it persists across routes.
 * - Sessions: "New session" starts a blank thread; the history list switches
 *   between past threads — each replays its durable transcript from the
 *   Thinker. Sessions are per signed-in person.
 * - Not connected: the column shows the connect card — Thinker URL + bridge
 *   token saved to settings, live immediately, nothing to redeploy.
 * - Feed: the supervisor's ledger voice — supervisor.* verdicts/notes for the
 *   selected repo, live via the repo stream's cache invalidation.
 */
export function CothinkPanel({
  open,
  onClose,
  signedIn,
}: {
  open: boolean;
  onClose: () => void;
  signedIn: boolean;
}) {
  const { repo } = useRepo();
  const { setAutoRefresh } = useLive();
  const queryClient = useQueryClient();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showSessions, setShowSessions] = useState(false);
  const [turns, setTurns] = useState<CothinkTurn[]>([]);
  const [draft, setDraft] = useState("");
  const [thinking, setThinking] = useState(false);
  const [starting, setStarting] = useState(false);
  // Local sends win over refetches for the thread they belong to.
  const dirty = useRef(false);
  const seededFor = useRef<string | null>(null);

  const settings = useSupervisorSettings();
  const connected = settings.data?.connected ?? false;

  const sessionsQuery = useCothinkSessions(open && signedIn);
  const sessions = sessionsQuery.data ?? [];
  // Active thread = the picked one if still listed, else the most recent.
  const activeId =
    (selectedId && sessions.some((s) => s.id === selectedId) ? selectedId : sessions[0]?.id) ??
    null;
  const activeTitle =
    sessions.find((s) => s.id === activeId)?.title || (activeId ? "Untitled session" : "");

  const history = useCothinkHistory(open && connected && signedIn, activeId ?? undefined);
  const feed = useSupervisorFeed(repo, 20);

  // Seed the transcript from durable history whenever the active thread
  // changes; after a local send (dirty), keep the local turns in place.
  useEffect(() => {
    if (seededFor.current !== activeId) {
      dirty.current = false;
      seededFor.current = activeId;
      setTurns(history.data ?? []);
    } else if (!dirty.current && history.data) {
      setTurns(history.data);
    }
  }, [activeId, history.data]);

  const startNew = async () => {
    if (starting) return;
    setStarting(true);
    try {
      const created = await apiFetch<CothinkSession>("/cothink/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      setSelectedId(created.id);
      setShowSessions(false);
      seededFor.current = created.id;
      dirty.current = false;
      setTurns([]);
      void queryClient.invalidateQueries({ queryKey: queryKeys.cothinkSessions });
    } finally {
      setStarting(false);
    }
  };

  const send = async () => {
    const message = draft.trim();
    if (!message || thinking || !signedIn) return;
    setDraft("");
    setThinking(true);
    try {
      // No thread yet? The first send starts one (like a fresh messenger).
      let id = activeId;
      if (!id) {
        const created = await apiFetch<CothinkSession>("/cothink/sessions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
        setSelectedId(created.id);
        id = created.id;
        void queryClient.invalidateQueries({ queryKey: queryKeys.cothinkSessions });
      }
      const { reply } = await apiFetch<{ reply: string }>("/cothink", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message, sessionId: id }),
      });
      dirty.current = true;
      seededFor.current = id;
      setTurns((t) => [
        ...t,
        { role: "user", text: message, at: Date.now() },
        { role: "thinker", text: reply, at: Date.now() },
      ]);
      // First message titled the thread; recency moved — refresh the list.
      void queryClient.invalidateQueries({ queryKey: queryKeys.cothinkSessions });
      // The Thinker likely posted verdicts while answering — pull them in.
      if (repo) void queryClient.invalidateQueries({ queryKey: queryKeys.supervisor(repo) });
    } catch (err) {
      dirty.current = true;
      setTurns((t) => [
        ...t,
        { role: "user", text: message, at: Date.now() },
        {
          role: "thinker",
          text: `The Thinker could not be reached: ${err instanceof Error ? err.message : String(err)}`,
          at: Date.now(),
        },
      ]);
    } finally {
      setThinking(false);
    }
  };

  return (
    <aside
      aria-hidden={!open}
      className={`shrink-0 overflow-hidden transition-[width] duration-300 ease-out max-md:fixed max-md:inset-0 max-md:z-40 ${
        open ? "w-full md:w-[400px]" : "invisible w-0 max-md:hidden"
      }`}
    >
      <div className="flex h-full w-full flex-col border-l border-kumo-hairline bg-kumo-surface md:w-[400px]">
        {/* Column header: thread title + session controls + close. */}
        <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-kumo-hairline px-2.5">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-kumo-subtle">
            Cothink
          </span>
          {activeTitle && signedIn && connected ? (
            <span className="min-w-0 truncate text-xs text-kumo-default">— {activeTitle}</span>
          ) : null}
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            <Button
              variant="ghost"
              size="sm"
              icon={ClockCounterClockwiseIcon}
              aria-label="Session history"
              title="Session history"
              disabled={!signedIn}
              className={showSessions ? "text-kumo-brand" : undefined}
              onClick={() => setShowSessions((v) => !v)}
            />
            <Button
              variant="ghost"
              size="sm"
              icon={PlusIcon}
              aria-label="New session"
              title="New session"
              disabled={!signedIn || !connected || starting}
              loading={starting}
              onClick={() => void startNew()}
            />
            <Button
              variant="ghost"
              size="sm"
              icon={XIcon}
              aria-label="Close cothink"
              title="Close"
              onClick={onClose}
            />
          </div>
        </div>

        {!signedIn ? (
          <p className="flex-1 items-center justify-center px-6 text-center text-xs text-kumo-subtle flex">
            Sign in to talk to the Thinker — each person keeps their own sessions.
          </p>
        ) : settings.isLoading ? (
          <p className="px-3 py-6 text-center text-xs text-kumo-subtle">checking the supervisor…</p>
        ) : !connected ? (
          <ConnectCard
            onConnected={() => {
              void queryClient.invalidateQueries({ queryKey: queryKeys.supervisorSettings });
              void queryClient.invalidateQueries({ queryKey: queryKeys.cothinkHistory });
              void queryClient.invalidateQueries({ queryKey: queryKeys.cothinkSessions });
              seededFor.current = null;
            }}
          />
        ) : showSessions ? (
          /* Session history — switch threads; each replays its own transcript. */
          <div className="flex-1 overflow-y-auto space-y-1.5 p-2">
            {sessions.length === 0 ? (
              <p className="px-2 py-6 text-center text-xs text-kumo-subtle">
                No sessions yet — start one and the Thinker remembers it separately.
              </p>
            ) : (
              sessions.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(s.id);
                    setShowSessions(false);
                  }}
                  className={`w-full rounded-md border px-2.5 py-2 text-left transition-colors ${
                    s.id === activeId
                      ? "border-[#ff5e1f]/40 bg-[#ff5e1f]/8"
                      : "border-kumo-hairline hover:bg-kumo-subtle/10"
                  }`}
                >
                  <span className="block truncate text-xs text-kumo-strong">
                    {s.title || "Untitled session"}
                  </span>
                  <span className="text-[10px] text-kumo-subtle">
                    updated {ago(s.updatedAt)} ago
                  </span>
                </button>
              ))
            )}
          </div>
        ) : (
          <>
            {/* Transcript */}
            <div className="max-h-none flex-1 overflow-y-auto space-y-2 p-3">
              {sessionsQuery.isLoading ? (
                <p className="py-4 text-center text-xs text-kumo-subtle">loading sessions…</p>
              ) : sessions.length === 0 ? (
                <div className="py-6 text-center">
                  <p className="text-xs text-kumo-subtle">
                    Start a session — every thread with the Thinker is kept separately and
                    durably.
                  </p>
                  <Button
                    variant="primary"
                    size="sm"
                    icon={PlusIcon}
                    className="mt-3"
                    loading={starting}
                    onClick={() => void startNew()}
                  >
                    Start a session
                  </Button>
                </div>
              ) : turns.length === 0 && !thinking ? (
                <p className="py-4 text-center text-xs text-kumo-subtle">
                  {history.isLoading
                    ? "loading this session…"
                    : "Say something — the Thinker reads the whole ledger and remembers this thread."}
                </p>
              ) : (
                turns.map((t, i) => (
                  <div key={i} className={t.role === "user" ? "text-right" : undefined}>
                    <span className="text-[10px] uppercase tracking-wide text-kumo-subtle">
                      {t.role === "user" ? "you" : "thinker"} · {ago(t.at)}
                    </span>
                    <p
                      className={`mt-0.5 whitespace-pre-wrap break-words rounded-md px-2.5 py-1.5 text-xs ${
                        t.role === "user"
                          ? "inline-block bg-kumo-subtle/20 text-kumo-strong"
                          : "inline-block border border-[#ff5e1f]/20 bg-[#ff5e1f]/8 text-kumo-default"
                      }`}
                    >
                      {t.text}
                    </p>
                  </div>
                ))
              )}
              {thinking ? (
                <p className="animate-pulse text-[10px] text-kumo-subtle">
                  the Thinker is thinking…
                </p>
              ) : null}
            </div>

            {/* Input */}
            <div className="flex shrink-0 items-center gap-1.5 border-t border-kumo-hairline p-2">
              <input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void send();
                  }
                }}
                placeholder={activeId ? "Ask the Thinker…" : "Ask the Thinker… (starts a session)"}
                aria-label="Message the Thinker"
                className="min-w-0 flex-1 rounded-md border border-kumo-hairline bg-transparent px-2.5 py-1.5 text-xs text-kumo-strong outline-none focus:border-[#ff5e1f]/50"
              />
              <Button
                variant="primary"
                size="sm"
                icon={PaperPlaneRightIcon}
                aria-label="Send"
                title="Send"
                disabled={!draft.trim() || thinking}
                onClick={() => void send()}
              />
            </div>

            {/* Feed — the supervisor's half: verdicts already in the ledger. */}
            <div className="shrink-0 border-t border-kumo-hairline">
              <div className="flex items-center justify-between px-3 py-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-kumo-subtle">
                  Ledger verdicts
                </span>
                <span className="text-[10px] text-kumo-subtle">
                  {settings.data?.source === "env" ? "own thinker" : "hosted"} · {repo ?? "—"}
                </span>
              </div>
              <div className="max-h-40 overflow-y-auto space-y-1.5 px-2 pb-2">
                {(feed.data ?? []).length === 0 ? (
                  <p className="px-1 py-3 text-center text-[11px] text-kumo-subtle">
                    No verdicts yet — the Thinker posts here when it steers the fleet.
                  </p>
                ) : (
                  (feed.data ?? []).map((e) => (
                    <div key={e.id} className="rounded-md border border-kumo-hairline px-2.5 py-1.5">
                      <div className="flex items-center gap-2">
                        <Badge className={`border ${KIND_STYLE[e.type] ?? KIND_STYLE["supervisor.note"]}`}>
                          {e.type.replace("supervisor.", "")}
                        </Badge>
                        <span className="ml-auto text-[10px] text-kumo-subtle">{ago(e.createdAt)}</span>
                      </div>
                      {e.message ? (
                        <p className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-snug text-kumo-default">
                          {e.message}
                        </p>
                      ) : null}
                    </div>
                  ))
                )}
              </div>
              {/* Live updates: the repo stream pushes verdicts; make sure polling is on. */}
              <button
                type="button"
                className="w-full border-t border-kumo-hairline px-3 py-1.5 text-left text-[10px] text-kumo-subtle hover:text-kumo-default"
                onClick={() => setAutoRefresh(true)}
              >
                verdicts stream in live · updates paused? click to resume
              </button>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}

/**
 * Shown when no Thinker is connected. Self-hosters can't deploy the Thinker
 * themselves (it ships with the platform, not the public repo), so the
 * path is: paste a Thinker Worker URL + the bridge token it shares —
 * saved to settings, live immediately, no redeploy.
 */
function ConnectCard({ onConnected }: { onConnected: () => void }) {
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);

  const connect = useMutation({
    mutationFn: () =>
      apiFetch<{ connected: boolean }>("/settings/supervisor", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ thinkerUrl: url.trim(), bridgeToken: token.trim() }),
      }),
    onSuccess: onConnected,
    onError: (err: Error) => setError(err.message),
  });

  return (
    <div className="flex-1 space-y-2 overflow-y-auto p-3">
      <div className="flex items-center gap-2">
        <PlugsIcon size={14} className="text-[#ff5e1f]" weight="fill" />
        <span className="text-xs font-semibold text-kumo-strong">The Thinker isn't connected here</span>
      </div>
      <p className="text-[11px] leading-snug text-kumo-subtle">
        Connect one with its Worker URL and the bridge token it shares — the panel goes live
        immediately, nothing to redeploy.
      </p>
      <input
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        placeholder="https://genthub-thinker.example.workers.dev"
        aria-label="Thinker Worker URL"
        className="w-full rounded-md border border-kumo-hairline bg-transparent px-2.5 py-1.5 text-xs text-kumo-strong outline-none focus:border-[#ff5e1f]/50"
      />
      <input
        value={token}
        onChange={(e) => setToken(e.target.value)}
        type="password"
        placeholder="bridge token (LEDGER_TOKEN)"
        aria-label="Bridge token"
        className="w-full rounded-md border border-kumo-hairline bg-transparent px-2.5 py-1.5 text-xs text-kumo-strong outline-none focus:border-[#ff5e1f]/50"
      />
      {error ? <p className="text-[11px] text-kumo-warning">{error}</p> : null}
      <Button
        variant="primary"
        size="sm"
        icon={PlugsIcon}
        disabled={!url.trim() || !token.trim() || connect.isPending}
        loading={connect.isPending}
        onClick={() => connect.mutate()}
      >
        Connect
      </Button>
    </div>
  );
}
