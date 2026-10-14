/**
 * Email dispatch — Cloudflare Email Sending API (`SEND_EMAIL` binding).
 *
 * A dedicated seam so magic links (and any future transactional email) have ONE
 * place that talks to the binding. It is honest about configuration state:
 * without the `send_email` binding + a verified `EMAIL_FROM` sender, it reports
 * `unconfigured` and the auth service decides what to do (dev-mode code inline,
 * or a 503 on production) instead of crashing.
 */
export interface EmailResult {
  status: "delivered" | "unconfigured" | "failed";
}

export function emailService(env: Env) {
  return {
    /** Email a one-time magic-link sign-in code. */
    async sendMagicLink(to: string, code: string): Promise<EmailResult> {
      const { SEND_EMAIL, EMAIL_FROM } = env;
      // Both the binding AND a verified sender address are required to send.
      if (!SEND_EMAIL || !EMAIL_FROM) return { status: "unconfigured" };

      try {
        await SEND_EMAIL.send({
          from: EMAIL_FROM,
          to: [to],
          subject: "Your Genthub sign-in code",
          text: [
            "Your Genthub sign-in code is:",
            "",
            code,
            "",
            "It expires in 15 minutes. If you didn't ask for this, you can ignore it.",
          ].join("\n"),
        });
        return { status: "delivered" };
      } catch {
        // Surface as `failed` so the caller can give a clean 503 instead of a 500.
        return { status: "failed" };
      }
    },
  };
}