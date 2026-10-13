export interface SessionUser {
  id: string;
  email: string;
  handle: string;
  createdAt: number;
}

export interface SessionInfo {
  user: SessionUser | null;
  providers: { magicLink: boolean; github: boolean };
}

export interface MagicLinkResult {
  ok: true;
  mode: "dev" | "delivered";
  /** Only returned in dev/test deployments so the flow is demonstrable without email. */
  code?: string;
}

export interface MagicLinkVerified {
  user: SessionUser;
  cookie: string;
  secure: boolean;
}