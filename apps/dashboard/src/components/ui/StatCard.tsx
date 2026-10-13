import { LayerCard, Text } from "@cloudflare/kumo";
import type { ReactNode } from "react";

interface StatCardProps {
  label: string;
  value: ReactNode;
  hint?: string;
  icon?: ReactNode;
}

/** Compact KPI tile used across the overview. */
export function StatCard({ label, value, hint, icon }: StatCardProps) {
  return (
    <LayerCard className="flex flex-col gap-2 rounded-xl border border-kumo-hairline bg-kumo-base p-4">
      <div className="flex items-center justify-between gap-2">
        <Text variant="secondary" size="sm">
          {label}
        </Text>
        {icon ? <span className="text-kumo-subtle">{icon}</span> : null}
      </div>
      <div className="text-2xl font-semibold tabular-nums text-kumo-strong">{value}</div>
      {hint ? (
        <Text variant="secondary" size="xs">
          {hint}
        </Text>
      ) : null}
    </LayerCard>
  );
}
