/**
 * Console mount configuration.
 *
 * The hosted demo keeps the console under `/playground` so `/` can stay a
 * landing page. A self-host that wants the console at the root of its own
 * domain builds the dashboard with:
 *
 *   VITE_APP_BASE=""          # console at "/" (no /playground prefix)
 *   VITE_APP_MODE=selfhost    # drop the marketing landing page
 *
 * Both default to the hosted behaviour, so an unconfigured build is unchanged.
 */
const RAW_BASE = import.meta.env.VITE_APP_BASE ?? "/playground";
const RAW_MODE = import.meta.env.VITE_APP_MODE ?? "hosted";

/** Normalised console base: no trailing slash, `""` means the site root. */
export const consoleBase = RAW_BASE === "/" ? "" : RAW_BASE.replace(/\/+$/, "");

export type AppMode = "hosted" | "selfhost";
export const appMode: AppMode = RAW_MODE === "selfhost" ? "selfhost" : "hosted";

/**
 * The marketing landing page only belongs on the hosted demo — and only when
 * the console is not already occupying the root (both can't live at `/`).
 */
export const showLanding = appMode === "hosted" && consoleBase !== "";
