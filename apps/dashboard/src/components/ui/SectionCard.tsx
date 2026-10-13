import { LayerCard, Text } from "@cloudflare/kumo";
import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

interface SectionCardProps {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  /** Override the body padding (e.g. "p-0" when the body is a full-bleed table). */
  contentClassName?: string;
}

/** Titled content panel — the main layout block on every page. */
export function SectionCard({
  title,
  description,
  actions,
  children,
  contentClassName,
}: SectionCardProps) {
  return (
    <LayerCard className="overflow-hidden rounded-xl border border-kumo-hairline bg-kumo-base p-0">
      <div className="flex items-start justify-between gap-4 border-b border-kumo-hairline px-4 py-3">
        <div className="min-w-0">
          <Text variant="heading3" as="h2">
            {title}
          </Text>
          {description ? (
            <Text variant="secondary" size="sm">
              {description}
            </Text>
          ) : null}
        </div>
        {actions ? <div className="shrink-0">{actions}</div> : null}
      </div>
      <div className={cn(contentClassName ?? "p-4")}>{children}</div>
    </LayerCard>
  );
}
