import { LayerCard, Text } from "@cloudflare/kumo";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRightIcon } from "@phosphor-icons/react";
import { cn } from "../../lib/cn";

interface StatCardProps {
  label: string;
  value: ReactNode;
  hint?: string;
  icon?: ReactNode;
  /** When set, the whole tile becomes a link to a relevant page. */
  href?: string;
}

/** Compact KPI tile used across the overview; optionally drills into a page. */
export function StatCard({ label, value, hint, icon, href }: StatCardProps) {
  const inner = (
    <>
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
    </>
  );

  const classes = cn(
    "flex flex-col gap-2 rounded-xl border border-kumo-hairline bg-kumo-base p-4",
    href && "transition-colors hover:border-kumo-brand/50 hover:bg-kumo-elevated",
  );

  if (href) {
    return (
      <Link
        to={href}
        className={cn(
          classes,
          "group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kumo-brand/40",
        )}
      >
        {inner}
        <span className="inline-flex items-center gap-1 text-xs font-medium text-kumo-subtle transition-colors group-hover:text-kumo-brand">
          View all
          <ArrowRightIcon size={12} weight="bold" aria-hidden />
        </span>
      </Link>
    );
  }

  return <LayerCard className={classes}>{inner}</LayerCard>;
}