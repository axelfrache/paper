import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import type { AuthProviderView, AuthUser, ManagedUser } from "../types/auth";

const account: AuthUser = {
  id: "a",
  email: "admin@example.com",
  name: "Test Admin",
  roles: ["paper-admin"],
  isAdmin: true,
  avatarUrl: null,
};

const users: ManagedUser[] = [
  {
    id: "a",
    email: "admin@example.com",
    name: "Test Admin",
    isAdmin: true,
    hasPassword: true,
    providers: [],
    disabled: false,
    createdAt: "2026-01-01T00:00:00Z",
  },
  {
    id: "b",
    email: "ada@example.com",
    name: "Ada Lovelace",
    isAdmin: true,
    adminFromProvider: true,
    hasPassword: false,
    providers: ["Keycloak"],
    disabled: false,
    createdAt: "2026-01-02T00:00:00Z",
  },
  {
    id: "c",
    email: "bob@example.com",
    name: "Bob Martin",
    isAdmin: false,
    hasPassword: true,
    providers: [],
    disabled: false,
    createdAt: "2026-01-03T00:00:00Z",
  },
  {
    id: "d",
    email: "carol@example.com",
    name: "Carol Diaz",
    isAdmin: false,
    hasPassword: true,
    providers: [],
    disabled: true,
    createdAt: "2026-01-04T00:00:00Z",
  },
];

const keycloak: AuthProviderView = {
  id: "keycloak",
  name: "Keycloak",
  issuerUrl: "https://id.example/realms/paper",
  clientId: "paper",
  hasSecret: true,
  scopes: [],
  roleClaim: "realm_access.roles",
  adminRole: "paper-admin",
  autoCreate: true,
  allowedDomains: ["example.com"],
  enabled: true,
};

const api = vi.hoisted(() => ({
  listManagedUsers: vi.fn(),
  getAdminSettings: vi.fn(),
  listAuthProviders: vi.fn(),
  createManagedUser: vi.fn(),
  updateManagedUser: vi.fn(),
  resetManagedUserPassword: vi.fn(),
  deleteManagedUser: vi.fn(),
  setRegistrationEnabled: vi.fn(),
  createAuthProvider: vi.fn(),
  updateAuthProvider: vi.fn(),
  deleteAuthProvider: vi.fn(),
  checkAuthProvider: vi.fn(),
  listAuditEvents: vi.fn(),
  createInvitation: vi.fn(),
  listInvitations: vi.fn(),
  revokeInvitation: vi.fn(),
}));
vi.mock("../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api")>()),
  ...api,
}));

const { AdminConsole } = await import("./AdminConsole");
const { APIError } = await import("../lib/api");

let root: Root | null = null;

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  api.listManagedUsers.mockResolvedValue(users);
  api.getAdminSettings.mockResolvedValue({
    registrationEnabled: true,
    registrationLocked: false,
  });
  api.listAuthProviders.mockResolvedValue({
    providers: [keycloak],
    redirectUrl: "https://paper.example/api/auth/callback",
  });
  api.createManagedUser.mockResolvedValue(users[2]);
  for (const name of [
    "updateManagedUser",
    "resetManagedUserPassword",
    "deleteManagedUser",
    "createAuthProvider",
    "updateAuthProvider",
    "deleteAuthProvider",
  ] as const) {
    api[name].mockResolvedValue(undefined);
  }
  api.setRegistrationEnabled.mockResolvedValue({
    registrationEnabled: false,
    registrationLocked: false,
  });
  api.listAuditEvents.mockResolvedValue([]);
  api.listInvitations.mockResolvedValue([]);
  api.revokeInvitation.mockResolvedValue(undefined);
  api.checkAuthProvider.mockResolvedValue({
    authorizationEndpoint: "https://id.example/auth",
    tokenEndpoint: "https://id.example/token",
  });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
  vi.clearAllMocks();
});

async function mount(initial?: "users" | "providers") {
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <AdminConsole account={account} initial={initial} onClose={() => {}} />,
    );
  });
  return host;
}

