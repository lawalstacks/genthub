/**
 * Map a file path (and, as a fallback, its MIME type) to a syntax-highlighting
 * language that Kumo's bundled Shiki subset understands. Returns `null` when we
 * have no grammar for it — callers then render plain text.
 *
 * The supported set is intentionally the curated Kumo list (see
 * `@cloudflare/kumo/code` `SupportedLanguage`), which covers the common web
 * languages. Unknown extensions fall back to plain rendering.
 */
const BY_EXTENSION: Record<string, string> = {
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  json: "json",
  jsonc: "jsonc",
  json5: "json",
  html: "html",
  htm: "html",
  css: "css",
  scss: "css",
  less: "css",
  py: "python",
  pyw: "python",
  yml: "yaml",
  yaml: "yaml",
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  graphql: "graphql",
  gql: "graphql",
  sql: "sql",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  diff: "diff",
  patch: "diff",
  hcl: "hcl",
  tf: "hcl",
  tfvars: "hcl",
  toml: "toml",
};

const BY_MIME: Record<string, string> = {
  "application/json": "json",
  "application/ld+json": "json",
  "application/x-sh": "bash",
  "application/x-yaml": "yaml",
  "text/x-python": "python",
  "text/x-sh": "bash",
  "text/x-yaml": "yaml",
  "text/markdown": "markdown",
  "text/html": "html",
  "text/css": "css",
  "text/x-sql": "sql",
  "text/x-diff": "diff",
  "text/x-toml": "toml",
};

/** Best-effort language id for a repo file, or `null` to render as plain text. */
export function languageForPath(path: string, mime?: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
  if (ext && BY_EXTENSION[ext]) return BY_EXTENSION[ext];

  if (mime) {
    const base = mime.split(";")[0].trim().toLowerCase();
    if (BY_MIME[base]) return BY_MIME[base];
  }
  return null;
}
