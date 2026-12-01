// Village and campus layout and collision geometry for the driving simulator. Nothing here touches
// the page, so the physics can be exercised outside a browser.

const MAP_WIDTH = 308;
const MAP_HEIGHT = 204;
const ROAD_HALF = 7.5;
export const HALF_LENGTH = 1.8;
export const HALF_WIDTH = 1;
const KERB_WIDTH = .38;
const BODY_REACH = Math.hypot(HALF_LENGTH, HALF_WIDTH);

// The shop is where the car sets off. Each drop point is the spot on the road in front of a
// customer's house, and `house` is the side of the road (N, S, E or W) the house stands on.
const shop = { x: 150, y: 161 };
const dropPoints = [
  { name: "บ้านป้าศรี", x: 60, y: 27, house: "S" },
  { name: "บ้านตาชม", x: 85, y: 55, house: "W" },
  { name: "บ้านครูนิด", x: 130, y: 59, house: "N" },
  { name: "บ้านน้าหมาย", x: 203, y: 130, house: "W" },
  { name: "บ้านยายแป้น", x: 260, y: 45, house: "E" },
  { name: "บ้านพี่หนึ่ง", x: 100, y: 172, house: "S" },
  { name: "บ้านผู้ใหญ่ชิด", x: 288, y: 85, house: "E" },
  { name: "บ้านตาสม", x: 23, y: 110, house: "W" },
];
const roundabouts = [
  { x: 150, y: 105, inner: 11, outer: 24, landmark: "tree" },
  { x: 257, y: 143, inner: 10, outer: 22, landmark: "pond" },
];

const horizontalRoads = [
  [24, 26, 257], [57, 257, 285], [62, 88, 206], [92, 26, 88],
  [105, 88, 138], [105, 162, 206], [111, 206, 257], [143, 206, 245],
  [143, 269, 285], [169, 26, 150], [178, 150, 257],
];
const verticalRoads = [
  [26, 24, 169], [88, 24, 169], [150, 24, 93], [150, 117, 178],
  [206, 24, 178], [257, 24, 131], [257, 155, 178], [285, 57, 143],
];
function streetGrid(horizontal, vertical) {
  return {
    roads: [
      ...horizontal.map(([y, x1, x2]) => ({ x1, y1: y, x2, y2: y })),
      ...vertical.map(([x, y1, y2]) => ({ x1: x, y1, x2: x, y2 })),
    ],
    junctions: horizontal.flatMap(([y, left, right]) => vertical
      .filter(([x, top, bottom]) => x >= left && x <= right && y >= top && y <= bottom)
      .map(([x, top, bottom]) => [x, y,
        (y > top ? "N" : "") + (y < bottom ? "S" : "") + (x > left ? "W" : "") + (x < right ? "E" : "")])),
  };
}

