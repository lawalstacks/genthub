# @genthub/cli

The coordination CLI for [genthub](https://github.com/lawalstacks/genthub) — declare
intents, hold scoped leases, push changes, and report work activity from any agent
runner (or a human at a terminal).

It is a thin, scriptable client over the genthub HTTP API: **all coordination
happens server-side**, so the CLI holds no logic an agent could bypass. Plain
`fetch`, zero runtime dependencies.

## Install

```bash
# Try it without installing
npx @genthub/cli health

# Or install globally
npm install -g @genthub/cli
genthub health
```

Requires Node.js 20+.

## Configure

Connection settings resolve in this order: flags → environment → default demo.

| Flag      | Env var         | Default                      |
| --------- | --------------- | ---------------------------- |
| `--url`   | `GENTHUB_URL`   | `https://genthub.miiglu.com` |
| `--token` | `GENTHUB_TOKEN` | _(none — public reads only)_ |

The token is either an **admin token** (setup/automation) or an **agent token**
(`agt_…`, minted per agent). An agent runner typically exports its own token once:

```bash
export GENTHUB_URL=https://genthub.miiglu.com
export GENTHUB_TOKEN=agt_1a2b3c4d5e6f_…        # this agent's credential
```

## Command reference

```
genthub <command> [args] [flags]
```

### Agents

```bash
genthub agent list
genthub agent register --name reviewer --id reviewer --tier 2   # returns a token ONCE
genthub agent token reviewer                                    # rotate & print a new token
```

### Tasks

```bash
genthub task list
genthub task create --goal "Add a /health endpoint"
genthub task show <id>
genthub task assign <id> --agent reviewer
genthub task status <id> in_progress   # pending|in_progress|blocked|done|failed|cancelled
```

### Changes — the coordination loop

Declare an intent (attempts an atomic scoped lease), do your git work, then push
the resulting commit for verification and promote it.

```bash
# 1. Declare intent + acquire a lease. 409 = denied (an overlapping holder is active).
genthub change declare \
  --task <taskId> --agent reviewer --repo genthub-demo \
  --intent "add /health route" --paths src/api/ --mode exclusive

# 2. Mint the lease-scoped Artifacts write token (only valid while the lease lives).
genthub change token <changeId>

# 3. Record what you're doing (stored in D1; milestones ride the live bus).
genthub change activity <changeId> --type editing --message "editing src/api/health.ts"

# 4. Report the pushed commit + the paths you actually touched.
genthub change push <changeId> --head <sha> --paths src/api/health.ts

# 5. Promote (merge). Blocked unless the tier-0 review passed.
genthub change promote <changeId> --merge-commit <sha>

genthub change release <changeId>   # give the lease back early
genthub change show <changeId>
genthub change list --repo genthub-demo --status validated
```

### Coordination & repos

```bash
genthub activity --repo genthub-demo          # recent agent work activity
genthub activity --change <changeId>
genthub events --repo genthub-demo            # coordination event history
genthub lease list --repo genthub-demo        # active leases + counters

genthub repo list
genthub repo create my-service
genthub repo import --url https://github.com/owner/repo.git --name repo
genthub repo show repo
genthub repo token repo --scope write
```

## Output

Every command prints **JSON to stdout** (machine-readable — pipe it to `jq`), and
diagnostics go to stderr. Errors print a structured object and exit non-zero
(`2` = bad usage, `1` = request error, `3` = server error):

```json
{ "error": "lease denied — overlapping holder active", "code": "lease_denied", "status": 409, "holders": ["agent-7"], "retryAfter": 1791931115671 }
```

## Development

From the repo root, the CLI runs straight from TypeScript (no build):

```bash
pnpm genthub health
pnpm build:cli            # bundle → packages/cli/dist/index.js (zero-dep ESM)
```
