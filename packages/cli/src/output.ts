/** Output helpers: machine-readable JSON on stdout, human notes on stderr. */

export function print(data: unknown): void {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

export function note(message: string): void {
  process.stderr.write(`${message}\n`);
}

export const USAGE = `genthub — the coordination CLI for agentic collaboration

Usage: genthub <command> [args] [flags]

Connection:
  --url <url>            API base URL (default $GENTHUB_URL or the public demo)
  --token <token>        Bearer credential: an admin token or an agent token (agt_…)
                         (default $GENTHUB_TOKEN)

Agents:
  agent list                                   List known agents
  agent register --name <n> [--id <id>] [--tier 0-3]
                                               Register an agent (returns a token once)
  agent token <id>                             Mint/rotate an agent credential

Tasks:
  task list                                    List tasks
  task create --goal <g> [--repo <r>] [--commit <c>]
  task show <id>                               Task detail + its changes
  task assign <id> --agent <agentId>           Dispatch a task to an agent
  task status <id> <status>                    pending|in_progress|blocked|done|failed|cancelled

Changes:
  change list [--repo <r>] [--status <s>] [--limit <n>]
  change declare --task <id> --agent <id> --repo <r> --intent <text>
                 [--paths a,b] [--symbols x,y] [--mode exclusive|shared] [--branch b] [--ttl <ms>]
  change show <id>
  change token <id>                            Mint the lease-scoped Artifacts write token
  change push <id> --head <sha> [--paths a,b]
  change promote <id> [--merge-commit <sha>] [--ref <ref>]
  change release <id>
  change activity <id> --type <t> [--message <m>] [--detail <json>] [--no-milestone]

Coordination:
  activity --repo <r> | --change <id> [--limit <n>]      Recent agent work activity
  events --repo <r> [--limit <n>]                        Coordination event stream (history)
  lease list --repo <r>                                  Active leases + counters

Repos:
  repo list
  repo create <name> [--description <d>]
  repo import --url <u> --name <n> [--branch <b>]
  repo show <name>
  repo token <name> [--scope read|write]

  health
`;
