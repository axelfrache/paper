import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

const setupInstance = vi.hoisted(() => vi.fn());
vi.mock("../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api")>()),
  setupInstance,
}));

const { SetupPage } = await import("./SetupPage");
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

function mount() {
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  root = createRoot(host);
  act(() => root?.render(<SetupPage />));
  return host;
}

async function fillAndSubmit(host: HTMLElement) {
  const inputs = host.querySelectorAll("input");
  type(inputs[0], "abc123");
  type(inputs[1], "Ada");
  type(inputs[2], "ada@example.com");
  type(inputs[3], "supersecret");
  await act(async () => {
    host
      .querySelector("form")
      ?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
  });
}

describe("SetupPage", () => {
  it("sends the token with the administrator details", async () => {
    setupInstance.mockResolvedValue({ redirectTo: "#done" });
    const host = mount();
    await fillAndSubmit(host);
    expect(setupInstance).toHaveBeenCalledWith({
      token: "abc123",
      name: "Ada",
      email: "ada@example.com",
      password: "supersecret",
    });
  });

  it("shows why the setup was refused", async () => {
    setupInstance.mockRejectedValue(
      new APIError("The setup token is incorrect.", 403),
    );
    const host = mount();
    await fillAndSubmit(host);
    expect(host.querySelector(".login-error")?.textContent).toContain(
      "setup token is incorrect",
    );
  });
});
