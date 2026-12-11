export type Point = { x: number; y: number };
export type Island = Point & { key: string | null; r: number };
export type IslandLayout = {
  islands: Island[];
  slots: Map<string, Point>;
};

const spacing = 30;
const minRadius = 52;
const gap = 36;
const goldenAngle = Math.PI * (3 - Math.sqrt(5));

export function folderIslands(
  nodes: Array<{ id: string; key: string | null }>,
): IslandLayout {
  const groups = new Map<string | null, string[]>();
  for (const node of nodes) {
    const ids = groups.get(node.key) ?? [];
    ids.push(node.id);
    groups.set(node.key, ids);
  }
  const ordered = [...groups].sort(
    ([a, aIds], [b, bIds]) =>
      Number(a === null) - Number(b === null) ||
      bIds.length - aIds.length ||
      (a ?? "").localeCompare(b ?? ""),
  );
  const islands: Island[] = [];
  const slots = new Map<string, Point>();
  for (const [key, ids] of ordered) {
    const r = Math.max(minRadius, spacing * Math.sqrt(ids.length) + 22);
    const island = { key, r, ...freeSpot(islands, r) };
    islands.push(island);
    ids.sort().forEach((id, index) => {
      const radius = ids.length > 1 ? spacing * Math.sqrt(index + 0.5) : 0;
      const angle = index * goldenAngle;
      slots.set(id, {
        x: island.x + radius * Math.cos(angle),
        y: island.y + radius * Math.sin(angle),
      });
    });
  }
  return { islands, slots };
}

function freeSpot(placed: Island[], r: number): Point {
  for (let step = 0; ; step += 1) {
    const angle = step * 0.35;
    const distance = step * 3;
    const x = distance * Math.cos(angle) * 0.85;
    const y = distance * Math.sin(angle) * 1.15;
    if (
      placed.every(
        (other) => Math.hypot(other.x - x, other.y - y) >= other.r + r + gap,
      )
    )
      return { x, y };
  }
}
