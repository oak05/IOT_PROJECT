import test from "node:test";
import assert from "node:assert/strict";
import { CarBody } from "./motion.js";
import { defaultTuning } from "./tuning.js";
import { worlds } from "./world.js";

const near = (actual, expected, margin = .01) => assert.ok(Math.abs(actual - expected) <= margin, `${actual} is not within ${margin} of ${expected}`);
const kmh = (value) => value / 3.6;
const STEP = 1 / 120;
const EAST = Math.PI / 2;
const SOUTH = Math.PI;

// A lot with no kerbs and nothing parked on it, to measure how the car moves when nothing is in its way.
const openLot = {
  obstacles: [], crossings: [],
  isRoad: () => true,
  nearestRoad: (x, y) => [x, y, 0],
  settle: (x, y) => ({ x, y, pushX: 0, pushY: 0, wedged: false, kind: "", nx: 0, ny: 0 }),
};

function carOn(world, { x = 0, y = 0, heading = 0, speed = 0, vehicle = "tuktuk", tuning = {} } = {}) {
  const body = new CarBody();
  body.world = world;
  body.tuning = { ...defaultTuning(), pedestrians: false, ...tuning };
  body.setVehicle(vehicle);
  Object.assign(body, { x, y, heading, speed });
  return body;
}

// What a hand on the wheel sends a saleng: 40% of the top speed, and 40% of that at full steer.
const salengCommand = (steer, pace = .40) => ({ v: pace * (1 - .6 * steer ** 2), steer });

// Drives for `seconds`. `command(body, time)` gives { v, steer } for the next moment, and `watch(body)`
// is called after each one.
function drive(body, seconds, command, watch = () => {}) {
  body.elapsed ??= 0;
  for (let index = 0; index < Math.round(seconds / STEP); index++) {
    const { v, steer } = command(body, body.elapsed);
    const now = body.elapsed * 1000;
    body.setControl(v, steer, now);
    body.advance(now, STEP);
    body.elapsed += STEP;
    watch(body);
  }
}

// ---- The car as it drove before it could slide ----

// These numbers were taken from the car before sliding was added. With the tyres set to grip fully,
// it must still drive the same way.
const fullGrip = { grip: 100 };

test("with full grip a saleng on open ground reaches 60 km/h and holds its 6.4 m circle at full steer", () => {
  const body = carOn(openLot, { tuning: fullGrip });
  drive(body, 3, () => salengCommand(0));
  near(body.speed, kmh(60), .01);
  near(body.y, -40.052, .001);
  drive(body, 2, () => salengCommand(1));
  near(body.speed, kmh(60), .01);
  near(body.yawRate, 2.6, .001);
  near(body.x, 4.203, .001);
  near(body.y, -34.72, .001);
  near(body.heading, 4.9112, .0001);
});

test("with full grip the four-wheeled car follows the same command along its own curve", () => {
  const body = carOn(openLot, { vehicle: "car", tuning: fullGrip });
  drive(body, 3, () => ({ v: .4, steer: 0 }));
  drive(body, 2, () => ({ v: .4, steer: -1 }));
  near(body.x, -4.219, .001);
  near(body.y, -34.714, .001);
  near(body.heading, -4.9116, .0001);
});

test("with full grip a saleng that runs into the kerb on a campus road scrapes along it as before", () => {
  // Heading east on ถนนหน้าตึก, then full steer to the right, straight into the south kerb.
  const body = carOn(worlds.campus, { x: 120, y: 166, heading: EAST, tuning: fullGrip });
  let touched = false;
  drive(body, 1.5, () => salengCommand(0));
  drive(body, 1.5, () => salengCommand(1), () => { touched ||= body.touching; });
  assert.ok(touched, "the car never reached the kerb");
  near(body.x, 141.241, .001);
  near(body.y, 169.448, .001);
  near(body.heading, 3.7372, .0001);
  near(body.speed, 2.217, .001);
});

// ---- Sliding in a turn ----

const G = 9.81;
// The rear axle sits 1.10 m behind the middle of the car, and it is the rear that slides.
const rearAxle = ({ x, y, heading }) => [x - Math.sin(heading) * 1.10, y + Math.cos(heading) * 1.10];

// Radius of the circle through three points.
function circleRadius([ax, ay], [bx, by], [cx, cy]) {
  const a = Math.hypot(bx - cx, by - cy);
  const b = Math.hypot(ax - cx, ay - cy);
  const c = Math.hypot(ax - bx, ay - by);
  return a * b * c / (2 * Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)));
}

test("at 60 km/h and full steer a saleng slides 35 degrees wide, gives up 15% of its speed and runs the circle its tyres can hold", () => {
  const body = carOn(openLot);
  drive(body, 3, () => salengCommand(0));
  drive(body, 3, () => salengCommand(1));
  near(body.slip, 35 * Math.PI / 180, .001);
  near(body.speed, kmh(60) * .85, .05);
  const points = [];
  drive(body, .6, () => salengCommand(1), () => points.push(rearAxle(body)));
  // Tyres that hold 1.8 g turn a car at 51 km/h on a circle of 14.17² / 17.66 = 11.4 m.
  near(circleRadius(points[0], points[35], points[71]), kmh(51) ** 2 / (1.8 * G), .15);
});

