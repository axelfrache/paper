import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { activityByDay, tagMatrix } from "./InsightsView";
import { LocalGraph } from "./LocalGraph";
import type { Note } from "../types/note";

function note(id: string, extra: Partial<Note> = {}): Note {
  return {
    id,
    title: id,
    content: "",
    tags: [],
    favorite: false,
    createdAt: "",
    updatedAt: "",
    ...extra,
  };
}

describe("insights data", () => {
  it("counts a note once per day even when created and edited the same day", () => {
    const counts = activityByDay([
      note("a", {
        createdAt: "2026-11-02T08:00:00",
        updatedAt: "2026-11-02T20:00:00",
      }),
      note("b", {
        createdAt: "2026-11-02T09:00:00",
        updatedAt: "2026-11-05T09:00:00",
      }),
      note("c"),
    ]);
    expect(counts.get(+new Date(2026, 10, 2))).toBe(2);
    expect(counts.get(+new Date(2026, 10, 5))).toBe(1);
    expect(counts.size).toBe(2);
  });

  it("builds a symmetric tag co-occurrence matrix with single-tag notes on the diagonal", () => {
    const { tags, matrix, shared } = tagMatrix([
      note("a", { tags: ["d3", "viz"] }),
      note("b", { tags: ["d3", "viz", "d3"] }),
      note("c", { tags: ["d3"] }),
    ]);
    expect(tags).toEqual(["d3", "viz"]);
    expect(matrix).toEqual([
      [1, 2],
      [2, 0],
    ]);
    expect(shared).toBe(true);
  });
});

describe("LocalGraph", () => {
  it("renders linked notes within two hops and opens them", () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const onOpen = vi.fn();
    const notes = [
      note("a", { title: "A", content: "See [[B]]" }),
      note("b", { title: "B", content: "See [[C]]" }),
      note("c", { title: "C" }),
      note("d", { title: "D" }),
    ];
    act(() =>
      root.render(<LocalGraph notes={notes} noteId="a" onOpenNote={onOpen} />),
    );
    const buttons = host.querySelectorAll<SVGGElement>('[role="button"]');
    expect([...buttons].map((el) => el.getAttribute("aria-label"))).toEqual([
      "Open note: B",
      "Open note: C",
    ]);
    act(() =>
      buttons[1].dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
    expect(onOpen).toHaveBeenCalledWith("c");
    act(() =>
      root.render(<LocalGraph notes={notes} noteId="d" onOpenNote={onOpen} />),
    );
    expect(host.innerHTML).toBe("");
    act(() => root.unmount());
  });

  it("hides the graph and remembers the choice", () => {
    localStorage.removeItem("paper.localGraphHidden");
    const notes = [
      note("a", { title: "A", content: "See [[B]]" }),
      note("b", { title: "B" }),
    ];
    const host = document.createElement("div");
    let root = createRoot(host);
    act(() => root.render(<LocalGraph notes={notes} noteId="a" onOpenNote={vi.fn()} />));
    const toggle = host.querySelector<HTMLButtonElement>(".local-graph-toggle")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    act(() => toggle.click());
    expect(host.querySelector("svg")).toBeNull();
    expect(localStorage.getItem("paper.localGraphHidden")).toBe("1");
    act(() => root.unmount());

    root = createRoot(host);
    act(() => root.render(<LocalGraph notes={notes} noteId="a" onOpenNote={vi.fn()} />));
    expect(host.querySelector("svg")).toBeNull();
    act(() => host.querySelector<HTMLButtonElement>(".local-graph-toggle")!.click());
    expect(host.querySelector("svg")).not.toBeNull();
    expect(localStorage.getItem("paper.localGraphHidden")).toBe("0");
    act(() => root.unmount());
  });
});
