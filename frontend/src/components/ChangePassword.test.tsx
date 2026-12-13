import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

const changePassword = vi.hoisted(() => vi.fn());
vi.mock("../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api")>()),
  changePassword,
}));

const { ChangePassword } = await import("./ChangePassword");
const { APIError } = await import("../lib/api");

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

async function mount() {
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  root = createRoot(host);
  act(() => root?.render(<ChangePassword />));
  await act(async () =>
    host.querySelector<HTMLButtonElement>(".account-manage-users")!.click(),
  );
  return host;
}

async function fill(
  host: HTMLElement,
  current: string,
  next: string,
  again: string,
) {
  const [a, b, c] = host.querySelectorAll<HTMLInputElement>("input");
  type(a, current);
  type(b, next);
  type(c, again);
  await act(async () => {
    host
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

describe("ChangePassword", () => {
  it("sends both passwords and says the other devices were signed out", async () => {
    changePassword.mockResolvedValue(undefined);
    const host = await mount();
    await fill(host, "old-password", "new-password-1", "new-password-1");
    expect(changePassword).toHaveBeenCalledWith(
      "old-password",
      "new-password-1",
    );
    expect(host.querySelector("form")).toBeNull();
    expect(host.querySelector("[role=status]")?.textContent).toContain(
      "other devices were signed out",
    );
  });

  it("does not send when the two new passwords differ", async () => {
    const host = await mount();
    await fill(host, "old-password", "new-password-1", "new-password-2");
    expect(changePassword).not.toHaveBeenCalled();
    expect(host.querySelector(".account-error")?.textContent).toContain(
      "do not match",
    );
  });

  it("keeps the form open and shows the server's refusal", async () => {
    changePassword.mockRejectedValue(
      new APIError("The current password is incorrect.", 400),
    );
    const host = await mount();
    await fill(host, "wrong", "new-password-1", "new-password-1");
    expect(host.querySelector(".account-error")?.textContent).toContain(
      "current password is incorrect",
    );
    expect(host.querySelector("form")).not.toBeNull();
  });
});
