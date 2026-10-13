import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@cloudflare/kumo";
import {
  ClipboardTextIcon,
  GitPullRequestIcon,
  PlusIcon,
  StackIcon,
  UsersThreeIcon,
} from "@phosphor-icons/react";
import { routes } from "../../components/layout/nav";
import { CreateRepoDialog } from "../repos/CreateRepoDialog";
import { DeclareChangeDialog } from "../changes/DeclareChangeDialog";
import { RegisterAgentDialog } from "../fleet/RegisterAgentDialog";
import { CreateTaskDialog } from "../fleet/CreateTaskDialog";

/**
 * Overview quick actions — the console's "what next" row.
 *
 * Each button opens the same dialog the owning feature page uses, so creating a
 * repo, declaring a change, registering an agent, or filing a task is one click
 * from the dashboard. Signed-out visitors still get the dialog's sign-in notice
 * rather than a dead button.
 */
export function QuickActions() {
  const [repoOpen, setRepoOpen] = useState(false);
  const [changeOpen, setChangeOpen] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);

  return (
    <>
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <Button size="sm" icon={PlusIcon} onClick={() => setRepoOpen(true)}>
          New repository
        </Button>
        <Button
          size="sm"
          variant="secondary"
          icon={GitPullRequestIcon}
          onClick={() => setChangeOpen(true)}
        >
          Declare change
        </Button>
        <Button
          size="sm"
          variant="secondary"
          icon={UsersThreeIcon}
          onClick={() => setAgentOpen(true)}
        >
          Register agent
        </Button>
        <Button
          size="sm"
          variant="secondary"
          icon={ClipboardTextIcon}
          onClick={() => setTaskOpen(true)}
        >
          New task
        </Button>
        <Link
          to={routes.repos}
          className="ml-auto inline-flex items-center gap-1.5 text-sm text-kumo-subtle hover:text-kumo-strong"
        >
          <StackIcon size={15} />
          Browse repositories
        </Link>
      </div>

      <CreateRepoDialog open={repoOpen} onOpenChange={setRepoOpen} />
      <DeclareChangeDialog open={changeOpen} onOpenChange={setChangeOpen} />
      <RegisterAgentDialog open={agentOpen} onOpenChange={setAgentOpen} />
      <CreateTaskDialog open={taskOpen} onOpenChange={setTaskOpen} />
    </>
  );
}
