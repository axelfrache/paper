import { describe, expect, it } from "vitest";
import { folderIslands } from "./folderIslands";

const nodes = ["a", "a", "a", "a", "b", "b", "b", "c", null, null].map(
  (key, index) => ({ id: `n${index}`, key }),
);

describe("folderIslands", () => {
  it("never overlaps islands and keeps every note inside its own", () => {
    const { islands, slots } = folderIslands(nodes);
    for (const [index, a] of islands.entries())
      for (const b of islands.slice(index + 1))
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.r + b.r);
    for (const node of nodes) {
      const island = islands.find((item) => item.key === node.key)!;
      const slot = slots.get(node.id)!;
      expect(Math.hypot(slot.x - island.x, slot.y - island.y)).toBeLessThan(
        island.r,
      );
    }
  });

  it("does not depend on the order of the notes", () => {
    expect(folderIslands([...nodes].reverse())).toEqual(folderIslands(nodes));
  });
});
