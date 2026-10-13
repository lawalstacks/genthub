import { SkeletonLine as KumoLine } from "@cloudflare/kumo";
import type { CSSProperties, ReactNode } from "react";
import { cn } from "../../lib/cn";

/**
 * Dashboard skeletons, built on Kumo's official `SkeletonLine` (shimmer + CSS
 * variable width). These primitives mirror the real page layout: stat tiles,
 * table rows, and section panels.
 */

/** A line placeholder sized as a percentage of its parent column. */
export function SkeletonLine({
  className,
  width = 100,
  height = 12,
}: {
  className?: string;
  /** Percent of the parent container (0-100). */
  width?: number;
  height?: string | number;
}) {
  return (
    <KumoLine minWidth={width} maxWidth={width} blockHeight={height} className={className} />
  );
}

/** A solid block (charts, banners) built from a full-width skeleton line. */
export function SkeletonBlock({
  className,
  style,
  children,
}: {
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}) {
  const height = style?.height ?? "100%";
  return (
    <div className={cn("overflow-hidden", className)} style={style}>
      <KumoLine
        minWidth={100}
        maxWidth={100}
        blockHeight={typeof height === "number" ? `${height}px` : height}
        className="h-full w-full"
      />
      {children}
    </div>
  );
}

/** Placeholder for a StatCard KPI tile. */
export function SkeletonStatCard() {
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-kumo-hairline bg-kumo-base p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="w-2/5">
          <SkeletonLine width={100} height={12} />
        </div>
        <div className="size-4 shrink-0 overflow-hidden rounded-md">
          <SkeletonLine width={100} height={16} className="h-full w-full" />
        </div>
      </div>
      <div className="w-1/3">
        <SkeletonLine width={100} height={24} />
      </div>
      <div className="w-3/5">
        <SkeletonLine width={100} height={10} />
      </div>
    </div>
  );
}

/** Placeholder for a table: header row plus body rows. */
export function SkeletonTable({ rows = 5, cols = 4 }: { rows?: number; cols?: number }) {
  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-6 border-b border-kumo-hairline px-4 py-2.5">
        {Array.from({ length: cols }).map((_, i) => (
          <div key={i} className="shrink-0" style={{ width: 48 + (i % 3) * 26 }}>
            <SkeletonLine width={100} height={11} />
          </div>
        ))}
      </div>
      {Array.from({ length: rows }).map((_, r) => (
        <div
          key={r}
          className="flex items-center gap-6 border-b border-kumo-hairline/60 px-4 py-3.5 last:border-0"
        >
          {Array.from({ length: cols }).map((_, c) => (
            <div key={c} className="shrink-0" style={{ width: 40 + ((r + c) % 4) * 22 }}>
              <SkeletonLine width={100} height={11} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Placeholder for a SectionCard: titled panel with a variable body shape. */
export function SkeletonSection({
  body = "table",
  rows = 5,
  cols = 4,
}: {
  body?: "table" | "chart" | "lines";
  rows?: number;
  cols?: number;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-kumo-hairline bg-kumo-base">
      <div className="flex items-start justify-between gap-4 border-b border-kumo-hairline px-4 py-3">
        <div className="flex flex-col gap-1.5 py-0.5">
          <div className="w-36">
            <SkeletonLine width={100} height={14} />
          </div>
          <div className="w-56">
            <SkeletonLine width={100} height={10} />
          </div>
        </div>
        <div className="h-5 w-16 shrink-0 overflow-hidden rounded-full">
          <SkeletonLine width={100} height={20} className="h-full w-full" />
        </div>
      </div>
      <div className={body === "table" ? "" : "p-4"}>
        {body === "table" ? (
          <SkeletonTable rows={rows} cols={cols} />
        ) : body === "chart" ? (
          <SkeletonBlock className="h-56 w-full" />
        ) : (
          <div className="flex flex-col gap-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} style={{ width: `${70 - (i % 3) * 15}%` }}>
                <SkeletonLine width={100} height={11} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}