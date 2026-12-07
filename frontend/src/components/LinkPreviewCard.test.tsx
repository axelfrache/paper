import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import type { Note } from "../types/note";

const getLinkPreview = vi.fn(async (url: string) => ({
  url,
  title: "Example page",
  description: "What the page says about itself",
  siteName: "Example",
}));
vi.mock("../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api")>()),
  getLinkPreview: (url: string) => getLinkPreview(url),
}));

const { LinkPreviewCard } = await import("./LinkPreviewCard");

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

async function render(element: React.ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(element));
  return host;
}

it("shows the fetched title and description of an external link once per URL", async () => {
  const host = await render(
    <LinkPreviewCard href="https://example.com/page" />,
  );
  expect(host.textContent).toContain("Example page");
  expect(host.textContent).toContain("What the page says about itself");
  expect(host.textContent).toContain("Example · example.com");

  act(() => root!.unmount());
  root = null;
  await render(<LinkPreviewCard href="https://example.com/page" />);
  expect(getLinkPreview).toHaveBeenCalledTimes(1);
});

it("shows a linked note's title and excerpt without fetching", async () => {
  const note = {
    id: "n1",
    title: "Roadmap",
    content: "First   line\nsecond line",
  } as Note;
  const host = await render(
    <LinkPreviewCard href="http://localhost/#" note={note} />,
  );
  expect(host.textContent).toContain("Roadmap");
  expect(host.textContent).toContain("First line second line");
  expect(getLinkPreview).toHaveBeenCalledTimes(1);
});
