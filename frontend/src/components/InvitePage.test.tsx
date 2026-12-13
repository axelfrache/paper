import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

const api = vi.hoisted(() => ({
  lookupInvitation: vi.fn(),
  acceptInvitation: vi.fn(),
}));
vi.mock("../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api")>()),
  ...api,
}));

const { InvitePage } = await import("./InvitePage");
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
  await act(async () => {
    root?.render(<InvitePage token="the-token" />);
  });
  return host;
}

async function submit(host: HTMLElement) {
  await act(async () => {
    host
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

describe("InvitePage", () => {
  it("creates the account with the password the person chose", async () => {
    api.lookupInvitation.mockResolvedValue({ email: "", expiresAt: "x" });
    api.acceptInvitation.mockResolvedValue({ redirectTo: "#done" });
    const host = await mount();
    expect(api.lookupInvitation).toHaveBeenCalledWith("the-token");
    type(host.querySelector("#iv-name")!, "Ada");
    type(host.querySelector("#iv-email")!, "ada@example.com");
    type(host.querySelector("#iv-password")!, "my-own-password");
    await submit(host);
    expect(api.acceptInvitation).toHaveBeenCalledWith("the-token", {
      email: "ada@example.com",
      name: "Ada",
      password: "my-own-password",
    });
  });

  it("uses the address of an invitation made for one person and does not let it change", async () => {
    api.lookupInvitation.mockResolvedValue({
      email: "bob@example.com",
      expiresAt: "x",
    });
    const host = await mount();
    const email = host.querySelector<HTMLInputElement>("#iv-email")!;
    expect(email.value).toBe("bob@example.com");
    expect(email.readOnly).toBe(true);
  });

  it("says a used, expired or revoked link does not work", async () => {
    api.lookupInvitation.mockRejectedValue(
      new APIError("This invitation is invalid, used or expired.", 404),
    );
    const host = await mount();
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "does not work",
    );
    expect(host.querySelector("form")).toBeNull();
  });

  it("shows why the account was refused and keeps the form", async () => {
    api.lookupInvitation.mockResolvedValue({ email: "", expiresAt: "x" });
    api.acceptInvitation.mockRejectedValue(
      new APIError("An account with this email already exists.", 400),
    );
    const host = await mount();
    type(host.querySelector("#iv-email")!, "ada@example.com");
    type(host.querySelector("#iv-password")!, "my-own-password");
    await submit(host);
    expect(host.querySelector(".su-error")?.textContent).toContain(
      "already exists",
    );
    expect(host.querySelector("form")).not.toBeNull();
  });
});
