import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { createRoot } from "react-dom/client";
import { LoginPage } from "./LoginPage";
import type { AuthConfig } from "../types/auth";
import type { Root } from "react-dom/client";

let root: Root | null = null;

function click(element: Element | null | undefined) {
  act(() => {
    element?.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
  });
}

function openLocalForm(host: HTMLElement) {
  click(
    Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent === "Sign in",
    ),
  );
}

function mount(config: AuthConfig, error = false) {
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  root = createRoot(host);
  act(() => {
    root?.render(
      <LoginPage
        config={config}
        theme="light"
        error={error}
        onToggleTheme={() => {}}
      />,
    );
  });
  return host;
}

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  document.body.replaceChildren();
});

describe("LoginPage", () => {
  it("opens the credential form from the landing page for the local provider", () => {
    const host = mount({
      provider: "local",
      registrationEnabled: true,
      aiEnabled: true,
    });
    expect(host.querySelector("input[type='password']")).toBeNull();
    openLocalForm(host);
    expect(host.querySelector("input[type='email']")).not.toBeNull();
    expect(host.querySelector("input[type='password']")).not.toBeNull();
    expect(host.querySelector("input[type='text']")).toBeNull();
  });

  it("switches to the registration form and reveals the name field", () => {
    const host = mount({
      provider: "local",
      registrationEnabled: true,
      aiEnabled: true,
    });
    openLocalForm(host);
    const toggle = Array.from(
      host.querySelectorAll<HTMLButtonElement>(".login-switch button"),
    ).find((button) => /create an account/i.test(button.textContent ?? ""));
    expect(toggle).toBeDefined();
    act(() => {
      toggle?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    expect(host.querySelector("input[type='text']")).not.toBeNull();
  });

  it("hides the registration switch when registration is disabled", () => {
    const host = mount({
      provider: "local",
      registrationEnabled: false,
      aiEnabled: true,
    });
    openLocalForm(host);
    expect(host.querySelector("input[type='password']")).not.toBeNull();
    expect(host.querySelector(".login-switch")).toBeNull();
  });

  it("links every sign-in entry to the identity provider for oidc", () => {
    const host = mount({
      provider: "oidc",
      registrationEnabled: true,
      aiEnabled: true,
    });
    expect(host.querySelector("input[type='password']")).toBeNull();
    const links = Array.from(host.querySelectorAll("a")).filter((link) =>
      /^(Sign in|Open Paper)$/.test(link.textContent ?? ""),
    );
    expect(links).toHaveLength(3);
    for (const link of links)
      expect(link.getAttribute("href")).toBe("/api/auth/login");
  });

  it("shows the authentication error on the landing page", () => {
    const host = mount(
      { provider: "oidc", registrationEnabled: true, aiEnabled: true },
      true,
    );
    expect(host.querySelector("[role='alert']")?.textContent).toMatch(
      /could not be completed/,
    );
  });

  it("plays the product video in the hero, or a still image when motion is reduced", () => {
    const host = mount({
      provider: "oidc",
      registrationEnabled: true,
      aiEnabled: true,
    });
    const video = host.querySelector<HTMLVideoElement>(".landing-window video");
    expect(video?.querySelector("source")?.getAttribute("src")).toBe(
      "/landing/hero-light.mp4",
    );
    expect(video?.getAttribute("poster")).toBe("/landing/editor-light.webp");
    act(() => root?.unmount());
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("reduce"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    try {
      const still = mount({
        provider: "oidc",
        registrationEnabled: true,
        aiEnabled: true,
      });
      expect(still.querySelector(".landing-window video")).toBeNull();
      expect(
        still.querySelector(".landing-window img")?.getAttribute("src"),
      ).toBe("/landing/editor-light.webp");
    } finally {
      window.matchMedia = original;
    }
  });

  it("switches the install snippet between Docker and the standalone binary", () => {
    const host = mount({
      provider: "oidc",
      registrationEnabled: true,
      aiEnabled: true,
    });
    expect(host.querySelector(".landing-terminal pre")?.textContent).toMatch(
      /docker compose up/,
    );
    click(
      Array.from(host.querySelectorAll("[role='tab']")).find(
        (tab) => tab.textContent === "Standalone binary",
      ),
    );
    expect(host.querySelector(".landing-terminal pre")?.textContent).toMatch(
      /build-standalone\.sh/,
    );
  });

  it("offers each configured provider next to the password form", () => {
    const host = mount({
      provider: "local",
      registrationEnabled: false,
      aiEnabled: false,
      providers: [{ id: "keycloak", name: "Keycloak" }],
    });
    openLocalForm(host);
    const link = host.querySelector<HTMLAnchorElement>(".login-provider");
    expect(link?.textContent).toBe("Continue with Keycloak");
    expect(link?.getAttribute("href")).toBe(
      "/api/auth/login?provider=keycloak",
    );
  });

  it("shows the reason the server gave for a refused sign-in", () => {
    const host = document.createElement("div");
    document.body.replaceChildren(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        <LoginPage
          config={{
            provider: "local",
            registrationEnabled: false,
            aiEnabled: false,
          }}
          theme="light"
          error
          errorMessage="You do not have access yet."
          onToggleTheme={() => {}}
        />,
      );
    });
    expect(host.querySelector("[role=alert]")?.textContent).toBe(
      "You do not have access yet.",
    );
  });
});
