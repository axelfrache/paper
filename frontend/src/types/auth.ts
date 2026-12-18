export type AuthConfig = {
  provider: "dev" | "oidc" | "local";
  registrationEnabled: boolean;
  /** True while a local instance has no account yet. */
  setupRequired?: boolean;
  /** External sign-in options an administrator configured. */
  providers?: LoginProvider[];
  aiEnabled: boolean;
  /** A trusted proxy signed this browser in: signing out of Paper would not last. */
  proxySignIn?: boolean;
};

export type AuthUser = {
  id: string;
  email: string;
  name: string;
  roles: string[];
  isAdmin: boolean;
  /** False for an account that only signs in through a provider. */
  hasPassword?: boolean;
  /** An administrator chose the password: only choosing a new one is allowed. */
  mustChangePassword?: boolean;
  avatarUrl: string | null;
};

export type LoginProvider = { id: string; name: string };

export type ManagedUser = {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
  /** The identity provider grants the role, so it cannot be removed here. */
  adminFromProvider?: boolean;
  /** False for an account that only signs in through a provider. */
  hasPassword?: boolean;
  /** Still has the password an administrator chose. */
  mustChangePassword?: boolean;
  /** Names of the providers this account is linked to. */
  providers?: string[];
  disabled: boolean;
  createdAt: string;
};

export type AdminSettings = {
  registrationEnabled: boolean;
  /** Fixed by the environment: the screen cannot change it. */
  registrationLocked: boolean;
};

export type AuthProviderView = {
  id: string;
  name: string;
  issuerUrl: string;
  clientId: string;
  hasSecret: boolean;
  scopes: string[];
  roleClaim: string;
  adminRole: string;
  autoCreate: boolean;
  allowedDomains: string[];
  enabled: boolean;
};

export type AuthProviderInput = Omit<AuthProviderView, "id" | "hasSecret"> & {
  /** Left empty on an edit, the stored secret is kept. */
  clientSecret: string;
};

export type AuditEvent = {
  id: number;
  at: string;
  actorId: string;
  actorEmail: string;
  /** A stable code such as "user.disable" or "provider.delete". */
  action: string;
  targetId: string;
  /** What the action was about, as it was named when it happened. */
  target: string;
  detail: string;
};

export type InvitationView = {
  id: string;
  email: string;
  admin: boolean;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
};

export type InvitationLink = { invitation: InvitationView; token: string };

export type InvitationInfo = { email: string; expiresAt: string };
