import "fake-indexeddb/auto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { notifyAccountDeleted } from "./lib/accountDeletion";
import { localClear, localSet } from "./lib/localStore";

const auth = vi.hoisted(() => ({
  unauthorized: undefined as (() => void) | undefined,
  unmount: vi.fn(),
  networkDown: false,
}));
vi.mock("./lib/api", () => ({
  APIError: class extends Error {},
  getAuthConfig: async () => {
    if (auth.networkDown) throw new TypeError("Failed to fetch");
    return {
      provider: "oidc",
      registrationEnabled: false,
      aiEnabled: false,
    };
  },
  getCurrentUser: async () => {
    if (auth.networkDown) throw new TypeError("Failed to fetch");
    return {
      id: "sso-user",
      name: "Ada",
      email: "ada@example.com",
      roles: [],
      isAdmin: false,
      avatarUrl: null,
    };
  },
  logout: vi.fn(),
  registerUnauthorizedHandler: (handler: () => void) => {
    auth.unauthorized = handler;
    return () => {
      auth.unauthorized = undefined;
    };
  },
}));
vi.mock("./pages/NotesPage", async () => {
  const { useEffect } = await import("react");
  return {
    NotesPage: () => {
      useEffect(() => () => auth.unmount(), []);
      return <div>Notes workspace</div>;
    },
  };
});
vi.mock("./components/LoginPage", () => ({
  LoginPage: () => <div>Sign in page</div>,
}));
import App from "./App";
let root: Root;
afterEach(() => {
  act(() => root?.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
});

it.each([false, true])(
  "shows SSO deletion confirmation even if a concurrent request expired the session (%s)",
  async (unauthorizedFirst) => {
    const host = document.createElement("div");
    document.body.replaceChildren(host);
    root = createRoot(host);
    await act(async () => {
      root.render(<App />);
    });
    expect(host.textContent).toContain("Notes workspace");
    if (unauthorizedFirst) act(() => auth.unauthorized?.());
    act(() => notifyAccountDeleted("sso-user"));
    expect(host.textContent).toContain("Your Paper data has been deleted.");
    expect(host.textContent).toContain(
      "Your SSO account and access to other applications are unchanged.",
    );
    expect(auth.unmount).toHaveBeenCalledOnce();
    act(() => host.querySelector("button")!.click());
    expect(host.textContent).toBe("Sign in page");
  },
);

it("opens the cached session when the network is down", async () => {
  await localClear();
  await localSet("session:config", {
    provider: "oidc",
    registrationEnabled: false,
    aiEnabled: false,
  });
  await localSet("session:user", {
    id: "sso-user",
    name: "Ada",
    email: "ada@example.com",
    roles: [],
    isAdmin: false,
    avatarUrl: null,
  });
  auth.networkDown = true;
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  root = createRoot(host);
  try {
    await act(async () => {
      root.render(<App />);
    });
    // IndexedDB answers on later ticks than a single act() flushes.
    for (let i = 0; i < 50 && !host.textContent; i++)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    expect(host.textContent).toContain("Notes workspace");
  } finally {
    auth.networkDown = false;
  }
});
