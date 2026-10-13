import type { Scope, TaskStatus } from "@genthub/contracts";
import { ApiError, GenthubClient } from "./client";
import { resolveConfig } from "./config";
import {
  bool,
  list,
  parseArgs,
  required,
  str,
  UsageError,
  type ParsedArgs,
} from "./args";
import { print, USAGE } from "./output";

/**
 * genthub CLI — a thin, scriptable client over the genthub API.
 *
 * It is deliberately tiny: an agent runner shells out to `genthub change
 * declare …`, reads the JSON, does its git work, then `genthub change push …`.
 * All coordination (leases, verification, promotion) happens server-side, so
 * the CLI holds no logic an agent could bypass.
 */
async function main(argv: string[]): Promise<number> {
  const { positionals, flags } = parseArgs(argv);
  const [noun, verb, ...rest] = positionals;

  if (!noun || noun === "help" || bool(flags, "help") || bool(flags, "h")) {
    process.stderr.write(USAGE);
    return noun || bool(flags, "help") || bool(flags, "h") ? 0 : 1;
  }

  const client = new GenthubClient(resolveConfig(flags));

  switch (noun) {
    case "health": {
      print(await client.health());
      return 0;
    }

    case "agent":
      return agentCommand(client, verb, rest, flags);
    case "task":
      return taskCommand(client, verb, rest, flags);
    case "change":
      return changeCommand(client, verb, rest, flags);
    case "activity": {
      const repo = str(flags, "repo");
      const change = str(flags, "change") ?? rest[0];
      if (!repo && !change) throw new UsageError("activity needs --repo <r> or --change <id>");
      print(await client.listActivity({ repo, change, limit: num(flags, "limit") }));
      return 0;
    }
    case "events": {
      const repo = required(flags, "repo");
      print(await client.events(repo, num(flags, "limit") ?? 50));
      return 0;
    }
    case "lease": {
      if (verb !== "list") throw new UsageError("usage: genthub lease list --repo <r>");
      print(await client.leases(required(flags, "repo")));
      return 0;
    }
    case "repo":
      return repoCommand(client, verb, rest, flags);
    default:
      throw new UsageError(`unknown command: ${noun}`);
  }
}

// — Agents ------------------------------------------------------------------

async function agentCommand(
  client: GenthubClient,
  verb: string | undefined,
  rest: string[],
  flags: ParsedArgs["flags"],
): Promise<number> {
  switch (verb) {
    case "list":
      print(await client.listAgents(num(flags, "limit") ?? 100));
      return 0;
    case "register": {
      const tier = num(flags, "tier");
      print(
        await client.registerAgent({
          id: str(flags, "id"),
          name: required(flags, "name"),
          trustTier: tier,
        }),
      );
      return 0;
    }
    case "token": {
      const id = rest[0] ?? required(flags, "id");
      print(await client.mintAgentToken(id));
      return 0;
    }
    default:
      throw new UsageError("usage: genthub agent <list|register|token>");
  }
}

// — Tasks -------------------------------------------------------------------

async function taskCommand(
  client: GenthubClient,
  verb: string | undefined,
  rest: string[],
  flags: ParsedArgs["flags"],
): Promise<number> {
  switch (verb) {
    case "list":
      print(await client.listTasks());
      return 0;
    case "create":
      print(
        await client.createTask({
          goal: required(flags, "goal"),
          baselineRepo: str(flags, "repo"),
          baselineCommit: str(flags, "commit"),
        }),
      );
      return 0;
    case "show":
      print(await client.taskDetail(requiredId(rest, "task show <id>")));
      return 0;
    case "assign":
      print(
        await client.assignTask(requiredId(rest, "task assign <id>"), required(flags, "agent")),
      );
      return 0;
    case "status": {
      const id = requiredId(rest, "task status <id> <status>");
      const status = rest[1] ?? required(flags, "status");
      print(await client.setTaskStatus(id, status as TaskStatus));
      return 0;
    }
    default:
      throw new UsageError("usage: genthub task <list|create|show|assign|status>");
  }
}

// — Changes -----------------------------------------------------------------

