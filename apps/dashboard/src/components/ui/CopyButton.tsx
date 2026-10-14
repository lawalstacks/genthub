import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@cloudflare/kumo";
import { CheckIcon, CopyIcon } from "@phosphor-icons/react";

interface CopyButtonProps {
  /** Text placed on the clipboard. */
  value: string;
  /** Idle label (defaults to "Copy"). */
  label?: string;
  size?: "sm" | "base";
  variant?: "primary" | "secondary";
}

/** Copy-to-clipboard button with a transient confirmation state. */
export function CopyButton({ value, label = "Copy", size = "sm", variant = "secondary" }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked (insecure context / permissions); no-op */
    }
  }, [value]);

  return (
    <Button
      size={size}
      variant={variant}
      icon={copied ? CheckIcon : CopyIcon}
      onClick={() => void copy()}
    >
      {copied ? "Copied" : label}
    </Button>
  );
}
