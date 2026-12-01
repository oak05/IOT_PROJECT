import test from "node:test";
import assert from "node:assert/strict";
import { worlds } from "./world.js";

const MIN_POINTS = 6;
// Far enough apart that a new order never starts within reach of the car that just delivered.
const MIN_SPACING = 25;
const CROSSING_CLEARANCE = 6;
const sides = { N: [0, -1], S: [0, 1], W: [-1, 0], E: [1, 0] };

// Every road spot the car can reach from the shop, as "x,y" keys on a 1 m grid.
function reachableFrom({ shop, isRoad, width, height }) {
  const key = (x, y) => x + "," + y;
  const seen = new Set([key(Math.round(shop.x), Math.round(shop.y))]);
  const queue = [[Math.round(shop.x), Math.round(shop.y)]];
  while (queue.length) {
    const [x, y] = queue.pop();
    for (const [dx, dy] of Object.values(sides)) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx > width || ny > height || seen.has(key(nx, ny)) || !isRoad(nx, ny)) continue;
      seen.add(key(nx, ny));
      queue.push([nx, ny]);
    }
  }
  return seen;
}

// What is wrong with a map's drop points, one line per fault. An empty list means the map is fine.
function problemsWith(world) {
  const { shop, dropPoints = [], crossings, obstacles, isRoad, settle, roadHalf } = world;
  const problems = [];
  if (dropPoints.length < MIN_POINTS) problems.push(`only ${dropPoints.length} drop points`);
  const names = dropPoints.map((point) => point.name);
  for (const name of new Set(names)) {
    if (names.filter((other) => other === name).length > 1) problems.push(`${name}: name used twice`);
  }
  const reachable = reachableFrom(world);
  dropPoints.forEach((point, index) => {
    const { name, x, y, house } = point;
    // The car has to fit on the spot whichever way it faces, clear of kerbs and parked things.
    const fits = isRoad(x, y) && [0, Math.PI / 2].every((heading) => !settle(x, y, heading, obstacles).kind);
    if (!fits) problems.push(`${name}: the car does not fit there`);
    else if (!reachable.has(Math.round(x) + "," + Math.round(y))) problems.push(`${name}: no road from the shop`);
    if (Math.hypot(shop.x - x, shop.y - y) < MIN_SPACING) problems.push(`${name}: too close to the shop`);
    for (const other of dropPoints.slice(index + 1)) {
      if (Math.hypot(other.x - x, other.y - y) < MIN_SPACING) problems.push(`${name}: too close to ${other.name}`);
    }
    if (crossings.some((crossing) => Math.hypot(crossing.x - x, crossing.y - y) < CROSSING_CLEARANCE)) {
      problems.push(`${name}: on a pedestrian crossing`);
    }
    // The house stands beside the road: leaving the point toward it, the road ends within one road width.
    const [dx, dy] = sides[house] ?? [0, 0];
    const steps = Array.from({ length: Math.ceil(roadHalf * 2) + 4 }, (_, step) => isRoad(x + dx * step, y + dy * step));
    const kerb = steps.indexOf(false);
    if (!sides[house] || kerb < 0 || kerb > roadHalf * 2 || steps.slice(kerb, kerb + 4).some(Boolean)) {
      problems.push(`${name}: no room for a house on side ${house}`);
    }
  });
  return problems;
}

for (const [key, world] of Object.entries(worlds)) {
  test(`every drop point on the ${key} map can be driven to and served`, () => {
    assert.deepEqual(problemsWith(world), []);
  });
}

// The checks above are only worth something if they catch a bad map, so each fault is tried on a copy.
const village = worlds.city;
const withPoints = (change) => ({ ...village, dropPoints: change(village.dropPoints ?? []) });
const moved = (index, place) => (points) => points.map((point, at) => at === index ? { ...point, ...place } : point);

test("a map with five drop points is reported", () => {
  assert.deepEqual(problemsWith(withPoints((points) => points.slice(0, 5))), ["only 5 drop points"]);
});

test("a drop point in the middle of a field is reported", () => {
  const first = village.dropPoints[0].name;
  assert.ok(problemsWith(withPoints(moved(0, { x: 55, y: 120 }))).includes(`${first}: the car does not fit there`));
});

test("a drop point hard against the kerb is reported", () => {
  // The road along y = 24 ends at y = 31.5; half a metre from the kerb the car body overlaps it.
  const first = village.dropPoints[0].name;
  assert.ok(problemsWith(withPoints(moved(0, { x: 60, y: 31 }))).includes(`${first}: the car does not fit there`));
});

test("two houses sharing a name are reported", () => {
  const first = village.dropPoints[0].name;
  assert.ok(problemsWith(withPoints(moved(1, { name: first }))).includes(`${first}: name used twice`));
});

test("two drop points 10 m apart are reported", () => {
  const [first, second] = village.dropPoints;
  const problems = problemsWith(withPoints(moved(1, { x: first.x + 10, y: first.y })));
  assert.ok(problems.includes(`${first.name}: too close to ${second.name}`));
});

test("a drop point on a pedestrian crossing is reported", () => {
  const first = village.dropPoints[0].name;
  const { x, y } = village.crossings[0];
  assert.ok(problemsWith(withPoints(moved(0, { x, y }))).includes(`${first}: on a pedestrian crossing`));
});

test("a drop point whose house would stand on the road is reported", () => {
  // Point 0 sits on the road along y = 24; to its east and west there is only more road.
  const first = village.dropPoints[0].name;
  assert.ok(problemsWith(withPoints(moved(0, { house: "E" }))).includes(`${first}: no room for a house on side E`));
});

test("a drop point on a road cut off from the shop is reported", () => {
  // Two separate strips of road; the shop is on the first and the house on the second.
  const strip = (x, y) => y >= 0 && y <= 10 && ((x >= 0 && x <= 40) || (x >= 60 && x <= 100));
  const island = {
    width: 100, height: 10, roadHalf: 5, shop: { x: 5, y: 5 }, crossings: [], obstacles: [],
    isRoad: strip, settle: () => ({ kind: "" }),
    dropPoints: [{ name: "บ้านบนเกาะ", x: 80, y: 5, house: "N" }],
  };
  assert.ok(problemsWith(island).includes("บ้านบนเกาะ: no road from the shop"));
});
