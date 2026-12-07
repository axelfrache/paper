// Marker styles cycle with nesting depth, as in word processors: • ◦ ▪ and 1. a. i.
const bullets = ["•", "◦", "▪"];
const bulletStyles = ["disc", "circle", "square"];
const orderedStyles = ["decimal", "lower-alpha", "lower-roman"];

/** Two source spaces (or a tab) per nesting level. */
export function listLevel(indent: string) {
  return Math.floor(indent.replace(/\t/g, "  ").length / 2);
}

export function bulletMarker(level: number) {
  return bullets[level % bullets.length];
}

export function bulletStyle(level: number) {
  return bulletStyles[level % bulletStyles.length];
}

export function orderedStyle(level: number) {
  return orderedStyles[level % orderedStyles.length];
}

/** The label of item `n` at `level`: 3 → "3", "c" or "iii". */
export function orderedMarker(n: number, level: number) {
  const style = orderedStyle(level);
  if (style === "lower-alpha") return alpha(n);
  if (style === "lower-roman") return roman(n);
  return String(n);
}

function alpha(n: number): string {
  if (n < 1) return String(n);
  return (n > 26 ? alpha(Math.floor((n - 1) / 26)) : "") + String.fromCharCode(97 + ((n - 1) % 26));
}

function roman(n: number) {
  if (n < 1 || n > 3999) return String(n);
  const digits: Array<[number, string]> = [
    [1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"],
    [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"],
  ];
  let out = "";
  for (const [value, symbol] of digits) {
    while (n >= value) {
      out += symbol;
      n -= value;
    }
  }
  return out;
}
