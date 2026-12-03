#!/usr/bin/env bash
# Genthub — one-command setup and deploy.
#
#   git clone <repo> && cd genthub && ./setup.sh
#
# Creates the D1 database + queue (or reuses yours), applies migrations,
# deploys the API+console, runner, and MCP workers, generates any missing
# secrets, and prints your console URL, admin token, and MCP config.
#
# NOTE: The Thinker (platform supervisor) lives in a separate private repo
# (apps/.thinker is never pushed). Deploy it independently and set its
# secrets: LEDGER_TOKEN, GENTHUB_MCP_URL, GENTHUB_MCP_TOKEN,
# COORDINATOR_MCP_TOKEN. See THINKER.md.
#
# Requires: a PAID Cloudflare account (Containers), Node 20+, pnpm,
# and a logged-in wrangler (`pnpm exec wrangler login`).
set -euo pipefail
cd "$(dirname "$0")"

BOLD=$'\033[1m'; DIM=$'\033[2m'; ORANGE=$'\033[38;5;208m'; RESET=$'\033[0m'
step() { echo; echo "${ORANGE}▶ $1${RESET}"; }
ok()   { echo "${DIM}  ✓ $1${RESET}"; }
warn() { echo "${ORANGE}  ! $1${RESET}"; }
die()  { echo "${BOLD}✗ $1${RESET}" >&2; exit 1; }
rand() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }

# ── 0. Prerequisites ────────────────────────────────────────────────────────
step "Checking prerequisites"
command -v node >/dev/null || die "Node 20+ is required"
node -e 'process.exit(parseInt(process.versions.node) >= 20 ? 0 : 1)' \
  || die "Node 20+ is required (found $(node -v))"
command -v pnpm >/dev/null || die "pnpm is required — https://pnpm.io/installation"
pnpm exec wrangler whoami >/dev/null 2>&1 \
  || die "wrangler is not logged in — run: pnpm exec wrangler login"
ok "node $(node -v), pnpm, wrangler authenticated"

# ── 1. Install dependencies ─────────────────────────────────────────────────
step "Installing dependencies"
pnpm install --silent
ok "dependencies installed"

# ── 2. D1 database ─────────────────────────────────────────────────────────
step "Provisioning D1 (genthub-db)"
DB_OUT=$(pnpm exec wrangler d1 create genthub-db 2>&1 || true)
DB_ID=$(echo "$DB_OUT" | grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | head -1)
if [ -z "$DB_ID" ]; then
  DB_ID=$(pnpm exec wrangler d1 list --json 2>/dev/null \
    | node -e 'const d=JSON.parse(require("fs").readFileSync(0,"utf8"));const m=d.find(x=>x.name==="genthub-db");if(m)console.log(m.uuid)')
fi
[ -n "$DB_ID" ] || die "could not create or find the genthub-db D1 database"

