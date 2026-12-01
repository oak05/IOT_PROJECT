// City layout and collision geometry for the driving simulator. Nothing here touches the page,
// so the physics can be exercised outside a browser.

export const MAP_WIDTH = 163;
export const MAP_HEIGHT = 90;
export const ROAD_HALF = 5.2;
export const HALF_LENGTH = 1.8;
export const HALF_WIDTH = 1;
export const KERB_WIDTH = .38;
const BODY_REACH = Math.hypot(HALF_LENGTH, HALF_WIDTH);

export const start = { x: 56, y: 63 };
export const goal = { x: 144, y: 13 };
export const horizontalRoads = [[13, 20, 144], [35, 20, 144], [53, 56, 144], [78, 20, 144]];
export const verticalRoads = [20, 56, 90, 120, 144];
export const roads = [
  ...horizontalRoads.map(([y, x1, x2]) => ({ x1, y1: y, x2, y2: y })),
  ...verticalRoads.map((x) => ({ x1: x, y1: 13, x2: x, y2: 78 })),
];
export const junctions = horizontalRoads.flatMap(([y, left, right]) => verticalRoads
  .filter((x) => x >= left && x <= right)
  .map((x) => [x, y,
    (y > 13 ? "N" : "") + (y < 78 ? "S" : "") + (x > left ? "W" : "") + (x < right ? "E" : "")]));
export const crossings = [
  { x: 56, y: 46, axis: "x" }, { x: 56, y: 69, axis: "x" },
  { x: 20, y: 58, axis: "x" }, { x: 34, y: 13, axis: "y" },
  { x: 75, y: 35, axis: "y" }, { x: 103, y: 53, axis: "y" },
  { x: 120, y: 44, axis: "x" }, { x: 132, y: 13, axis: "y" },
  { x: 144, y: 64, axis: "x" }, { x: 73, y: 78, axis: "y" },
];
export const obstacles = [
  { x: 56, y: 24.5, w: 4.0, h: 1.2, kind: "barrier" },
  { x: 36, y: 36.7, w: 4.0, h: 1.5, kind: "barrier" },
  { x: 32, y: 36.7, w: 0.85, h: 0.85, kind: "cone" },
  { x: 68, y: 51, w: 1.85, h: 1.4, kind: "crate" },
  { x: 83, y: 37, w: 4.4, h: 2.2, kind: "van" },
  { x: 92, y: 23, w: 2.2, h: 4.1, kind: "van" },
  { x: 108, y: 54.8, w: 3.3, h: 1.3, kind: "barrier" },
  { x: 118.1, y: 65, w: 1.3, h: 1.5, kind: "crate" },
  { x: 133, y: 76.2, w: 4.0, h: 1.9, kind: "van" },
];

export const buildings = [
  [7, 9, 5.8, 11.6, "brick", 1.2],
  [8.6, 24, 4.2, 10, "blue", 1.8],
  [27, 20, 11.4, 7.3, "cream", 1.2],
  [41.1, 20.6, 7.2, 7.6, "brick", 1.8],
  [64.2, 20, 10.5, 8.1, "blue", 1.9],
  [77, 20.6, 5.1, 7.2, "cream", 1.25],
  [26.8, 42.5, 11.9, 8.5, "green", 1.6],
  [40.9, 43, 7.9, 13.8, "brick", 1.7],
  [64, 42.3, 6.1, 3.9, "cream", 1.2],
  [73, 42.3, 9.5, 3.7, "blue", 1.4],
  [67.2, 60.7, 11.4, 4.6, "brick", 1.7],
  [80, 61.4, 3.5, 4.3, "green", 1.5],
  [98, 21, 6.2, 7.7, "cream", 1.8],
  [98.6, 41, 6, 5.1, "blue", 1.2],
  [107.5, 20, 5.2, 6.2, "blue", 2],
  [107.6, 41.1, 5.7, 4.8, "brick", 1.4],
  [98.2, 62, 11.6, 8.4, "green", 1.2],
  [127.1, 20.9, 9.1, 7.3, "brick", 2.35],
  [127, 42, 9.0, 4.2, "cream", 1.7],
  [127.6, 61.6, 8.7, 9.2, "blue", 1.8],
  [151.7, 20.8, 7.4, 9, "green", 1.4],
  [151.9, 38, 7.1, 10.1, "cream", 1.7],
  [151.1, 58, 7.6, 13, "brick", 2],
  [30.7, 61.3, 8.4, 6.3, "cream", 1.2],
  [43.1, 63.3, 5.4, 8.1, "green", 1.7],
];
export const treeSpots = [
  [4, 16], [9, 21], [30, 30], [46, 18.9], [48, 29.5], [67, 29.5],
  [81, 18.4], [84.7, 28.8], [12, 44], [16, 43], [24, 47], [47, 59.5],
  [38, 57], [41, 61.5], [80, 58.8], [97.5, 59.6], [107, 28.5], [111.5, 62],
  [133, 29.3], [136.9, 41.3], [112.9, 71], [136.7, 59.6], [156.7, 15.3],
  [156.3, 54.4], [151.3, 73], [24, 85.7], [52, 85.7], [107.1, 86], [141.2, 86],
];

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function roadRect(road, margin) {
  return {
    x: road.x1 - margin, y: road.y1 - margin,
    w: road.x2 - road.x1 + margin * 2, h: road.y2 - road.y1 + margin * 2,
  };
}

