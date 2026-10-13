/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Console mount path. Default `/playground`; `""` puts the console at root. */
  readonly VITE_APP_BASE?: string;
  /** `hosted` keeps the landing page; `selfhost` serves the console at root. */
  readonly VITE_APP_MODE?: "hosted" | "selfhost";
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