# Point wrangler.jsonc at this account's database id (idempotent, in place).
node -e "
const fs=require('fs');const p='apps/api/wrangler.jsonc';
let s=fs.readFileSync(p,'utf8');
s=s.replace(/(\"database_id\":\s*\")[^\"]+(\")/, '\$1$DB_ID\$2');
fs.writeFileSync(p,s);"
ok "D1 bound to $DB_ID (apps/api/wrangler.jsonc updated)"

# ── 3. Queue (managed runs) ────────────────────────────────────────────────
step "Provisioning queue (genthub-runs)"
pnpm exec wrangler queues create genthub-runs >/dev/null 2>&1 || true
ok "queue ready"

# ── 4. Migrations ──────────────────────────────────────────────────────────
step "Applying database migrations"
pnpm -C apps/api db:apply:remote >/dev/null
ok "schema up to date"

# ── 5. Deploy workers ──────────────────────────────────────────────────────
step "Deploying API + console (this also builds the dashboard)"
API_OUT=$(pnpm -C apps/api deploy 2>&1 | tee /dev/stderr)
API_URL=$(echo "$API_OUT" | grep -oE 'https://[a-z0-9.-]+\.workers\.dev' | head -1)
ok "api deployed${API_URL:+ at $API_URL}"

step "Deploying runner (managed-run sandboxes; builds the container image)"
pnpm -C apps/runner deploy
ok "runner deployed"

step "Deploying MCP server"
MCP_OUT=$(pnpm -C apps/mcp deploy 2>&1 | tee /dev/stderr)
MCP_URL=$(echo "$MCP_OUT" | grep -oE 'https://[a-z0-9.-]+\.workers\.dev' | head -1)
ok "mcp deployed${MCP_URL:+ at $MCP_URL}"

# ── 6. Secrets (only the missing ones; existing values are never touched) ──
step "Setting secrets (missing ones only)"
put_secret() { # $1=worker config dir, $2=name, $3=value
  local have
  have=$(pnpm exec wrangler secret list -c "$1/wrangler.jsonc" 2>/dev/null \
    | node -e "const l=JSON.parse(require('fs').readFileSync(0,'utf8')||'[]');console.log(l.some(s=>s.name==='$2')?'yes':'')" || echo "")
  if [ "$have" = "yes" ]; then ok "$2 already set — left untouched"; return; fi
  echo "$3" | pnpm exec wrangler secret put "$2" -c "$1/wrangler.jsonc" >/dev/null 2>&1
  ok "$2 set"
}

ADMIN_TOKEN="${GENTHUB_ADMIN_TOKEN:-$(rand)}"
SESSION_SECRET="${GENTHUB_SESSION_SECRET:-$(rand)}"
RUNNER_SECRET="${GENTHUB_RUNNER_SECRET:-$(rand)}"
LEDGER_TOKEN="${GENTHUB_LEDGER_TOKEN:-$(rand)}"
EMAIL_FROM="${GENTHUB_EMAIL_FROM:-}"

put_secret apps/api ADMIN_TOKEN "$ADMIN_TOKEN"
put_secret apps/api LEDGER_TOKEN "$LEDGER_TOKEN"
put_secret apps/api SESSION_SECRET "$SESSION_SECRET"
put_secret apps/runner RUNNER_SECRET "$RUNNER_SECRET"

if [ -n "$EMAIL_FROM" ]; then
  put_secret apps/api EMAIL_FROM "$EMAIL_FROM"
else
  warn "EMAIL_FROM not set — magic-link sign-in will fall back to dev-mode display"
fi

# ── 7. Thinker (separate private repo) ─────────────────────────────────────
step "Thinker (platform supervisor) — deploy separately"
warn "apps/.thinker is NOT in this repo — it never was pushed. Deploy it from"
warn "its own checkout and set these secrets on the Thinker worker:"
warn "  wrangler secret put LEDGER_TOKEN      (same as API: $LEDGER_TOKEN)"
warn "  wrangler secret put GENTHUB_MCP_URL   (your MCP worker URL)"
warn "  wrangler secret put GENTHUB_MCP_TOKEN (same as LEDGER_TOKEN above)"
warn "  wrangler secret put COORDINATOR_MCP_TOKEN (coordinator identity)"

# ── 8. Summary ─────────────────────────────────────────────────────────────
CONSOLE_URL="${API_URL:-https://genthub.<your-subdomain>.workers.dev}"
cat <<EOF

${BOLD}${ORANGE}✔ Genthub is live.${RESET}

  Console:     $CONSOLE_URL
  Admin token: ${BOLD}$ADMIN_TOKEN${RESET}
               ${DIM}(shown once — store it now; operator credential)${RESET}
  LEDGER token: ${BOLD}$LEDGER_TOKEN${RESET}
               ${DIM}(supervisor actor — also set on the Thinker worker)${RESET}

  MCP config for any assistant:
${DIM}{
  "mcpServers": {
    "genthub": {
      "url": "${MCP_URL:-https://genthub-mcp.<your-subdomain>.workers.dev}/mcp",
      "headers": { "Authorization": "Bearer <your agent token>" }
    }
  }
}${RESET}

  ${BOLD}Next:${DIM}
  1. Open the console, sign in with your email (magic link), create a repo
  2. Register an agent (Connect page) and hand its token to your assistant
  3. Deploy the Thinker from its separate repo (see step 7 above)
  4. Read the playbook in docs — or paste THINKER.md into an agent session
     to have it plan and dispatch work for you${RESET}
EOF