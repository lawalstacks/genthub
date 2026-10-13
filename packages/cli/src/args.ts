/** Minimal, dependency-free argv parser. */
export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

/**
 * Parse argv into positionals + flags.
 *
 * - `--key=value`  → { key: "value" }
 * - `--key value`  → { key: "value" }  (value not starting with `--`)
 * - `--flag`       → { flag: true }
 * - `-h`           → { h: true }
 */
export function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
        continue;
      }
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else if (token.startsWith("-") && token.length > 1) {
      flags[token.slice(1)] = true;
    } else {
      positionals.push(token);
    }
  }

  return { positionals, flags };
}

export function str(flags: ParsedArgs["flags"], key: string): string | undefined {
  const v = flags[key];
  return typeof v === "string" ? v : undefined;
}

export function bool(flags: ParsedArgs["flags"], key: string): boolean {
  return flags[key] === true || flags[key] === "true";
}

/** Read a comma/space-separated list flag into a string[]. */
export function list(flags: ParsedArgs["flags"], key: string): string[] {
  const v = str(flags, key);
  if (!v) return [];
  return v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Like `str`, but errors out when the flag is missing. */
export function required(flags: ParsedArgs["flags"], key: string): string {
  const v = str(flags, key);
  if (!v) throw new UsageError(`missing required flag --${key}`);
  return v;
}

/** Raised for bad invocations; printed as a usage hint, not a stack trace. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}
