import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import type { AuthUser } from "../types/auth";

const changePassword = vi.hoisted(() => vi.fn());
vi.mock("../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api")>()),
  changePassword,
}));

const { PasswordRequiredPage } = await import("./PasswordRequiredPage");
const { APIError } = await import("../lib/api");

const user: AuthUser = {
  id: "u",
  email: "new@example.com",
  name: "New",
  roles: [],
  isAdmin: false,
  mustChangePassword: true,
  avatarUrl: null,
};

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
  vi.clearAllMocks();
});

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

function mount(onLogout = vi.fn().mockResolvedValue(undefined)) {
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  root = createRoot(host);
  act(() =>
    root?.render(<PasswordRequiredPage user={user} onLogout={onLogout} />),
  );
  return { host, onLogout };
}

async function fillAndSubmit(host: HTMLElement, next: string, again: string) {
  const [a, b, c] = host.querySelectorAll<HTMLInputElement>("input");
  type(a, "provisional-1");
  type(b, next);
  type(c, again);
  await act(async () => {
    host
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

describe("PasswordRequiredPage", () => {
  it("names the account and sends the temporary and the new password", async () => {
    changePassword.mockResolvedValue(undefined);
    const { host } = mount();
    expect(host.textContent).toContain("new@example.com");
    await fillAndSubmit(host, "chosen-by-me-1", "chosen-by-me-1");
    expect(changePassword).toHaveBeenCalledWith(
      "provisional-1",
      "chosen-by-me-1",
    );
  });

  it("does not send mismatching passwords", async () => {
    const { host } = mount();
    await fillAndSubmit(host, "chosen-by-me-1", "chosen-by-me-2");
    expect(changePassword).not.toHaveBeenCalled();
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "do not match",
    );
  });

  it("shows the server's refusal", async () => {
    changePassword.mockRejectedValue(
      new APIError("The current password is incorrect.", 400),
    );
    const { host } = mount();
    await fillAndSubmit(host, "chosen-by-me-1", "chosen-by-me-1");
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "current password is incorrect",
    );
  });

  it("lets the person sign out instead", async () => {
    const { host, onLogout } = mount();
    await act(async () =>
      host.querySelector<HTMLButtonElement>(".su-out")!.click(),
    );
    expect(onLogout).toHaveBeenCalled();
  });
});
