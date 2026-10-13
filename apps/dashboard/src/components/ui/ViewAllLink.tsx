import { ArrowRightIcon } from "@phosphor-icons/react";
import { Link } from "react-router-dom";
import { cn } from "../../lib/cn";

interface ViewAllLinkProps {
  to: string;
  label?: string;
}

/** Compact "View all →" link used to drill from an overview card into a page. */
export function ViewAllLink({ to, label = "View all" }: ViewAllLinkProps) {
  return (
    <Link
      to={to}
      className={cn(
        "inline-flex items-center gap-1 text-xs font-medium text-kumo-brand",
        "hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kumo-brand/40",
      )}
    >
      {label}
      <ArrowRightIcon size={12} weight="bold" aria-hidden />
    </Link>
  );
}