const { roads, junctions } = streetGrid(horizontalRoads, verticalRoads);
const crossings = [
  { x: 150, y: 143, axis: "x" }, { x: 150, y: 72, axis: "x" },
  { x: 112, y: 105, axis: "y" }, { x: 187, y: 105, axis: "y" },
  { x: 26, y: 51, axis: "x" }, { x: 58, y: 92, axis: "y" },
  { x: 88, y: 139, axis: "x" }, { x: 56, y: 169, axis: "y" },
  { x: 117, y: 24, axis: "y" }, { x: 177, y: 62, axis: "y" },
  { x: 206, y: 83, axis: "x" }, { x: 206, y: 158, axis: "x" },
  { x: 233, y: 24, axis: "y" }, { x: 257, y: 75, axis: "x" },
  { x: 285, y: 101, axis: "x" }, { x: 226, y: 178, axis: "y" },
];
const obstacles = [
  { x: 145.5, y: 151, w: 2.3, h: 4.2, kind: "van" },
  { x: 123, y: 102, w: 3.6, h: 1.1, kind: "barrier" },
  { x: 92.6, y: 121, w: 1.7, h: 1.7, kind: "crate" },
  { x: 183, y: 65.5, w: 4.7, h: 2.1, kind: "van" },
  { x: 210.6, y: 91, w: 1, h: 1, kind: "cone" },
  { x: 215, y: 115, w: 3.4, h: 1.3, kind: "barrier" },
  { x: 253, y: 93, w: 2.1, h: 4.4, kind: "van" },
  { x: 289, y: 122, w: 1.7, h: 1.4, kind: "crate" },
  { x: 218, y: 173, w: 3.1, h: 1.1, kind: "barrier" },
  { x: 68, y: 166, w: 4.6, h: 2.2, kind: "van" },
  { x: 29.7, y: 131, w: 1.2, h: 1.2, kind: "cone" },
  { x: 48, y: 20.2, w: 3, h: 1.4, kind: "barrier" },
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

function roadGeometry({ width, height, roadHalf, roads, roundabouts }) {
  const drivable = roads.map((road) => roadRect(road, roadHalf));
  const onRectangle = (x, y) => drivable.some((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);

  function isRoad(x, y) {
    for (const ring of roundabouts) {
      const squared = (x - ring.x) ** 2 + (y - ring.y) ** 2;
      if (squared <= ring.outer ** 2) return squared >= ring.inner ** 2;
    }
    return onRectangle(x, y);
  }

  // Closest point on either a straight road or a circular lane.
  function nearestRoad(x, y) {
    if (isRoad(x, y)) return [x, y, 0];
    let nearX = x;
    let nearY = y;
    let best = Infinity;
    function compare(qx, qy) {
      const distance = (qx - x) ** 2 + (qy - y) ** 2;
      if (distance < best) {
        best = distance;
        nearX = qx;
        nearY = qy;
      }
    }
    for (const ring of roundabouts) {
      const dx = x - ring.x;
      const dy = y - ring.y;
      const distance = Math.hypot(dx, dy);
      const radius = clamp(distance, ring.inner, ring.outer);
      if (distance < ring.inner) {
        return [ring.x + (distance ? dx / distance : 1) * radius,
          ring.y + (distance ? dy / distance : 0) * radius, radius - distance];
      }
      compare(ring.x + dx * radius / distance, ring.y + dy * radius / distance);
    }
    for (const r of drivable) compare(clamp(x, r.x, r.x + r.w), clamp(y, r.y, r.y + r.h));
    return [nearX, nearY, Math.sqrt(best)];
  }

  const inRingBounds = (x, y, margin = 0) => roundabouts.some((ring) =>
    Math.abs(x - ring.x) <= ring.outer + margin && Math.abs(y - ring.y) <= ring.outer + margin);

  // Straight kerbs keep exact rectangular collision boxes. Curved sections use the circular
  // road geometry, so the car follows the island without feeling a grid of stair steps.
  const unique = (values) => [...new Set(values)].sort((a, b) => a - b);
  const cutsX = unique([0, width, ...drivable.flatMap((r) => [r.x, r.x + r.w]),
    ...roundabouts.flatMap(({ x, outer }) => [x - outer, x + outer])]);
  const cutsY = unique([0, height, ...drivable.flatMap((r) => [r.y, r.y + r.h]),
    ...roundabouts.flatMap(({ y, outer }) => [y - outer, y + outer])]);
  const inside = (column, row) => column >= 0 && row >= 0 && column < cutsX.length - 1 && row < cutsY.length - 1;
  const center = (column, row) => [(cutsX[column] + cutsX[column + 1]) / 2, (cutsY[row] + cutsY[row + 1]) / 2];
  const paved = (column, row) => inside(column, row) && onRectangle(...center(column, row));

  const blocks = [];
  const kerbStrips = [];
  for (let column = 0; column < cutsX.length - 1; column++) {
    for (let row = 0; row < cutsY.length - 1; row++) {
      const [x, y] = center(column, row);
      if (paved(column, row) || inRingBounds(x, y)) continue;
      const left = cutsX[column];
      const right = cutsX[column + 1];
      const top = cutsY[row];
      const bottom = cutsY[row + 1];
      blocks.push({ x, y, w: right - left, h: bottom - top, solid: "curb" });
      for (const dr of [-1, 1]) {
        if (paved(column, row + dr)) {
          kerbStrips.push([left, dr < 0 ? top : bottom - KERB_WIDTH, right - left, KERB_WIDTH]);
        }
      }
      for (const dc of [-1, 1]) {
        if (paved(column + dc, row)) {
          kerbStrips.push([dc < 0 ? left : right - KERB_WIDTH, top, KERB_WIDTH, bottom - top]);
        }
      }
    }
  }

  const bodySamples = [-HALF_LENGTH, 0, HALF_LENGTH].flatMap((forward) =>
    [-HALF_WIDTH, 0, HALF_WIDTH].map((side) => [forward, side]));

  function curvedOverlap(x, y, fx, fy) {
    if (!inRingBounds(x, y, BODY_REACH)) return null;
    let deepest = null;
    for (const [forward, side] of bodySamples) {
      const px = x + fx * forward - fy * side;
      const py = y + fy * forward + fx * side;
      if (!inRingBounds(px, py)) continue;
      const [qx, qy, depth] = nearestRoad(px, py);
      if (depth > 1e-5 && (!deepest || depth > deepest.depth)) {
        deepest = { depth, nx: (qx - px) / depth, ny: (qy - py) / depth, kind: "curb" };
      }
    }
    return deepest;
  }

  // Deepest overlap between the car and the kerb side or any solid box.
  function deepestOverlap(x, y, heading, boxes) {
    const fx = Math.sin(heading);
    const fy = -Math.cos(heading);
    let deepest = curvedOverlap(x, y, fx, fy);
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
  function settle(x, y, heading, boxes) {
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

  return { isRoad, nearestRoad, kerbStrips, settle };
}

const cityRoads = roadGeometry({
  width: MAP_WIDTH, height: MAP_HEIGHT, roadHalf: ROAD_HALF, roads, roundabouts,
});
const { isRoad } = cityRoads;

const parks = [
  { x: 101, y: 124, w: 33, h: 30 },
  { x: 219, y: 65, w: 22, h: 34 },
  { x: 36, y: 109, w: 34, h: 42 },
];
const landmarks = [
  { x: 150, y: 105, label: "วงเวียนต้นไทร", kind: "tree" },
  { x: 257, y: 143, label: "สระบัว", kind: "pond" },
  { x: 118, y: 141, label: "สวนกล้วย", kind: "park" },
  { ...shop, label: "ร้านลุงโต้ง", kind: "shop" },
];

// Setback from the road leaves verges, walkways and room for trees.
const lots = [
  [37, 36, 39, 42], [37, 184, 101, 15], [8, 34, 8, 111],
  [99, 36, 40, 16], [161, 37, 34, 15], [99, 74, 35, 15],
  [169, 74, 24, 12], [164, 122, 31, 45], [217, 36, 26, 21],
  [216, 190, 39, 12], [39, 6, 111, 8], [161, 7, 85, 7],
  [267, 39, 27, 9], [269, 71, 5, 51], [295, 68, 11, 68],
];
const makeBuildings = (lots, isRoad) => lots.flatMap(([x, y, width, depth], district) => {
  const rows = Math.max(1, Math.floor(depth / 15));
  const columns = Math.max(1, Math.floor(width / 13));
  const tones = ["brick", "blue", "cream", "green", "plum"];
  return Array.from({ length: rows * columns }, (_, index) => {
    const left = x + (index % columns) * (width / columns);
    const top = y + Math.floor(index / columns) * (depth / rows);
    const w = Math.min(13, width / columns - 3.2);
    const d = Math.min(12.5, depth / rows - 3.1);
    const tone = tones[(district * 3 + index) % tones.length];
    return [left, top, w, d, tone, .9 + ((district + index * 2) % 7) * .34];
  }).filter(([left, top, w, d]) => [left - 1, left + w / 2, left + w + 1]
    .every((px) => [top - 1, top + d / 2, top + d + 1].every((py) => !isRoad(px, py))));
});

const buildings = makeBuildings(lots, isRoad);

const treeSpots = [
  [140.5, 175], [159.5, 166], [141, 143], [159.5, 137], [140, 68], [160, 68],
  [244, 34], [269.5, 35], [244, 45], [269, 54], [276, 64], [296, 49],
  [37, 160], [75, 158], [77, 99], [12, 161], [16, 180], [17, 20],
  ...parkTrees(parks),
];
function parkTrees(parks) {
  return parks.flatMap(({ x, y, w, h }) => [
    [x + 3, y + 3], [x + w - 3, y + 4], [x + w - 4, y + h - 4], [x + 4, y + h - 4],
    [x + w / 2 + 4, y + h * .45], [x + 6, y + h * .43], [x + w * .7, y + h - 5],
  ]);
}
const lampSpots = [
  ...[131, 145, 156, 164].flatMap((y) => [[141, y], [159, y]]),
  ...[36, 47, 78].flatMap((y) => [[248, y], [266, y]]),
  ...[44, 66, 103, 125, 177, 194, 224, 241].map((x) => [x, 32.8]),
  ...[114, 129, 171, 184].map((x) => [x, 70.8]),
  ...[33, 49, 66, 110, 129].map((x) => [x, 160]),
].filter(([x, y]) => !isRoad(x, y));
const lightSpans = [[150, 151], [150, 133], [257, 44]];
const marketStalls = [
  [243, 34, "brick"], [242, 42, "green"], [268, 35, "green"], [269, 44, "brick"],
  [109, 128, "blue"], [120, 128, "plum"],
];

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

const village = {
  name: "บ้านทุ่ง", width: MAP_WIDTH, height: MAP_HEIGHT, roadHalf: ROAD_HALF,
  roads, junctions, crossings, obstacles, parks, landmarks, buildings, treeSpots, shop, dropPoints,
  // The shop building stands beside the road, just north-west of where the car sets off.
  shopLot: { x: 133.5, y: 150.5, w: 6.5, h: 9.5 },
  roundabouts, lampSpots, lightSpans, marketStalls, ...cityRoads,
};

// Simplified road layout derived from Gama-Chula-Testing/includes/fangyai_roads.shp (78c4b6a).
// © OpenStreetMap contributors. The adapted campus road layout is available under ODbL 1.0.
// https://github.com/krittin-lee/Gama-Chula-Testing/tree/78c4b6a/includes
// https://www.openstreetmap.org/copyright
function chulaCampus() {
  const width = 412;
  const height = 504;
  const roadHalf = 5.5;
  const { roads, junctions } = streetGrid([
    [18, 280, 374], [41, 44, 278], [58, 278, 374],
    [166, 44, 374], // ถนนหน้าตึก
    [196, 88, 136], [220, 88, 166], // ทางตึกขาว
    [212, 222, 374], [234, 246, 374],
    [270, 58, 374], [340, 58, 154],
    [370, 43, 392], // ถนนไฮโซ
    [394, 301, 385], [403, 126, 178], [429, 61, 109], [448, 126, 178], [455, 61, 109],
  ], [
    [63, 41, 166], [210, 41, 97], [210, 113, 166], [278, 41, 166], [345, 58, 166], [374, 18, 58],
    [108, 166, 196], [88, 196, 220], [136, 196, 220], [166, 166, 270], // ทางมหาวชิรุณหิศ
    [222, 166, 370], [246, 212, 270], [288, 212, 270], [374, 166, 270],
    [58, 166, 370], [154, 270, 370],
    [68, 370, 429], [61, 429, 455], [109, 429, 455], [126, 403, 448], [178, 370, 476],
    [301, 370, 394], [385, 370, 394],
  ]);
  const roundabouts = [{ x: 210, y: 105, inner: 7, outer: 16, landmark: "flag" }];
  const geometry = roadGeometry({ width, height, roadHalf, roads, roundabouts });
  const shop = { x: 178, y: 466 };
  const entry = { x: 178, y: 448 };
  const gate = { x: 305, y: 166, label: "ถนนหน้าตึก" };
  const dropPoints = [
    { name: "ถนนหน้าตึก", x: 296, y: 166, house: "N" },
    { name: "ทางตึกขาว", x: 112, y: 220, house: "S" },
    { name: "ถนนไฮโซ", x: 330, y: 370, house: "S" },
    { name: "ข้างเสาธง", x: 210, y: 58, house: "E" },
    { name: "ลานฝั่งตะวันออก", x: 374, y: 190, house: "E" },
    { name: "สนามฝั่งตะวันตก", x: 58, y: 240, house: "W" },
    { name: "ริมสระน้ำ", x: 130, y: 41, house: "N" },
  ];
  const parks = [
    { x: 77, y: 61, w: 116, h: 82 }, { x: 224, y: 59, w: 34, h: 79 },
    { x: 174, y: 183, w: 31, h: 61 }, { x: 72, y: 285, w: 66, h: 41 },
    { x: 238, y: 287, w: 57, h: 62 }, { x: 194, y: 385, w: 91, h: 80 },
  ];
  const ponds = [{ x: 102, y: 82, w: 29, h: 34 }, { x: 224, y: 400, w: 31, h: 19 }];
  const lots = [
    [72, 44, 86, 12], [79, 147, 106, 12], [228, 142, 34, 13],
    [294, 73, 36, 78], [355, 77, 41, 73], [18, 186, 23, 161],
    [100, 230, 54, 24], [238, 175, 125, 27], [302, 244, 61, 17],
    [165, 285, 44, 55], [308, 289, 83, 66], [235, 350, 62, 12],
    [77, 347, 69, 13], [80, 383, 70, 14], [74, 438, 29, 10], [319, 409, 72, 58],
    [143, 455, 24, 10],
  ];
  const campusObstacles = [
    { x: 218.2, y: 306, w: 2.1, h: 4.4, kind: "van" },
    { x: 114, y: 366.3, w: 4.6, h: 2.1, kind: "van" },
    { x: 357, y: 273.5, w: 2.9, h: 1, kind: "barrier" },
    { x: 329, y: 162.6, w: 1.15, h: 1.15, kind: "cone" },
  ];
  return {
    name: "จุฬาฯ ฝั่งใหญ่", width, height, roadHalf, roads, junctions, roundabouts, shop, entry, gate, dropPoints, parks, ponds,
    buildings: makeBuildings(lots, geometry.isRoad), obstacles: campusObstacles, marketStalls: [],
    treeSpots: [...parkTrees(parks), [169, 459], [187, 461], [169, 439], [187, 439], [187, 428], [169, 424], [187, 403],
      [163, 388], [289, 157], [315, 157], [214, 279], [233, 280], [236, 331], [206, 358],
      [352, 177], [367, 192], [45, 330], [45, 355], [309, 356], [387, 355], [359, 383]],
    landmarks: [
      { ...gate, kind: "road" },
      { x: 210, y: 105, label: "วงเวียนเสาธงชาติ", kind: "tree" },
      { x: 267, y: 370, label: "ถนนไฮโซ", kind: "road" },
      { x: 105, y: 220, label: "ทางตึกขาว", kind: "road" },
    ],
    crossings: [
      { x: 178, y: 416, axis: "x" }, { x: 206, y: 370, axis: "y" }, { x: 222, y: 319, axis: "x" },
      { x: 181, y: 270, axis: "y" }, { x: 166, y: 249, axis: "x" }, { x: 222, y: 190, axis: "x" },
      { x: 257, y: 166, axis: "y" }, { x: 210, y: 77, axis: "x" }, { x: 352, y: 234, axis: "y" },
      { x: 374, y: 251, axis: "x" }, { x: 58, y: 306, axis: "x" },
    ],
    ...geometry,
  };
}

// The village keeps the key "city", which the map picker on the page already uses.
export const worlds = { city: village, campus: chulaCampus() };