function button(scope: Element, text: string) {
  const found = [...scope.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(text),
  );
  if (!found) throw new Error(`no button "${text}"`);
  return found;
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit(form: Element | null) {
  await act(async () => {
    form?.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
  });
}

async function openMenu(host: HTMLElement, name: string) {
  await click(host.querySelector(`[aria-label="Actions for ${name}"]`)!);
  return host.querySelector("[role=menu]")!;
}

describe("Administration, users", () => {
  it("lists accounts with their role, sign-in method and status", async () => {
    const host = await mount();
    const text = host.textContent ?? "";
    for (const expected of [
      "Test Admin",
      "You",
      "Admin via Keycloak",
      "Member",
      "Password",
      "Keycloak",
      "Disabled",
      "4 accounts · 2 administrators",
    ]) {
      expect(text).toContain(expected);
    }
    expect(host.querySelector(".ac-nav-count")?.textContent).toBe("4");
  });

  it("filters by name or email", async () => {
    const host = await mount();
    type(host.querySelector("[aria-label='Search users']")!, "bob@");
    expect(host.querySelectorAll(".ac-row")).toHaveLength(1);
    type(host.querySelector("[aria-label='Search users']")!, "nobody");
    expect(host.textContent).toContain("No one matches");
  });

  it("gives your own row no disable or delete action", async () => {
    const host = await mount();
    const menu = await openMenu(host, "Test Admin");
    expect(menu.textContent).toContain("Reset password");
    expect(menu.textContent).not.toContain("Disable");
    expect(menu.textContent).not.toContain("Delete");
  });

  it("promotes a member from the row menu and reloads", async () => {
    const host = await mount();
    const menu = await openMenu(host, "Bob Martin");
    await click(button(menu, "Make administrator"));
    expect(api.updateManagedUser).toHaveBeenCalledWith("c", { admin: true });
    expect(api.listManagedUsers).toHaveBeenCalledTimes(2);
    expect(host.querySelector("[role=menu]")).toBeNull();
  });

  it("does not let an administrator granted by the provider be demoted", async () => {
    const host = await mount();
    const menu = await openMenu(host, "Ada Lovelace");
    expect(
      (button(menu, "Remove administrator") as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("shows the server's refusal in a banner", async () => {
    api.updateManagedUser.mockRejectedValue(
      new APIError("Paper needs at least one active administrator.", 400),
    );
    const host = await mount();
    const menu = await openMenu(host, "Test Admin");
    await click(button(menu, "Remove administrator"));
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "at least one active administrator",
    );
  });

  it("enables a disabled account", async () => {
    const host = await mount();
    const menu = await openMenu(host, "Carol Diaz");
    await click(button(menu, "Enable account"));
    expect(api.updateManagedUser).toHaveBeenCalledWith("d", {
      disabled: false,
    });
  });

  it("resets a password with the typed value", async () => {
    const host = await mount();
    const menu = await openMenu(host, "Bob Martin");
    await click(button(menu, "Reset password"));
    const row = host.querySelectorAll(".ac-row")[2];
    type(
      row.querySelector<HTMLInputElement>("input[type=password]")!,
      "a-new-password",
    );
    await submit(row.querySelector("form"));
    expect(api.resetManagedUserPassword).toHaveBeenCalledWith(
      "c",
      "a-new-password",
      true,
    );
  });

  it("asks before deleting an account", async () => {
    const host = await mount();
    const menu = await openMenu(host, "Bob Martin");
    await click(button(menu, "Delete account"));
    expect(api.deleteManagedUser).not.toHaveBeenCalled();
    await click(button(host, "Delete permanently"));
    expect(api.deleteManagedUser).toHaveBeenCalledWith("c");
  });

  it("adds a user with a generated password and says to share it", async () => {
    const host = await mount();
    await click(button(host, "Add user"));
    const form = host.querySelector(".new-user")!;
    const [email, name, password] = [
      ...form.querySelectorAll<HTMLInputElement>("input"),
    ];
    type(email, "  carol@example.com ");
    type(name, "Carol");
    await click(button(form, "Generate"));
    expect(password.value).toHaveLength(16);
    await click(
      form.querySelectorAll<HTMLInputElement>("input[type=radio]")[1],
    );
    await submit(form);
    expect(api.createManagedUser).toHaveBeenCalledWith({
      email: "carol@example.com",
      name: "Carol",
      password: password.value,
      admin: true,
      mustChangePassword: true,
    });
    expect(host.querySelector(".ac-notice")?.textContent).toContain(
      "carol@example.com can now sign in",
    );
    expect(host.querySelector(".new-user")).toBeNull();
  });

  it("keeps the drawer open and shows why an account was refused", async () => {
    api.createManagedUser.mockRejectedValue(
      new APIError("An account with this email already exists.", 400),
    );
    const host = await mount();
    await click(button(host, "Add user"));
    const form = host.querySelector(".new-user")!;
    const [email, , password] = [
      ...form.querySelectorAll<HTMLInputElement>("input"),
    ];
    type(email, "bob@example.com");
    type(password, "provisional-1");
    await submit(form);
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "already exists",
    );
    expect(host.querySelector(".new-user")).not.toBeNull();
  });
});

describe("Administration, sign-in", () => {
  it("switches to the sign-in section from the navigation", async () => {
    const host = await mount();
    await click(button(host, "Sign-in"));
    expect(host.textContent).toContain("How people get into this Paper.");
    expect(host.textContent).toContain(
      "https://paper.example/api/auth/callback",
    );
    expect(host.querySelector(".ac-nav-item.on")?.textContent).toContain(
      "Sign-in",
    );
  });

  it("closes sign-up with the registration switch", async () => {
    const host = await mount("providers");
    const toggle = host.querySelector<HTMLButtonElement>(
      "[aria-label='Let people create their own account']",
    )!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await click(toggle);
    expect(api.setRegistrationEnabled).toHaveBeenCalledWith(false);
  });

  it("locks the registration switch when the environment fixes it", async () => {
    api.getAdminSettings.mockResolvedValue({
      registrationEnabled: false,
      registrationLocked: true,
    });
    const host = await mount("providers");
    expect(
      host.querySelector<HTMLButtonElement>(
        "[aria-label='Let people create their own account']",
      )!.disabled,
    ).toBe(true);
    expect(host.textContent).toContain("AUTH_REGISTRATION_ENABLED");
  });

  it("describes each provider and flips its visibility without touching the secret", async () => {
    const host = await mount("providers");
    for (const expected of [
      "Keycloak",
      "Creates accounts",
      "Admin role: paper-admin",
      "example.com",
      "On the sign-in screen",
    ]) {
      expect(host.textContent).toContain(expected);
    }
    await click(
      host.querySelector("[aria-label='Show Keycloak on the sign-in screen']")!,
    );
    expect(api.updateAuthProvider).toHaveBeenCalledWith(
      "keycloak",
      expect.objectContaining({ enabled: false, clientSecret: "" }),
    );
  });

  it("adds a provider with its domains and role mapping", async () => {
    const host = await mount("providers");
    await click(button(host, "Add provider"));
    const field = (label: string) =>
      [...host.querySelectorAll<HTMLLabelElement>(".ac-field")]
        .find((item) => item.textContent?.startsWith(label))!
        .querySelector("input")!;
    type(field("Name"), "Company SSO");
    type(field("Issuer URL"), "https://sso.example/realms/x");
    type(field("Client ID"), "paper");
    type(field("Client secret"), "s3cret");
    type(field("Role claim"), "groups");
    type(field("Admin role"), "paper-admin");
    type(host.querySelector("#ac-domain")!, "a.example, b.example");
    await submit(host.querySelector("form.ac-form"));
    expect(api.createAuthProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Company SSO",
        issuerUrl: "https://sso.example/realms/x",
        clientSecret: "s3cret",
        roleClaim: "groups",
        adminRole: "paper-admin",
        allowedDomains: ["a.example", "b.example"],
        autoCreate: true,
        enabled: true,
      }),
    );
  });

  it("keeps the stored secret when editing without typing one", async () => {
    const host = await mount("providers");
    await click(button(host, "Edit"));
    const secret = host.querySelector<HTMLInputElement>(
      "input[type=password]",
    )!;
    expect(secret.placeholder).toBe("Unchanged");
    await submit(host.querySelector("form.ac-form"));
    expect(api.updateAuthProvider).toHaveBeenCalledWith(
      "keycloak",
      expect.objectContaining({
        clientSecret: "",
        allowedDomains: ["example.com"],
      }),
    );
  });

  it("tests the issuer and shows a failure", async () => {
    const host = await mount("providers");
    await click(button(host, "Edit"));
    await click(button(host, "Test connection"));
    expect(host.textContent).toContain("https://id.example/auth");
    api.checkAuthProvider.mockRejectedValue(
      new APIError("Could not read the provider's OpenID configuration.", 400),
    );
    await click(button(host, "Test connection"));
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "OpenID configuration",
    );
  });

  it("asks before deleting a provider", async () => {
    const host = await mount("providers");
    await click(button(host, "Edit"));
    await click(button(host, "Delete provider"));
    expect(api.deleteAuthProvider).not.toHaveBeenCalled();
    await click(button(host, "Delete provider"));
    expect(api.deleteAuthProvider).toHaveBeenCalledWith("keycloak");
  });
});

