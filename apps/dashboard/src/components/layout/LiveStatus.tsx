import { Badge } from "@cloudflare/kumo";
import { useLive } from "../../lib/live";

/**
 * Quiet live-update indicator. A healthy push stream is the silent default, so
 * this renders nothing when everything is fine and only speaks up when the
 * user has paused updates or the stream is reconnecting.
 */
export function LiveStatus() {
  const { autoRefresh, status } = useLive();

  if (!autoRefresh) {
    return <Badge variant="secondary">Paused</Badge>;
  }
  if (status === "error") {
    return <Badge variant="warning">Reconnecting</Badge>;
  }
  return null;
}
