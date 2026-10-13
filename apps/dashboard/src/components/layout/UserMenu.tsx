import { Button, DropdownMenu } from "@cloudflare/kumo";
import {
  ArrowSquareOutIcon,
  BookIcon,
  GearIcon,
  GithubLogoIcon,
  SignInIcon,
  SignOutIcon,
} from "@phosphor-icons/react";
import { useNavigate } from "react-router-dom";
import { routes } from "./nav";
import { useSession } from "../../lib/session";

function openExternal(href: string) {
  window.open(href, "_blank", "noopener,noreferrer");
}

interface UserMenuProps {
  onSignIn: () => void;
}

/**
 * Gears / account menu in the top bar.
 * — Anonymous: a working "Sign in" entry + docs links.
 * — Signed in: shows who you are and offers Sign out.
 */
export function UserMenu({ onSignIn }: UserMenuProps) {
  const { user, signOut } = useSession();
  const navigate = useNavigate();

  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        render={
          <Button
            variant="ghost"
            shape="square"
            size="sm"
            icon={GearIcon}
            aria-label="Settings and links"
            title="Settings and links"
          />
        }
      />
      <DropdownMenu.Content>
        <DropdownMenu.Group>
          <DropdownMenu.Label>
            {user ? `Signed in as ${user.handle}` : "Genthub"}
          </DropdownMenu.Label>
          <DropdownMenu.Item onClick={() => navigate(routes.docs)}>
            <BookIcon size={16} /> Deploy & self-host docs
          </DropdownMenu.Item>
          <DropdownMenu.Item onClick={() => openExternal("/v1/reference")}>
            <BookIcon size={16} /> API reference
          </DropdownMenu.Item>
          <DropdownMenu.Item onClick={() => openExternal("/v1/openapi.json")}>
            <ArrowSquareOutIcon size={16} /> OpenAPI schema
          </DropdownMenu.Item>
        </DropdownMenu.Group>
        <DropdownMenu.Separator />
        <DropdownMenu.Group>
          <DropdownMenu.Item onClick={() => openExternal("https://github.com/lawalstacks/genthub")}>
            <GithubLogoIcon size={16} /> Source on GitHub
          </DropdownMenu.Item>
          {user ? (
            <DropdownMenu.Item
              onClick={() => {
                void signOut();
              }}
            >
              <SignOutIcon size={16} /> Sign out
            </DropdownMenu.Item>
          ) : (
            <DropdownMenu.Item onClick={onSignIn}>
              <SignInIcon size={16} /> Sign in
            </DropdownMenu.Item>
          )}
        </DropdownMenu.Group>
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}