describe("Administration, activity", () => {
  it("lists the latest actions as sentences, newest first", async () => {
    api.listAuditEvents.mockResolvedValue([
      {
        id: 3,
        at: "2026-12-13T10:00:00Z",
        actorId: "a",
        actorEmail: "admin@example.com",
        action: "user.disable",
        targetId: "c",
        target: "bob@example.com",
        detail: "",
      },
      {
        id: 2,
        at: "2026-12-13T09:00:00Z",
        actorId: "a",
        actorEmail: "admin@example.com",
        action: "settings.registration",
        targetId: "auth.registration",
        target: "Sign-up",
        detail: "closed",
      },
      {
        id: 1,
        at: "2026-12-13T08:00:00Z",
        actorId: "",
        actorEmail: "command line",
        action: "recover",
        targetId: "a",
        target: "admin@example.com",
        detail: "",
      },
    ]);
    const host = await mount();
    await click(button(host, "Activity"));
    const rows = [...host.querySelectorAll(".ac-log-row .ac-log-text")].map(
      (row) => row.textContent,
    );
    expect(rows).toEqual([
      "admin@example.com disabled bob@example.com",
      "admin@example.com closed sign-up",
      "admin@example.com was recovered from the command line",
    ]);
    expect(api.listAuditEvents).toHaveBeenCalled();
  });

  it("says so when nothing was done yet and shows a load failure", async () => {
    api.listAuditEvents.mockResolvedValue([]);
    const host = await mount();
    await click(button(host, "Activity"));
    expect(host.textContent).toContain("Nothing yet");
    api.listAuditEvents.mockRejectedValue(new APIError("Not allowed.", 403));
    await click(button(host, "Refresh"));
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "Not allowed.",
    );
  });
});

