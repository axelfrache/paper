import { describe, expect, it } from "vitest";
import { randomPassword } from "./randomPassword";

describe("randomPassword", () => {
  it("returns the requested length from a readable alphabet", () => {
    const password = randomPassword(20);
    expect(password).toHaveLength(20);
    expect(password).toMatch(/^[A-HJ-NP-Za-km-z2-9]+$/);
  });

  it("does not repeat", () => {
    const passwords = new Set(
      Array.from({ length: 100 }, () => randomPassword()),
    );
    expect(passwords.size).toBe(100);
  });
});