async function changeCommand(
  client: GenthubClient,
  verb: string | undefined,
  rest: string[],
  flags: ParsedArgs["flags"],
): Promise<number> {
  switch (verb) {
    case "list":
      print(
        await client.listChanges({
          repo: str(flags, "repo"),
          status: str(flags, "status"),
          limit: num(flags, "limit"),
        }),
      );
      return 0;
    case "declare": {
      const scope = buildScope(flags);
      const ttl = num(flags, "ttl");
      print(
        await client.declareChange({
          taskId: required(flags, "task"),
          agentId: required(flags, "agent"),
          repoName: required(flags, "repo"),
          intent: required(flags, "intent"),
          scope,
          branch: str(flags, "branch"),
          ttlMs: ttl,
        }),
      );
      return 0;
    }
    case "show":
      print(await client.changeDetail(requiredId(rest, "change show <id>")));
      return 0;
    case "token":
      print(await client.mintChangeToken(requiredId(rest, "change token <id>")));
      return 0;
    case "push": {
      const id = requiredId(rest, "change push <id> --head <sha>");
      const paths = list(flags, "paths");
      print(
        await client.pushChange(id, {
          headCommit: required(flags, "head"),
          changedPaths: paths.length ? paths : undefined,
        }),
      );
      return 0;
    }
    case "promote":
      print(
        await client.promoteChange(requiredId(rest, "change promote <id>"), {
          mergeCommit: str(flags, "merge-commit"),
          ref: str(flags, "ref"),
        }),
      );
      return 0;
    case "release":
      print(await client.releaseChange(requiredId(rest, "change release <id>")));
      return 0;
    case "activity": {
      const id = requiredId(rest, "change activity <id> --type <t>");
      const detailRaw = str(flags, "detail");
      print(
        await client.recordActivity(id, {
          type: required(flags, "type"),
          message: str(flags, "message"),
          detail: detailRaw ? (JSON.parse(detailRaw) as unknown) : undefined,
          milestone: bool(flags, "no-milestone") ? false : undefined,
        }),
      );
      return 0;
    }
    default:
      throw new UsageError("usage: genthub change <list|declare|show|token|push|promote|release|activity>");
  }
}

// — Repos -------------------------------------------------------------------

async function repoCommand(
  client: GenthubClient,
  verb: string | undefined,
  rest: string[],
  flags: ParsedArgs["flags"],
): Promise<number> {
  switch (verb) {
    case "list":
      print(await client.listRepos());
      return 0;
    case "create":
      print(
        await client.createRepo({
          name: requiredId(rest, "repo create <name>"),
          description: str(flags, "description"),
        }),
      );
      return 0;
    case "import":
      print(
        await client.importRepo({
          url: required(flags, "url"),
          name: required(flags, "name"),
          branch: str(flags, "branch"),
          description: str(flags, "description"),
        }),
      );
      return 0;
    case "show":
      print(await client.repoInfo(requiredId(rest, "repo show <name>")));
      return 0;
    case "token":
      print(
        await client.mintRepoToken(
          requiredId(rest, "repo token <name>"),
          (str(flags, "scope") as "read" | "write" | undefined) ?? "write",
        ),
      );
      return 0;
    default:
      throw new UsageError("usage: genthub repo <list|create|import|show|token>");
  }
}

// — Helpers -----------------------------------------------------------------

function requiredId(rest: string[], usage: string): string {
  const id = rest[0];
  if (!id) throw new UsageError(`usage: genthub ${usage}`);
  return id;
}

function num(flags: ParsedArgs["flags"], key: string): number | undefined {
  const v = str(flags, key);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new UsageError(`--${key} must be a number`);
  return n;
}

/** Build a Scope from --paths/--symbols/--mode (defaults to exclusive). */
function buildScope(flags: ParsedArgs["flags"]): Scope {
  const paths = list(flags, "paths").concat(list(flags, "path"));
  const symbols = list(flags, "symbols").concat(list(flags, "symbol"));
  if (paths.length === 0 && symbols.length === 0) {
    throw new UsageError("a change needs --paths and/or --symbols to scope its intent");
  }
  const mode = (str(flags, "mode") ?? "exclusive") as Scope["mode"];
  if (mode !== "exclusive" && mode !== "shared") {
    throw new UsageError("--mode must be exclusive or shared");
  }
  return { mode, paths, symbols };
}

main(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    if (err instanceof UsageError) {
      process.stderr.write(`${err.message}\n\n${USAGE}`);
      process.exit(2);
    }
    if (err instanceof ApiError) {
      process.stdout.write(`${JSON.stringify({ error: err.message, code: err.code, status: err.status, ...(err.body ?? {}) }, null, 2)}\n`);
      process.exit(err.status >= 500 ? 3 : 1);
    }
    process.stderr.write(`${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
    process.exit(1);
  });
