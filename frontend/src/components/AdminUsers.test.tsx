import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import type { ManagedUser } from "../types/auth";

const users: ManagedUser[] = [
  {
    id: "a",
    email: "ada@example.com",
    name: "Ada",
    isAdmin: true,
    disabled: false,
    createdAt: "2026-01-01T00:00:00Z",
  },
  {
    id: "b",
    email: "bob@example.com",
    name: "Bob",
    isAdmin: false,
    disabled: false,
    createdAt: "2026-01-02T00:00:00Z",
  },
];

const api = vi.hoisted(() => ({
  listManagedUsers: vi.fn(),
  createManagedUser: vi.fn(),
  getAdminSettings: vi.fn(),
  updateManagedUser: vi.fn(),
  resetManagedUserPassword: vi.fn(),
  deleteManagedUser: vi.fn(),
  setRegistrationEnabled: vi.fn(),
}));
vi.mock("../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api")>()),
  ...api,
}));

const { AdminUsers } = await import("./AdminUsers");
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
  api.updateManagedUser.mockResolvedValue(undefined);
  api.createManagedUser.mockResolvedValue(users[1]);
  api.resetManagedUserPassword.mockResolvedValue(undefined);
  api.deleteManagedUser.mockResolvedValue(undefined);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
  vi.clearAllMocks();
});

async function mount() {
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(<AdminUsers currentUserId="a" onClose={() => {}} />);
  });
  return host;
}

function rowOf(host: HTMLElement, email: string) {
  const row = [...host.querySelectorAll("li")].find((li) =>
    li.textContent?.includes(email),
  );
  if (!row) throw new Error(`no row for ${email}`);
  return row;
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

describe("AdminUsers", () => {
  it("lists accounts and offers no self-disable or self-delete", async () => {
    const host = await mount();
    expect(host.textContent).toContain("ada@example.com");
    expect(host.textContent).toContain("bob@example.com");
    const self = rowOf(host, "ada@example.com");
    expect(self.textContent).toContain("You");
    expect(() => button(self, "Disable")).toThrow();
    expect(() => button(self, "Delete")).toThrow();
    expect(() =>
      button(rowOf(host, "bob@example.com"), "Delete"),
    ).not.toThrow();
  });

  it("promotes a member and reloads the list", async () => {
    const host = await mount();
    await click(button(rowOf(host, "bob@example.com"), "Make admin"));
    expect(api.updateManagedUser).toHaveBeenCalledWith("b", { admin: true });
    expect(api.listManagedUsers).toHaveBeenCalledTimes(2);
  });

  it("shows the server refusal instead of failing silently", async () => {
    api.updateManagedUser.mockRejectedValue(
      new APIError("Paper needs at least one active administrator.", 400),
    );
    const host = await mount();
    await click(button(rowOf(host, "ada@example.com"), "Remove admin"));
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "at least one active administrator",
    );
  });

  it("resets a password only with the typed value", async () => {
    const host = await mount();
    const row = rowOf(host, "bob@example.com");
    await click(button(row, "Reset password"));
    type(
      row.querySelector<HTMLInputElement>("input[type=password]")!,
      "a-new-password",
    );
    await click(button(row, "Set password"));
    expect(api.resetManagedUserPassword).toHaveBeenCalledWith(
      "b",
      "a-new-password",
    );
  });

  it("asks for confirmation before deleting", async () => {
    const host = await mount();
    const row = rowOf(host, "bob@example.com");
    await click(button(row, "Delete"));
    expect(api.deleteManagedUser).not.toHaveBeenCalled();
    await click(button(row, "Delete permanently"));
    expect(api.deleteManagedUser).toHaveBeenCalledWith("b");
  });

  it("locks the registration switch when the environment fixes it", async () => {
    api.getAdminSettings.mockResolvedValue({
      registrationEnabled: false,
      registrationLocked: true,
    });
    const host = await mount();
    const toggle = host.querySelector<HTMLInputElement>(
      ".admin-setting input",
    )!;
    expect(toggle.disabled).toBe(true);
    expect(host.textContent).toContain("AUTH_REGISTRATION_ENABLED");
  });

  it("changes the registration setting", async () => {
    api.setRegistrationEnabled.mockResolvedValue({
      registrationEnabled: false,
      registrationLocked: false,
    });
    const host = await mount();
    await click(host.querySelector(".admin-setting input")!);
    expect(api.setRegistrationEnabled).toHaveBeenCalledWith(false);
  });

  it("creates an account with a generated password and says to share it", async () => {
    const host = await mount();
    await click(button(host, "Add a user"));
    const form = host.querySelector(".admin-new-user")!;
    const [email, name, password, admin] = [
      ...form.querySelectorAll<HTMLInputElement>("input"),
    ];
    type(email, "  carol@example.com ");
    type(name, "Carol");
    await click(button(form, "Generate"));
    expect(password.value).toHaveLength(16);
    await click(admin);
    await act(async () => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(api.createManagedUser).toHaveBeenCalledWith({
      email: "carol@example.com",
      name: "Carol",
      password: password.value,
      admin: true,
    });
    expect(host.querySelector(".admin-notice")?.textContent).toContain(
      "carol@example.com can now sign in",
    );
    expect(host.querySelector(".admin-new-user")).toBeNull();
  });

  it("keeps the form open and shows why an account was refused", async () => {
    api.createManagedUser.mockRejectedValue(
      new APIError("An account with this email already exists.", 400),
    );
    const host = await mount();
    await click(button(host, "Add a user"));
    const form = host.querySelector(".admin-new-user")!;
    const [email, , password] = [
      ...form.querySelectorAll<HTMLInputElement>("input"),
    ];
    type(email, "bob@example.com");
    type(password, "provisional-1");
    await act(async () => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "already exists",
    );
    expect(host.querySelector(".admin-new-user")).not.toBeNull();
  });
});