export const drivable = roads.map((road) => roadRect(road, ROAD_HALF));
export const isRoad = (x, y) => drivable.some((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);

// Closest point of the road surface and how far away it is. Zero distance means the point is on the road.
export function nearestRoad(x, y) {
  let nearX = x;
  let nearY = y;
  let best = Infinity;
  for (const r of drivable) {
    const qx = clamp(x, r.x, r.x + r.w);
    const qy = clamp(y, r.y, r.y + r.h);
    const distance = (qx - x) ** 2 + (qy - y) ** 2;
    if (distance < best) {
      best = distance;
      nearX = qx;
      nearY = qy;
    }
  }
  return [nearX, nearY, Math.sqrt(best)];
}

// The road edges cut the map into a grid whose cells are each entirely road or entirely kerb side.
const unique = (values) => [...new Set(values)].sort((a, b) => a - b);
const cutsX = unique([0, MAP_WIDTH, ...drivable.flatMap((r) => [r.x, r.x + r.w])]);
const cutsY = unique([0, MAP_HEIGHT, ...drivable.flatMap((r) => [r.y, r.y + r.h])]);
const paved = (column, row) => column >= 0 && row >= 0 && column < cutsX.length - 1 && row < cutsY.length - 1
  && isRoad((cutsX[column] + cutsX[column + 1]) / 2, (cutsY[row] + cutsY[row + 1]) / 2);
const inside = (column, row) => column >= 0 && row >= 0 && column < cutsX.length - 1 && row < cutsY.length - 1;

// Everything beside the road, as boxes the car cannot enter.
export const blocks = [];
// Raised kerb strips [x, y, w, h] along every road edge, for the 3D view.
export const kerbStrips = [];
for (let column = 0; column < cutsX.length - 1; column++) {
  for (let row = 0; row < cutsY.length - 1; row++) {
    if (!inside(column, row) || paved(column, row)) continue;
    const left = cutsX[column];
    const right = cutsX[column + 1];
    const top = cutsY[row];
    const bottom = cutsY[row + 1];
    blocks.push({ x: (left + right) / 2, y: (top + bottom) / 2, w: right - left, h: bottom - top, solid: "curb" });
    // A strip grows past its cell where the road turns a corner around the next cell.
    const grow = (c, r, dc, dr) => (inside(c, r) && !paved(c, r) && !paved(c + dc, r + dr) ? KERB_WIDTH : 0);
    for (const dr of [-1, 1]) {
      if (!paved(column, row + dr)) continue;
      const before = grow(column - 1, row, 0, dr);
      const after = grow(column + 1, row, 0, dr);
      kerbStrips.push([left - before, dr < 0 ? top : bottom - KERB_WIDTH, right - left + before + after, KERB_WIDTH]);
    }
    for (const dc of [-1, 1]) {
      if (!paved(column + dc, row)) continue;
      const before = grow(column, row - 1, dc, 0);
      const after = grow(column, row + 1, dc, 0);
      kerbStrips.push([dc < 0 ? left : right - KERB_WIDTH, top - before, KERB_WIDTH, bottom - top + before + after]);
    }
  }
}

// How far the car body is inside an axis-aligned box and the shortest way out (nx, ny), or null when
// they are apart. Both shapes are convex, so the shallowest of the four face directions frees the car.
function overlapWith(box, x, y, fx, fy) {
  const dx = x - box.x;
  const dy = y - box.y;
  const w = box.w / 2;
  const h = box.h / 2;
  const sx = -fy;
  const sy = fx;
  const forward = dx * fx + dy * fy;
  const side = dx * sx + dy * sy;
  let best = null;
  for (const [offset, reach, nx, ny] of [
    [dx, w + HALF_LENGTH * Math.abs(fx) + HALF_WIDTH * Math.abs(sx), 1, 0],
    [dy, h + HALF_LENGTH * Math.abs(fy) + HALF_WIDTH * Math.abs(sy), 0, 1],
    [forward, HALF_LENGTH + w * Math.abs(fx) + h * Math.abs(fy), fx, fy],
    [side, HALF_WIDTH + w * Math.abs(sx) + h * Math.abs(sy), sx, sy],
  ]) {
    const depth = reach - Math.abs(offset);
    if (depth <= 0) return null;
    if (!best || depth < best.depth) {
      const sign = offset < 0 ? -1 : 1;
      best = { depth, nx: sign * nx, ny: sign * ny, kind: box.solid ?? "bump" };
    }
  }
  return best;
}

// Deepest overlap between the car and the kerb side or any solid box.
function deepestOverlap(x, y, heading, boxes) {
  const fx = Math.sin(heading);
  const fy = -Math.cos(heading);
  let deepest = null;
  for (const group of [blocks, boxes]) {
    for (const box of group) {
      if (Math.abs(box.x - x) > box.w / 2 + BODY_REACH || Math.abs(box.y - y) > box.h / 2 + BODY_REACH) continue;
      const hit = overlapWith(box, x, y, fx, fy);
      if (hit && (!deepest || hit.depth > deepest.depth)) deepest = hit;
    }
  }
  return deepest;
}

// Move an overlapping car back onto free road, so touching something never traps it. Returns the settled
// position, the total push, what was touched and the direction (nx, ny) pointing away from the first thing touched.
export function settle(x, y, heading, boxes) {
  let pushX = 0;
  let pushY = 0;
  let first = null;
  for (let pass = 0; pass < 8; pass++) {
    const hit = deepestOverlap(x, y, heading, boxes);
    if (!hit || hit.depth < 1e-5) break;
    first ??= hit;
    x += hit.depth * hit.nx;
    y += hit.depth * hit.ny;
    pushX += hit.depth * hit.nx;
    pushY += hit.depth * hit.ny;
  }
  // Squeezed between two things there may be no free spot nearby; the caller then refuses the move.
  const wedged = Boolean(first) && (deepestOverlap(x, y, heading, boxes)?.depth > .02 || Math.hypot(pushX, pushY) > .6);
  return { x, y, pushX, pushY, wedged, kind: first?.kind ?? "", nx: first?.nx ?? 0, ny: first?.ny ?? 0 };
}

// How far the car can travel along (dirX, dirY) before its body reaches an axis-aligned box ahead of it.
// Infinity when the box is not in the way. `halfWidth` narrows or widens the swept lane.
export function sweepGap(box, x, y, dirX, dirY, halfWidth = HALF_WIDTH) {
  const dx = box.x - x;
  const dy = box.y - y;
  const w = box.w / 2;
  const h = box.h / 2;
  const sideX = -dirY;
  const sideY = dirX;
  if (Math.abs(dx * sideX + dy * sideY) >= halfWidth + w * Math.abs(sideX) + h * Math.abs(sideY)) return Infinity;
  const along = dx * dirX + dy * dirY;
  const reach = HALF_LENGTH + w * Math.abs(dirX) + h * Math.abs(dirY);
  let from = along - reach;
  let to = along + reach;
  for (const [offset, direction, half, side] of [[dx, dirX, w, sideX], [dy, dirY, h, sideY]]) {
    const span = half + HALF_LENGTH * Math.abs(direction) + halfWidth * Math.abs(side);
    if (Math.abs(direction) < 1e-6) {
      if (Math.abs(offset) >= span) return Infinity;
      continue;
    }
    const a = (offset - span) / direction;
    const b = (offset + span) / direction;
    from = Math.max(from, Math.min(a, b));
    to = Math.min(to, Math.max(a, b));
  }
  // Something already alongside the body is a contact to slide along, not a thing ahead to brake for.
  return from < to && from > .02 ? from : Infinity;
}

// True when the car body overlaps the box grown by `margin` on every side.
export function touchesCar(box, x, y, heading, margin = 0) {
  const fx = Math.sin(heading);
  const fy = -Math.cos(heading);
  const dx = box.x - x;
  const dy = box.y - y;
  const w = box.w / 2 + margin;
  const h = box.h / 2 + margin;
  return Math.abs(dx) < w + HALF_LENGTH * Math.abs(fx) + HALF_WIDTH * Math.abs(fy)
    && Math.abs(dy) < h + HALF_LENGTH * Math.abs(fy) + HALF_WIDTH * Math.abs(fx)
    && Math.abs(dx * fx + dy * fy) < HALF_LENGTH + w * Math.abs(fx) + h * Math.abs(fy)
    && Math.abs(-dx * fy + dy * fx) < HALF_WIDTH + w * Math.abs(fy) + h * Math.abs(fx);
}
