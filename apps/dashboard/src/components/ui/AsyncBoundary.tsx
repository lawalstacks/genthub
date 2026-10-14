import { Banner, Button, Empty, Loader } from "@cloudflare/kumo";
import { WarningCircleIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { ApiError } from "../../lib/api/client";

interface AsyncBoundaryProps {
  isLoading: boolean;
  isError: boolean;
  error?: unknown;
  isEmpty?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyIcon?: ReactNode;
  onRetry?: () => void;
  /** Layout-shaped placeholder shown instead of a centered spinner while loading. */
  skeleton?: ReactNode;
  children: ReactNode;
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return `${error.message} (${error.status})`;
  if (error instanceof Error) return error.message;
  return "Unexpected error";
}

/** Uniform loading / error / empty handling for every data-backed view. */
export function AsyncBoundary({
  isLoading,
  isError,
  error,
  isEmpty,
  emptyTitle = "Nothing here yet",
  emptyDescription,
  emptyIcon,
  onRetry,
  skeleton,
  children,
}: AsyncBoundaryProps) {
  if (isLoading) {
    if (skeleton) return <>{skeleton}</>;
    return (
      <div className="flex items-center justify-center py-16">
        <Loader size={28} />
      </div>
    );
  }

  if (isError) {
    return (
      <Banner
        variant="error"
        icon={<WarningCircleIcon size={20} />}
        title="Failed to load"
        description={errorMessage(error)}
        action={onRetry ? <Button onClick={onRetry}>Retry</Button> : undefined}
      />
    );
  }

  if (isEmpty) {
    return (
      <Empty
        icon={emptyIcon ?? <WarningCircleIcon size={28} />}
        title={emptyTitle}
        description={emptyDescription}
      />
    );
  }

  return <>{children}</>;
}
