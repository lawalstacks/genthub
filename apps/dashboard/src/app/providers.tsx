import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toasty, TooltipProvider } from "@cloudflare/kumo";
import { ShikiProvider } from "@cloudflare/kumo/code";
import type { LanguageInput } from "@cloudflare/kumo/code";
import type { ReactNode } from "react";
import { ThemeProvider } from "../lib/theme";
import { LiveProvider } from "../lib/live";

/**
 * Grammars to load for syntax highlighting. Shiki is dynamically imported per
 * language, so this list costs nothing until a file with that language is shown.
 * Must include every language `languageForPath` can return.
 */
const SHIKI_LANGUAGES: LanguageInput[] = [
  "javascript",
  "typescript",
  "jsx",
  "tsx",
  "json",
  "jsonc",
  "html",
  "css",
  "python",
  "yaml",
  "markdown",
  "graphql",
  "sql",
  "bash",
  "diff",
  "hcl",
  "toml",
];

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: true,
      staleTime: 2_000,
    },
  },
});

/** App-wide client providers: theme, TanStack Query, live polling, tooltips, toasts. */
export function Providers({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <LiveProvider>
          <ShikiProvider engine="javascript" languages={SHIKI_LANGUAGES}>
            <TooltipProvider>
              <Toasty>{children}</Toasty>
            </TooltipProvider>
          </ShikiProvider>
        </LiveProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
