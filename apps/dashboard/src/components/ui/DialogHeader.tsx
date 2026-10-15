import { Dialog } from "@cloudflare/kumo";
import type { ReactNode } from "react";

interface DialogHeaderProps {
  title: ReactNode;
  description?: ReactNode;
}

/**
 * Consistent dialog heading: a prominent title above a muted description.
 *
 * Kumo's `Dialog.Title` / `Dialog.Description` render unstyled primitives and
 * Tailwind's preflight flattens the browser defaults, so without this the title
 * and description look identical. Use this at the top of every dialog so the
 * hierarchy is the same everywhere.
 */
export function DialogHeader({ title, description }: DialogHeaderProps) {
  return (
    <div className="flex flex-col gap-1.5">
      <Dialog.Title className="text-lg font-semibold text-balance text-kumo-strong">
        {title}
      </Dialog.Title>
      {description ? (
        <Dialog.Description className="max-w-prose text-sm text-pretty text-kumo-subtle">
          {description}
        </Dialog.Description>
      ) : null}
    </div>
  );
}
