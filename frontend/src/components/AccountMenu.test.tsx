import { onAccountDeleted } from "../lib/accountDeletion";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

const deleteAccount = vi.fn(() => new Promise<void>(() => {}));
vi.mock("../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api")>()),
  deleteAccount: () => deleteAccount(),
}));

const { AccountMenu } = await import("./AccountMenu");

let root: Root | null = null;
beforeEach(() => {
  deleteAccount.mockClear();
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

function button(host: HTMLElement, text: string) {
  const found = [...host.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(text),
  );
  if (!found) throw new Error(`no button "${text}"`);
  return found;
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

describe("AccountMenu danger zone", () => {
  it("deletes the account only after the email is typed", () => {
    const host = document.createElement("div");
    document.body.replaceChildren(host);
    root = createRoot(host);
    act(() =>
      root?.render(
        <AccountMenu
          user={{
            id: "u1",
            email: "ada@example.com",
            name: "Ada",
            roles: [],
            isAdmin: false,
            avatarUrl: null,
          }}
          onLogout={async () => {}}
        />,
      ),
    );

    act(() => button(host, "Delete account").click());
    const confirm = button(host, "Delete permanently");
    const input = host.querySelector<HTMLInputElement>(
      ".account-danger input",
    )!;
    expect(confirm.disabled).toBe(true);

    type(input, "wrong@example.com");
    expect(confirm.disabled).toBe(true);

    type(input, "ada@example.com");
    expect(confirm.disabled).toBe(false);
    act(() => confirm.click());
    expect(deleteAccount).toHaveBeenCalledTimes(1);
  });
});

it.each([
  ["oidc", "Delete my Paper data", "Your SSO account"],
  ["dev", "Reset my data", "Your identity is defined"],
  ["local", "Delete account", "Your login credentials"],
] as const)(
  "explains deletion for %s and lets the user cancel",
  (provider, label, explanation) => {
    const host = document.createElement("div");
    document.body.replaceChildren(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <AccountMenu
          provider={provider}
          user={{
            id: "a",
            email: "a@example.com",
            name: "A",
            roles: [],
            isAdmin: false,
            avatarUrl: null,
          }}
          onLogout={async () => {}}
        />,
      ),
    );
    expect(host.textContent).toContain(explanation);
    act(() => button(host, label).click());
    type(
      host.querySelector<HTMLInputElement>(".account-danger input")!,
      "a@example.com",
    );
    act(() => button(host, "Cancel").click());
    expect(host.querySelector(".account-danger input")).toBeNull();
    expect(deleteAccount).not.toHaveBeenCalled();
  },
);

it.each([true, false])(
  "reports account deletion only on API success (%s)",
  async (success) => {
    const host = document.createElement("div");
    document.body.replaceChildren(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <AccountMenu
          user={{
            id: "delete-result",
            email: "a@example.com",
            name: "A",
            roles: [],
            isAdmin: false,
            avatarUrl: null,
          }}
          onLogout={async () => {}}
        />,
      ),
    );
    const done = vi.fn();
    const off = onAccountDeleted("delete-result", done);
    try {
      if (success) deleteAccount.mockResolvedValueOnce();
      else deleteAccount.mockRejectedValueOnce(new Error("Offline"));
      act(() => button(host, "Delete account").click());
      type(
        host.querySelector<HTMLInputElement>(".account-danger input")!,
        "a@example.com",
      );
      await act(async () => {
        button(host, "Delete permanently").click();
      });
      if (success) expect(done).toHaveBeenCalledOnce();
      else {
        expect(done).not.toHaveBeenCalled();
        expect(host.textContent).toContain("Could not delete the account.");
        expect(button(host, "Delete permanently").disabled).toBe(false);
      }
    } finally {
      off();
    }
  },
);

it.each([true, false])(
  "shows Sign out only when it can sign out (%s)",
  (canSignOut) => {
    const host = document.createElement("div");
    document.body.replaceChildren(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <AccountMenu
          user={{
            id: "a",
            email: "a@example.com",
            name: "A",
            roles: [],
            isAdmin: false,
            avatarUrl: null,
          }}
          onLogout={canSignOut ? async () => {} : undefined}
        />,
      ),
    );
    expect(
      [...host.querySelectorAll("button")].some((b) =>
        b.textContent?.includes("Sign out"),
      ),
    ).toBe(canSignOut);
  },
);