describe("Administration, invitations", () => {
  it("creates a link, shows it once and lists the pending invitation", async () => {
    api.createInvitation.mockResolvedValue({
      token: "secret-token",
      invitation: {
        id: "i1",
        email: "dave@example.com",
        admin: false,
        createdBy: "admin@example.com",
        createdAt: "2026-12-13T10:00:00Z",
        expiresAt: "2026-12-20T10:00:00Z",
      },
    });
    const host = await mount();
    await click(button(host, "Invite"));
    const drawer = host.querySelector(".invite")!;
    type(
      drawer.querySelector<HTMLInputElement>("input[type=email]")!,
      " dave@example.com ",
    );
    await act(async () => {
      drawer
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });
    expect(api.createInvitation).toHaveBeenCalledWith({
      email: "dave@example.com",
      admin: false,
    });
    const link = drawer.querySelector<HTMLInputElement>(
      "[aria-label='Invitation link']",
    )!;
    expect(link.value).toContain("/invite/secret-token");
    expect(drawer.textContent).toContain("not shown again");
  });

  it("lists pending invitations and revokes one", async () => {
    api.listInvitations.mockResolvedValue([
      {
        id: "i1",
        email: "",
        admin: true,
        createdBy: "admin@example.com",
        createdAt: "2026-12-13T10:00:00Z",
        expiresAt: "2026-12-20T10:00:00Z",
      },
    ]);
    const host = await mount();
    await click(button(host, "Invite"));
    expect(host.querySelector(".ac-pending")?.textContent).toContain(
      "Anyone with the link",
    );
    expect(host.querySelector(".ac-pending")?.textContent).toContain(
      "Administrator",
    );
    await click(button(host.querySelector(".ac-pending")!, "Revoke"));
    expect(api.revokeInvitation).toHaveBeenCalledWith("i1");
  });

  it("shows the server's refusal", async () => {
    api.createInvitation.mockRejectedValue(
      new APIError("An account with this email already exists.", 400),
    );
    const host = await mount();
    await click(button(host, "Invite"));
    const drawer = host.querySelector(".invite")!;
    await act(async () => {
      drawer
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });
    expect(host.querySelector(".invite [role=alert]")?.textContent).toContain(
      "already exists",
    );
  });
});
