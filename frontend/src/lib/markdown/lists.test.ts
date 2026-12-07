import { describe, expect, it } from "vitest";
import { bulletMarker, listLevel, orderedMarker } from "./lists";

describe("list markers", () => {
  it("cycles bullet shapes with depth", () => {
    expect([0, 1, 2, 3].map(bulletMarker)).toEqual(["•", "◦", "▪", "•"]);
  });

  it("numbers, letters, then roman numerals by depth", () => {
    expect(orderedMarker(3, 0)).toBe("3");
    expect(orderedMarker(3, 1)).toBe("c");
    expect(orderedMarker(27, 1)).toBe("aa");
    expect(orderedMarker(4, 2)).toBe("iv");
    expect(orderedMarker(14, 5)).toBe("xiv");
    expect(orderedMarker(2, 3)).toBe("2");
  });

  it("counts two spaces or a tab per level", () => {
    expect(listLevel("")).toBe(0);
    expect(listLevel("  ")).toBe(1);
    expect(listLevel("\t  ")).toBe(2);
  });
});
