import { Tooltip } from "@cloudflare/kumo";
import { DesktopIcon, MoonIcon, SunIcon } from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";
import { useTheme } from "../../lib/theme";
import type { ThemeMode } from "../../lib/theme";
import { cn } from "../../lib/cn";

const OPTIONS: Array<{ mode: ThemeMode; label: string; icon: Icon }> = [
  { mode: "light", label: "Light", icon: SunIcon },
  { mode: "dark", label: "Dark", icon: MoonIcon },
  { mode: "system", label: "System", icon: DesktopIcon },
];

/** Segmented pill for the colour theme (light / dark / follow system). */
export function ThemeToggle() {
  const { mode, setMode } = useTheme();

  return (
    <div
      role="radiogroup"
      aria-label="Colour theme"
      className="flex items-center gap-0.5 rounded-full border border-kumo-hairline bg-kumo-recessed p-0.5"
    >
      {OPTIONS.map(({ mode: value, label, icon: OptionIcon }) => {
        const active = mode === value;
        return (
          <Tooltip
            key={value}
            side="bottom"
            content={`${label} theme`}
            render={
              <button
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={`${label} theme`}
                onClick={() => setMode(value)}
                className={cn(
                  "flex size-6.5 items-center justify-center rounded-full outline-none transition-colors",
                  "focus-visible:ring-2 focus-visible:ring-kumo-brand",
                  active
                    ? "bg-kumo-base text-kumo-strong shadow-sm"
                    : "text-kumo-subtle hover:text-kumo-default",
                )}
              >
                <OptionIcon size={14} weight={active ? "fill" : "regular"} />
              </button>
            }
          />
        );
      })}
    </div>
  );
}
