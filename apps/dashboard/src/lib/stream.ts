import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRepo } from "./repo-context";
import { useLive } from "./live";
import { queryKeys } from "./api/queries";

/** Coalesce bursts of stream events into a single round of cache invalidation. */
const DEBOUNCE_MS = 250;
/** Exponential backoff ceiling for WebSocket reconnects. */
const MAX_BACKOFF_MS = 10_000;
/** Give up on a socket that never finishes its handshake. */
const HANDSHAKE_TIMEOUT_MS = 8_000;
/** Never-opened attempts before we fall back to Server-Sent Events. */
const FALLBACK_AFTER_ATTEMPTS = 3;
/** Keepalive; the DO answers "ping" with "pong" without waking (hibernation). */
const PING_MS = 30_000;

/**
 * Subscribe to the repo's live event feed and turn pushes into TanStack Query
 * cache invalidations.
 *
 * Transport: a **hibernatable WebSocket** to the coordinator Durable Object
 * (so the object can sleep while the console is idle). If the socket can't be
 * established, we degrade to **Server-Sent Events**, which the same endpoint
 * serves. Either way the dashboard is pushed to — it never polls. The slow
 * interval in `useLive().intervalMs` is only a safety net while the feed is
 * down, so if both transports are blocked the UI still updates.
 */
export function useRepoStream(): void {
  const { repo } = useRepo();
  const { autoRefresh, setStatus } = useLive();
  const queryClient = useQueryClient();
  const lastSeq = useRef(0);

  useEffect(() => {
    if (!autoRefresh || !repo) {
      setStatus("idle");
      return;
    }

    let disposed = false;
    let ws: WebSocket | null = null;
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let handshakeTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let attempts = 0;
    let everOpened = false;

    const invalidate = () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.leases(repo) });
      queryClient.invalidateQueries({ queryKey: queryKeys.eventsRoot(repo) });
      queryClient.invalidateQueries({ queryKey: queryKeys.changes(repo) });
      queryClient.invalidateQueries({ queryKey: queryKeys.activityRoot(repo) });
    };

    const onMessage = (raw: string) => {
      let event: { seq?: number } | null = null;
      try {
        event = JSON.parse(raw) as { seq?: number };
      } catch {
        // "pong" or another keepalive frame — not a domain event.
        return;
      }
      if (!event || typeof event !== "object") return;
      if (typeof event.seq === "number" && event.seq > lastSeq.current) {
        lastSeq.current = event.seq;
      }
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(invalidate, DEBOUNCE_MS);
    };

    const feedUrl = (since: number) =>
      `/v1/leases/stream?repo=${encodeURIComponent(repo)}&since=${since}`;

    const clearTimers = () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (debounceTimer) clearTimeout(debounceTimer);
      if (handshakeTimer) clearTimeout(handshakeTimer);
      if (pingTimer) clearInterval(pingTimer);
      reconnectTimer = debounceTimer = handshakeTimer = null;
      pingTimer = null;
    };

    const teardownSocket = () => {
      if (handshakeTimer) {
        clearTimeout(handshakeTimer);
        handshakeTimer = null;
      }
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      if (ws) {
        ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
        try {
          ws.close();
        } catch {
          /* already closed */
        }
        ws = null;
      }
    };

    const scheduleReconnect = () => {
      if (disposed) return;
      const delay = Math.min(1_000 * 2 ** attempts, MAX_BACKOFF_MS);
      attempts += 1;
      reconnectTimer = setTimeout(() => {
        // Only degrade to SSE if the socket never once came up.
        if (!everOpened && attempts > FALLBACK_AFTER_ATTEMPTS) connectSse();
        else connectWs();
      }, delay);
    };

    function connectSse() {
      teardownSocket();
      setStatus("connecting");
      const source = new EventSource(feedUrl(lastSeq.current));
      es = source;
      source.onopen = () => {
        everOpened = true;
        setStatus("open");
      };
      source.onmessage = (event) => onMessage(event.data);
      // EventSource reconnects on its own; we just reflect the health.
      source.onerror = () => setStatus("error");
    }

    function connectWs() {
      if (disposed) return;
      teardownSocket();
      setStatus("connecting");
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      let socket: WebSocket;
      try {
        socket = new WebSocket(`${proto}//${location.host}${feedUrl(lastSeq.current)}`);
      } catch {
        attempts += 1;
        scheduleReconnect();
        return;
      }
      ws = socket;

      handshakeTimer = setTimeout(() => {
        if (socket.readyState === WebSocket.CONNECTING) {
          teardownSocket();
          scheduleReconnect();
        }
      }, HANDSHAKE_TIMEOUT_MS);

      socket.onopen = () => {
        if (handshakeTimer) {
          clearTimeout(handshakeTimer);
          handshakeTimer = null;
        }
        attempts = 0;
        everOpened = true;
        setStatus("open");
        pingTimer = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) socket.send("ping");
        }, PING_MS);
      };
      socket.onmessage = (event) => {
        if (typeof event.data === "string") onMessage(event.data);
      };
      socket.onerror = () => setStatus("error");
      socket.onclose = () => {
        teardownSocket();
        setStatus("error");
        scheduleReconnect();
      };
    }

    connectWs();

    return () => {
      disposed = true;
      clearTimers();
      teardownSocket();
      if (es) {
        es.close();
        es = null;
      }
      setStatus("idle");
    };
  }, [autoRefresh, repo, queryClient, setStatus]);
}
