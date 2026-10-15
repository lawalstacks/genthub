import { useEffect, useRef, useState } from "react";
import { Badge, Button } from "@cloudflare/kumo";
import { BrainIcon, PaperPlaneRightIcon, PlugsIcon } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../../lib/api/client";
import {
  queryKeys,
  useCothinkHistory,
  useSupervisorFeed,
  useSupervisorSettings,
} from "../../lib/api/queries";
import { useLive } from "../../lib/live";
import { useRepo } from "../../lib/repo-context";
import type { CothinkTurn, SupervisorSettings } from "../../lib/api/types";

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
 * Cothink — the operator ↔ Thinker panel (P2).
 *
 * - chat: history is durable on the Thinker and replayed via
 *   /v1/cothink/history, so refreshes and devices keep the thread; the
 *   session is keyed per signed-in actor.
 * - not connected: deployments without a Thinker get a connect card —
 *   paste a Thinker URL + bridge token (hosted-Thinker bridge, saved to
 *   settings) and the panel goes live without a redeploy.
 * - feed: the supervisor's ledger voice — supervisor.* verdicts/notes for
 *   the selected repo, live via the repo stream's cache invalidation.
 */
export function CothinkPanel() {
  const { repo } = useRepo();
  const { setAutoRefresh } = useLive();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<CothinkTurn[]>([]);
  const [draft, setDraft] = useState("");
  const [thinking, setThinking] = useState(false);
  const seeded = useRef(false);

  const settings = useSupervisorSettings();
  const connected = settings.data?.connected ?? false;
  const history = useCothinkHistory(open && connected);
  const feed = useSupervisorFeed(repo, 20);
  const events = feed.data ?? [];

  // Seed the panel from the Thinker's durable transcript once it loads;
  // after that, local sends append in place (no history race).
  useEffect(() => {
    if (open && connected && history.data && !seeded.current) {
      setTurns(history.data);
      seeded.current = true;
    }
  }, [open, connected, history.data]);

  const send = async () => {
    const message = draft.trim();
    if (!message || thinking) return;
    setDraft("");
    setThinking(true);
    try {
      const { reply } = await apiFetch<{ reply: string }>("/cothink", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message }),
      });
      seeded.current = true;
      setTurns((t) => [
        ...t,
        { role: "user", text: message, at: Date.now() },
        { role: "thinker", text: reply, at: Date.now() },
      ]);
      // The Thinker likely posted verdicts while answering — pull them in.
      if (repo) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.supervisor(repo) });
      }
    } catch (err) {
      seeded.current = true;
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
    <div className="relative">
      <Button
        variant="ghost"
        size="sm"
        icon={BrainIcon}
        aria-label="Cothink — talk to the platform supervisor"
        title="Cothink — talk to the Thinker; see its verdicts"
        onClick={() => setOpen(!open)}
        className={open ? "text-kumo-brand" : undefined}
      >
        <span className="hidden lg:inline">Cothink</span>
        {!connected && settings.data ? (
          <span className="ml-1 inline-flex size-1.5 rounded-full bg-kumo-subtle" aria-hidden />
        ) : null}
      </Button>

      {open ? (
        <div className="absolute right-0 top-full z-50 mt-2 flex w-[min(26rem,calc(100vw-1.5rem))] flex-col rounded-lg border border-kumo-hairline bg-kumo-surface shadow-lg">
          {settings.isLoading ? (
            <p className="px-3 py-6 text-center text-xs text-kumo-subtle">checking the supervisor…</p>
          ) : !connected ? (
            <ConnectCard
              busy={false}
              onConnected={() => {
                void queryClient.invalidateQueries({ queryKey: queryKeys.supervisorSettings });
                void queryClient.invalidateQueries({ queryKey: queryKeys.cothinkHistory });
                seeded.current = false;
              }}
            />
          ) : (
            <>
              {/* Chat — the operator's half of cothink. */}
              <div className="max-h-56 overflow-y-auto space-y-2 p-3">
                {turns.length === 0 ? (
                  <p className="text-center text-xs text-kumo-subtle py-4">
                    Talk to the Thinker — it reads the whole ledger and remembers this thread.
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
                            : "inline-block bg-[#ff5e1f]/8 text-kumo-default border border-[#ff5e1f]/20"
                        }`}
                      >
                        {t.text}
                      </p>
                    </div>
                  ))
                )}
                {thinking ? (
                  <p className="text-[10px] text-kumo-subtle animate-pulse">the Thinker is thinking…</p>
                ) : null}
              </div>

              <div className="flex items-center gap-1.5 border-t border-kumo-hairline p-2">
                <input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void send();
                    }
                  }}
                  placeholder="Ask the Thinker…"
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
              <div className="border-t border-kumo-hairline">
                <div className="flex items-center justify-between px-3 py-1.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-kumo-subtle">
                    Ledger verdicts
                  </span>
                  <span className="text-[10px] text-kumo-subtle">
                    {settings.data?.source === "env" ? "own thinker" : "hosted"} · {repo ?? "—"}
                  </span>
                </div>
                <div className="max-h-40 overflow-y-auto space-y-1.5 px-2 pb-2">
                  {events.length === 0 ? (
                    <p className="px-1 py-3 text-center text-[11px] text-kumo-subtle">
                      No verdicts yet — the Thinker posts here when it steers the fleet.
                    </p>
                  ) : (
                    events.map((e) => (
                      <div key={e.id} className="rounded-md border border-kumo-hairline px-2.5 py-1.5">
                        <div className="flex items-center gap-2">
                          <Badge className={`border ${KIND_STYLE[e.type] ?? KIND_STYLE["supervisor.note"]}`}>
                            {e.type.replace("supervisor.", "")}
                          </Badge>
                          <span className="ml-auto text-[10px] text-kumo-subtle">{ago(e.createdAt)}</span>
                        </div>
                        {e.message ? (
                          <p className="mt-1 text-[11px] leading-snug whitespace-pre-wrap break-words text-kumo-default">
                            {e.message}
                          </p>
                        ) : null}
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Live updates: the repo stream pushes verdicts; make sure polling is on. */}
              <button
                type="button"
                className="border-t border-kumo-hairline px-3 py-1.5 text-left text-[10px] text-kumo-subtle hover:text-kumo-default"
                onClick={() => setAutoRefresh(true)}
              >
                verdicts stream in live · updates paused? click to resume
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Shown when no Thinker is connected. Self-hosters can't deploy the Thinker
 * themselves (it ships with the platform, not the public repo), so the
 * path is: paste a Thinker Worker URL + the bridge token it shares —
 * saved to settings, live immediately, no redeploy.
 */
function ConnectCard({ onConnected }: { busy: boolean; onConnected: () => void }) {
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);

  const connect = useMutation({
    mutationFn: () =>
      apiFetch<SupervisorSettings>("/settings/supervisor", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ thinkerUrl: url.trim(), bridgeToken: token.trim() }),
      }),
    onSuccess: onConnected,
    onError: (err: Error) => setError(err.message),
  });

  return (
    <div className="p-3 space-y-2">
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
