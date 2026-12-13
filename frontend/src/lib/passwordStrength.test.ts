import { describe, expect, it } from "vitest";
import { passwordStrength } from "./passwordStrength";

describe("passwordStrength", () => {
  it("asks for the minimum before anything is typed and below it", () => {
    expect(passwordStrength("").level).toBe(0);
    expect(passwordStrength("short").level).toBe(0);
    expect(passwordStrength("short").label).toContain("at least 8");
  });

  it("rates length and variety", () => {
    expect(passwordStrength("abcdefgh").level).toBe(1);
    expect(passwordStrength("abcdefghijkl").level).toBe(2);
    expect(passwordStrength("Abcdef1!").level).toBe(2);
    expect(passwordStrength("Abcdefghij1!").level).toBe(3);
    expect(passwordStrength("correct horse battery").level).toBe(3);
  });
});
