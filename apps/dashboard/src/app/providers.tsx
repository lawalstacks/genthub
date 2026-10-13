import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toasty, TooltipProvider } from "@cloudflare/kumo";
import type { ReactNode } from "react";
import { ThemeProvider } from "../lib/theme";
import { LiveProvider } from "../lib/live";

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
          <TooltipProvider>
            <Toasty>{children}</Toasty>
          </TooltipProvider>
        </LiveProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
