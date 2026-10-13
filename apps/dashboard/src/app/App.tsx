import { Providers } from "./providers";
import { AppRouter } from "./router";

/** Top-level app: providers + router. */
export function App() {
  return (
    <Providers>
      <AppRouter />
    </Providers>
  );
}
