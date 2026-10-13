import { Badge } from "@cloudflare/kumo";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { useHealth } from "../../lib/api/queries";

/**
 * Rendered only when the API is unreachable. There is no perpetual "live" dot —
 * a healthy connection is the quiet default.
 */
export function ApiStatus() {
  const health = useHealth();
  if (!health.isError) return null;

  return (
    <span title="The genthub API is unreachable — retrying automatically.">
      <Badge variant="error" icon={<WarningCircleIcon size={13} />}>
        Offline
      </Badge>
    </span>
  );
}
