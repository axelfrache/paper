import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import type { AuthProviderView } from "../types/auth";

const existing: AuthProviderView = {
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
  listAuthProviders: vi.fn(),
  createAuthProvider: vi.fn(),
  updateAuthProvider: vi.fn(),
  deleteAuthProvider: vi.fn(),
  checkAuthProvider: vi.fn(),
}));
vi.mock("../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api")>()),
  ...api,
}));

const { AdminProviders } = await import("./AdminProviders");
const { APIError } = await import("../lib/api");

let root: Root | null = null;

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  api.listAuthProviders.mockResolvedValue({
    providers: [existing],
    redirectUrl: "https://paper.example/api/auth/callback",
  });
  api.createAuthProvider.mockResolvedValue(existing);
  api.updateAuthProvider.mockResolvedValue(existing);
  api.deleteAuthProvider.mockResolvedValue(undefined);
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

async function mount() {
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(<AdminProviders onClose={() => {}} />);
  });
  return host;
}

function button(host: HTMLElement, text: string) {
  const found = [...host.querySelectorAll("button")].find((b) =>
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

const inputs = (host: HTMLElement) => [
  ...host.querySelectorAll<HTMLInputElement>(".admin-form input"),
];

describe("AdminProviders", () => {
  it("lists the providers and shows the redirect URI when adding", async () => {
    const host = await mount();
    expect(host.textContent).toContain("Keycloak");
    await click(button(host, "Add a provider"));
    expect(host.textContent).toContain(
      "https://paper.example/api/auth/callback",
    );
  });

  it("sends the new provider with split scopes and domains", async () => {
    const host = await mount();
    await click(button(host, "Add a provider"));
    const [name, issuer, clientId, secret, scopes, , , domains] = inputs(host);
    type(name, "Company SSO");
    type(issuer, "https://sso.example/realms/x");
    type(clientId, "paper");
    type(secret, "s3cret");
    type(scopes, "openid email");
    type(domains, "a.example, b.example");
    await act(async () => {
      host
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });
    expect(api.createAuthProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Company SSO",
        issuerUrl: "https://sso.example/realms/x",
        clientSecret: "s3cret",
        scopes: ["openid", "email"],
        allowedDomains: ["a.example", "b.example"],
        autoCreate: true,
        enabled: true,
      }),
    );
  });

  it("keeps the stored secret when editing without typing one", async () => {
    const host = await mount();
    await click(button(host, "Edit"));
    const secret = host.querySelector<HTMLInputElement>(
      "input[type=password]",
    )!;
    expect(secret.value).toBe("");
    expect(secret.placeholder).toContain("Unchanged");
    await act(async () => {
      host
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });
    expect(api.updateAuthProvider).toHaveBeenCalledWith(
      "keycloak",
      expect.objectContaining({ clientSecret: "" }),
    );
  });

  it("tests the issuer and shows a failure", async () => {
    const host = await mount();
    await click(button(host, "Add a provider"));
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

  it("asks before deleting", async () => {
    const host = await mount();
    await click(button(host, "Delete"));
    expect(api.deleteAuthProvider).not.toHaveBeenCalled();
    await click(button(host, "Delete provider"));
    expect(api.deleteAuthProvider).toHaveBeenCalledWith("keycloak");
  });
});
