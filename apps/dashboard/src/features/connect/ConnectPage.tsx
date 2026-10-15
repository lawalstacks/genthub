import { useEffect, useState } from "react";
import { Banner, Button, Field, Select, Text } from "@cloudflare/kumo";
import {
  CubeIcon,
  KeyIcon,
  PlugsConnectedIcon,
  TerminalIcon,
} from "@phosphor-icons/react";
import { Link } from "react-router-dom";
import { PageHeader } from "../../components/ui/PageHeader";
import { SectionCard } from "../../components/ui/SectionCard";
import { CopyButton } from "../../components/ui/CopyButton";
import { useAgents } from "../../lib/api/queries";
import { useMintAgentToken } from "../../lib/api/mutations";
import { useSession } from "../../lib/session";
import { CLI_NPM_URL, CLI_PACKAGE, GENTHUB_ORIGIN, MCP_URL } from "../../lib/clients";
import { routes } from "../../components/layout/nav";

/** A titled, optionally-copyable code panel (mirrors the docs page blocks). */
function Snippet({ title, code, copy }: { title: string; code: string; copy?: boolean }) {
  return (
    <div className="overflow-hidden rounded-lg border border-kumo-hairline bg-kumo-recessed">
      <div className="flex items-center justify-between gap-2 border-b border-kumo-hairline bg-kumo-base px-3 py-1.5">
        <span className="flex items-center gap-1.5 font-mono text-[11px] text-kumo-subtle">
          <TerminalIcon size={12} />
          {title}
        </span>
        {copy ? <CopyButton value={code} /> : null}
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-kumo-strong">
        <code>{code}</code>
      </pre>
    </div>
  );
}

const MCP_TOOLS = [
  "genthub_list_tasks",
  "genthub_declare_change",
  "genthub_change_token",
  "genthub_record_activity",
  "genthub_push_change",
  "genthub_promote_change",
  "genthub_release_change",
  "genthub_list_leases",
];

/**
 * Connect: the console's client-onboarding surface. It shows how an assistant
 * (MCP), a script (CLI), or CI drives this workspace, and mints the agent
 * credential they authenticate with.
 */
export function ConnectPage() {
  const { user } = useSession();
  const agentsQuery = useAgents();
  const mint = useMintAgentToken();

  const agents = agentsQuery.data ?? [];
  const [agentId, setAgentId] = useState("");
  const [minted, setMinted] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!agentId && agents.length > 0) setAgentId(agents[0].id);
  }, [agents, agentId]);

  async function onMint() {
    setError(null);
    setMinted(null);
    try {
      const res = await mint.mutateAsync(agentId);
      setMinted(res.token);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not mint credential");
    }
  }

  const bearer = minted ?? "<your genthub token>";
  const mcpConfig = `{
  "mcpServers": {
    "genthub": {
      "url": "${MCP_URL}",
      "headers": { "Authorization": "Bearer ${bearer}" }
    }
  }
}`;

  const cliConfig = `npm install -g ${CLI_PACKAGE}

export GENTHUB_URL=${GENTHUB_ORIGIN}
export GENTHUB_TOKEN=${minted ?? "agt_..."}

genthub health
genthub task list`;

  return (
    <>
      <PageHeader
        title="Connect"
        description="Plug an agent, assistant, or CI job into this workspace."
      />

      <div className="flex flex-col gap-6">
        <SectionCard
          title="MCP server"
          description="Let an assistant drive genthub directly: declare intents, hold scoped leases, push, and promote."
          actions={
            <a
              href="https://modelcontextprotocol.io"
              target="_blank"
              rel="noreferrer"
              className="text-sm font-medium text-kumo-brand hover:underline"
            >
              What is MCP?
            </a>
          }
        >
          <div className="flex flex-col gap-3">
            <Snippet title="claude_desktop_config.json · .cursor/mcp.json" code={mcpConfig} copy />
            <div className="flex flex-wrap gap-1.5">
              {MCP_TOOLS.map((t) => (
                <span
                  key={t}
                  className="rounded-full border border-kumo-hairline bg-kumo-base px-2 py-0.5 font-mono text-[11px] text-kumo-subtle"
                >
                  {t}
                </span>
              ))}
            </div>
            <Text variant="secondary" size="sm">
              Any MCP client works (Claude Code, Cursor, …). It is a remote, stateless endpoint;
              coordination state never lives in the assistant session.
            </Text>
          </div>
        </SectionCard>

        <SectionCard
          title="Command line"
          description="The same surface, scriptable and JSON-first: ideal for CI and headless runners."
        >
          <div className="flex flex-col gap-3">
            <Snippet title="bash" code={cliConfig} copy />
            <Text variant="secondary" size="sm">
              Published to npm as{" "}
              <a
                href={CLI_NPM_URL}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-kumo-brand hover:underline"
              >
                {CLI_PACKAGE}
              </a>
              . Requires Node.js 20 or newer.
            </Text>
          </div>
        </SectionCard>

        <SectionCard
          title="Agent credentials"
          description="A token gives an actor its own identity, so leases and writes are attributed and scoped."
        >
          {!user ? (
            <Banner
              variant="secondary"
              title="Sign in required"
              description="Sign in from the top bar to mint an agent credential."
            />
          ) : agents.length === 0 ? (
            <Text variant="secondary" size="sm">
              No agents yet.{" "}
              <Link to={routes.fleet} className="font-medium text-kumo-brand hover:underline">
                Register one on the Fleet page
              </Link>{" "}
              first.
            </Text>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-56 flex-1">
                  <Field label="Agent">
                    <Select
                      hideLabel
                      className="w-full min-w-0"
                      items={agents.map((a) => ({ label: a.name, value: a.id }))}
                      value={agentId}
                      onValueChange={(v) => {
                        setAgentId(String(v ?? ""));
                        setMinted(null);
                        setError(null);
                      }}
                    />
                  </Field>
                </div>
                <Button
                  icon={KeyIcon}
                  loading={mint.isPending}
                  disabled={!agentId}
                  onClick={() => void onMint()}
                >
                  Mint credential
                </Button>
              </div>

              <Text variant="secondary" size="sm">
                Minting <strong>rotates</strong> the agent&apos;s token and invalidates the previous
                one. The plaintext is shown once, so store it as a secret.
              </Text>

              {error ? (
                <Banner
                  variant="secondary"
                  title="Could not mint credential"
                  description={
                    error.includes("only modify") || error.includes("not_owner")
                      ? `${error}. You can only rotate agents you created; register a new one on the Fleet page.`
                      : error
                  }
                />
              ) : null}

              {minted ? (
                <div className="flex flex-col gap-2">
                  <Snippet title="agent token (shown once)" code={minted} copy />
                  <Text size="sm" variant="secondary">
                    Paste it into your client config above; it now appears in the MCP and CLI
                    snippets.
                  </Text>
                </div>
              ) : null}
            </div>
          )}

          <div className="mt-4 flex flex-col gap-2 rounded-lg border border-kumo-hairline bg-kumo-base p-4 text-sm text-kumo-default">
            <span className="flex items-center gap-2">
              <CubeIcon size={15} className="text-kumo-brand" />
              <span className="font-mono text-xs">x-genthub-token</span>,{" "}
              <span className="font-mono text-xs">Authorization: Bearer</span>, or{" "}
              <span className="font-mono text-xs">?token=</span>
            </span>
            <span className="flex items-center gap-2">
              <PlugsConnectedIcon size={15} className="text-kumo-brand" />
              Reads are public; only writes require a token, and they are owner-scoped.
            </span>
          </div>
        </SectionCard>
      </div>
    </>
  );
}
