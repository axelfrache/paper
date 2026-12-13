export type AuthConfig = {
  provider: "dev" | "oidc" | "local";
  registrationEnabled: boolean;
  /** True while a local instance has no account yet. */
  setupRequired?: boolean;
  aiEnabled: boolean;
};

export type AuthUser = {
  id: string;
  email: string;
  name: string;
  roles: string[];
  isAdmin: boolean;
  avatarUrl: string | null;
};

export type ManagedUser = {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
  disabled: boolean;
  createdAt: string;
};

export type AdminSettings = {
  registrationEnabled: boolean;
  /** Fixed by the environment: the screen cannot change it. */
  registrationLocked: boolean;
};
