import { Button, DropdownMenu } from "@cloudflare/kumo";
import {
  ArrowSquareOutIcon,
  BookIcon,
  GithubLogoIcon,
  GearIcon,
  SignInIcon,
} from "@phosphor-icons/react";

function openExternal(href: string) {
  window.open(href, "_blank", "noopener,noreferrer");
}

/** Settings / links menu in the top bar. */
export function UserMenu() {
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
          <DropdownMenu.Label>Genthub</DropdownMenu.Label>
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
          <DropdownMenu.Item disabled>
            <SignInIcon size={16} /> Sign in (soon)
          </DropdownMenu.Item>
        </DropdownMenu.Group>
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}