test("the sliding car travels where its tyres take it, not where its nose points", () => {
  const body = carOn(openLot);
  drive(body, 3, () => salengCommand(0));
  drive(body, 1.5, () => salengCommand(1));
  const [fromX, fromY] = rearAxle(body);
  drive(body, STEP, () => salengCommand(1));
  const [toX, toY] = rearAxle(body);
  // Compass bearing of the step just taken: 0 is north, a quarter turn is east.
  const travel = Math.atan2(toX - fromX, -(toY - fromY));
  const behind = Math.atan2(Math.sin(body.heading - travel), Math.cos(body.heading - travel));
  near(behind, 35 * Math.PI / 180, .01);
});

test("let go of the steering and the car straightens: within a second it travels where its nose points again", () => {
  const body = carOn(openLot);
  drive(body, 3, () => salengCommand(0));
  drive(body, 1, () => salengCommand(1));
  drive(body, 1, () => salengCommand(0));
  near(body.slip, 0, .01);
  const heading = body.heading;
  const [fromX, fromY] = rearAxle(body);
  drive(body, .5, () => salengCommand(0));
  const [toX, toY] = rearAxle(body);
  near(body.heading, heading, .001);
  near(Math.atan2(toX - fromX, -(toY - fromY)), Math.atan2(Math.sin(heading), Math.cos(heading)), .01);
  near(body.speed, kmh(60), .1);
});

test("the four-wheeled car slides by the same rule", () => {
  const body = carOn(openLot, { vehicle: "car" });
  drive(body, 3, () => ({ v: .4, steer: 0 }));
  drive(body, 3, () => ({ v: .4, steer: -1 }));
  near(body.slip, -35 * Math.PI / 180, .001);
  near(body.speed, kmh(60) * .85, .05);
});

test("a slide never slows the car hard enough to count as hard braking, which would spill the curry", () => {
  // spill.js counts braking as hard from 16 m/s².
  for (const pace of [.40, .60, 1]) {
    const body = carOn(openLot);
    drive(body, 4, () => salengCommand(0, pace));
    let hardest = 0;
    let before = body.speed;
    drive(body, 3, () => salengCommand(1, pace), () => {
      hardest = Math.max(hardest, (before - body.speed) / STEP);
      before = body.speed;
    });
    assert.ok(hardest < 8, `slowed at ${hardest.toFixed(1)} m/s² from a command of ${pace}`);
  }
});

test("a saleng turning on the spot, and one reversing at its usual pace, do not slide", () => {
  const spinning = carOn(openLot);
  drive(spinning, 1, () => ({ v: 0, steer: 1 }));
  assert.equal(spinning.slip, 0);
  near(spinning.yawRate, 1.568, .001);
  const reversing = carOn(openLot);
  let widest = 0;
  drive(reversing, 3, () => ({ v: -.25 * .4, steer: 1 }), () => { widest = Math.max(widest, Math.abs(reversing.slip)); });
  assert.ok(widest < 5 * Math.PI / 180, `slid ${widest} rad`);
});

// ---- Corners on the map ----

// Drives east along ถนนหน้าตึก on the campus at `pace` and turns right into the road going south at
// x = 222, starting the turn `early` metres before the middle of the junction. The driver holds full
// steer until the nose points down the new road, then straightens. Campus roads are the narrowest:
// 5.5 m from the middle to each kerb.
function turnIntoSideRoad(pace, early, tuning = {}) {
  const body = carOn(worlds.campus, { x: 175, y: 166, heading: EAST, tuning });
  let touched = false;
  const watch = () => { touched ||= body.touching; };
  drive(body, 6, () => (body.x < 222 - early ? salengCommand(0, pace)
    : salengCommand(Math.max(-1, Math.min(1, 4 * (SOUTH - body.heading))), pace)), watch);
  return { body, touched };
}

test("at the usual 60 km/h a saleng still turns into the narrowest side road without touching a kerb", () => {
  const clean = [];
  for (let early = 2; early <= 24; early += .5) {
    const { body, touched } = turnIntoSideRoad(.40, early);
    if (!touched && body.y > 200 && Math.abs(body.x - 222) < 4.5 && Math.abs(body.heading - SOUTH) < .05) clean.push(early);
  }
  // Room for error: the turn may start anywhere along at least 3 m of road.
  assert.ok(clean.length >= 7, `clean turns started ${clean.join(", ") || "nowhere"} m before the junction`);
});

test("sliding into a kerb does not trap the car: it scrapes along and drives on", () => {
  // Top speed with the shift key, full steer far too late for the corner.
  const body = carOn(worlds.campus, { x: 160, y: 166, heading: EAST });
  let touched = false;
  drive(body, 5, () => (body.x < 215 ? salengCommand(0, .60) : salengCommand(1, .60)), () => { touched ||= body.touching; });
  assert.ok(touched, "the car never reached a kerb");
  const from = body.distance;
  drive(body, 3, () => salengCommand(0, .40));
  for (const value of [body.x, body.y, body.heading, body.speed, body.slip]) assert.ok(Number.isFinite(value));
  assert.ok(worlds.campus.isRoad(body.x, body.y), `left the road at ${body.x}, ${body.y}`);
  assert.ok(body.distance - from > 20, `drove only ${(body.distance - from).toFixed(1)} m in 3 s`);
  assert.ok(Math.abs(body.slip) <= 35 * Math.PI / 180 + 1e-9);
});
