import test from "node:test";
import assert from "node:assert/strict";
import { cleanTuning, defaultTuning, readTuning, targetSpeed, turnRate, wheelAngleLimit } from "./tuning.js";

const near = (actual, expected, margin = .01) => assert.ok(Math.abs(actual - expected) <= margin, `${actual} is not within ${margin} of ${expected}`);
const kmh = (value) => value / 3.6;

// ---- Settings kept in the browser ----

test("nothing stored yet gives the defaults", () => {
  assert.deepEqual(readTuning(null), {
    topSpeed: 150, acceleration: 14, steering: 100, turnSlow: 0, grip: 50, kerbBrake: false, pedestrians: true,
  });
});

test("stored settings come back as they were saved", () => {
  const saved = { topSpeed: 220, acceleration: 20, steering: 130, turnSlow: 30, grip: 85, kerbBrake: true, pedestrians: false };
  assert.deepEqual(readTuning(JSON.stringify(saved)), saved);
});

test("settings saved before the tyres could slide come back with the usual grip", () => {
  const saved = { topSpeed: 220, acceleration: 20, steering: 130, turnSlow: 30, kerbBrake: true, pedestrians: false };
  assert.deepEqual(readTuning(JSON.stringify(saved)), { ...saved, grip: 50 });
});

test("grip stays between the slipperiest tyres and full grip", () => {
  assert.equal(readTuning(JSON.stringify({ grip: 0 })).grip, 10);
  assert.equal(readTuning(JSON.stringify({ grip: 400 })).grip, 100);
});

test("text that is not JSON, or JSON that is not an object, gives the defaults", () => {
  for (const stored of ["{topSpeed", "", "null", "42", "[200]", "\"fast\""]) {
    assert.deepEqual(readTuning(stored), defaultTuning(), `stored: ${stored}`);
  }
});

test("a number outside its range is pulled back to the nearest end", () => {
  const read = readTuning(JSON.stringify({ topSpeed: 9000, acceleration: 1, steering: -5, turnSlow: 100 }));
  assert.deepEqual([read.topSpeed, read.acceleration, read.steering, read.turnSlow], [300, 6, 60, 60]);
});

test("a value of the wrong kind falls back to its default and leaves the others alone", () => {
  const read = readTuning(JSON.stringify({ topSpeed: "fast", acceleration: null, steering: 120, kerbBrake: "yes", pedestrians: 0 }));
  assert.deepEqual(read, { ...defaultTuning(), steering: 120 });
});

test("a number that is not finite falls back to its default", () => {
  // JSON cannot hold NaN or Infinity, so these can only arrive from the page itself.
  assert.deepEqual(cleanTuning({ topSpeed: NaN, acceleration: Infinity }), defaultTuning());
});

test("settings this version does not know are dropped", () => {
  assert.deepEqual(readTuning(JSON.stringify({ topSpeed: 200, nitro: true })), { ...defaultTuning(), topSpeed: 200 });
});

// ---- From a command to the speed the car aims for ----

test("a full forward command aims for the top speed, the usual 40% command for 40% of it", () => {
  const tuning = { ...defaultTuning(), topSpeed: 150 };
  near(targetSpeed({ v: 1, steer: 0, vehicle: "tuktuk" }, tuning), kmh(150));
  near(targetSpeed({ v: .4, steer: 0, vehicle: "tuktuk" }, tuning), kmh(60));
});

test("reverse is slower than forward: a full reverse command reaches about three quarters of the top speed", () => {
  const tuning = { ...defaultTuning(), topSpeed: 148 };
  // The old limits were 18.5 m/s forward and 14 m/s in reverse; 148 km/h keeps that share at 112 km/h.
  near(targetSpeed({ v: -1, steer: 0, vehicle: "tuktuk" }, tuning), -kmh(112));
});

test("with no slowing in turns, a saleng at full steer keeps the speed it had on the straight", () => {
  const tuning = { ...defaultTuning(), topSpeed: 150, turnSlow: 0 };
  // The controller sends a saleng 40% of its speed at full steer (0.40 becomes 0.16) and 85% at half steer.
  near(targetSpeed({ v: .16, steer: 1, vehicle: "tuktuk" }, tuning), kmh(60));
  near(targetSpeed({ v: .16, steer: -1, vehicle: "tuktuk" }, tuning), kmh(60));
  near(targetSpeed({ v: .34, steer: .5, vehicle: "tuktuk" }, tuning), kmh(60));
});

test("slowing in turns set to 60% drives a saleng exactly as the command says", () => {
  const tuning = { ...defaultTuning(), topSpeed: 150, turnSlow: 60 };
  near(targetSpeed({ v: .16, steer: 1, vehicle: "tuktuk" }, tuning), kmh(24));
});

test("slowing in turns set to 30% takes 30% off at full steer and a quarter of that at half steer", () => {
  const tuning = { ...defaultTuning(), topSpeed: 150, turnSlow: 30 };
  near(targetSpeed({ v: .16, steer: 1, vehicle: "tuktuk" }, tuning), kmh(42));
  near(targetSpeed({ v: .34, steer: .5, vehicle: "tuktuk" }, tuning), kmh(55.5));
});

test("a saleng told to turn on the spot stays on the spot", () => {
  assert.equal(targetSpeed({ v: 0, steer: 1, vehicle: "tuktuk" }, defaultTuning()), 0);
});

test("the four-wheeled car's command is not slowed by the controller, so nothing is added back", () => {
  near(targetSpeed({ v: .4, steer: 1, vehicle: "car" }, { ...defaultTuning(), topSpeed: 150, turnSlow: 0 }), kmh(60));
  near(targetSpeed({ v: .4, steer: 1, vehicle: "car" }, { ...defaultTuning(), topSpeed: 150, turnSlow: 30 }), kmh(42));
});

test("a steer value beyond full counts as full steer", () => {
  const tuning = { ...defaultTuning(), topSpeed: 150 };
  near(targetSpeed({ v: .16, steer: 3, vehicle: "tuktuk" }, tuning), kmh(60));
});

// ---- How fast the car turns ----

test("standing still, a saleng at full steer turns on the spot as before, a quarter turn a second", () => {
  // 1.38 m/s at each rear wheel, 1.76 m apart: 2 * 1.38 / 1.76 = 1.568 rad/s.
  near(turnRate(0, defaultTuning()), 1.568, .001);
  near(turnRate(kmh(25), defaultTuning()), 1.568, .001);
});

test("at 40 km/h the full-steer turning circle is 6 m across its radius, and at 60 km/h it has only grown to 6.4 m", () => {
  const radius = (speed) => kmh(speed) / turnRate(kmh(speed), defaultTuning());
  near(radius(40), 6, .01);
  near(radius(60), 6.41, .01);
});

// This is the steering alone. Whether the tyres hold the car on that circle is tested in motion.test.js.
test("at 100 km/h the steering still turns a car in the middle of the narrowest road tightly enough for a right-angle turn into the middle of the next", () => {
  // Campus roads are 5.5 m to each side and the car is about 1 m to each side. The widest arc that
  // stays on the road from centre line to centre line has a radius of 4.5 / (1 - sin 45) = 15.4 m.
  const radius = kmh(100) / turnRate(kmh(100), defaultTuning());
  assert.ok(radius < 15.4, `turning circle of ${radius.toFixed(1)} m`);
});

test("the turn rate does not depend on which way the car is rolling", () => {
  assert.equal(turnRate(-kmh(80), defaultTuning()), turnRate(kmh(80), defaultTuning()));
});

test("sharper steering turns faster at every speed, softer steering slower", () => {
  for (const speed of [0, 30, 60, 120]) {
    const usual = turnRate(kmh(speed), defaultTuning());
    near(turnRate(kmh(speed), { ...defaultTuning(), steering: 150 }), usual * 1.5, .001);
    near(turnRate(kmh(speed), { ...defaultTuning(), steering: 60 }), usual * .6, .001);
  }
});

test("the four-wheeled car keeps its full 31 degrees of wheel angle at parking speed", () => {
  near(wheelAngleLimit(0, defaultTuning()), 31 * Math.PI / 180, .001);
  near(wheelAngleLimit(kmh(20), defaultTuning()), 31 * Math.PI / 180, .001);
});

test("at speed the four-wheeled car's wheels turn less, so it turns no faster than the saleng", () => {
  const wheelbase = 2.14;
  for (const speed of [60, 100, 200]) {
    const angle = wheelAngleLimit(kmh(speed), defaultTuning());
    const rate = kmh(speed) * Math.tan(angle) / wheelbase;
    near(rate, turnRate(kmh(speed), defaultTuning()), .001);
  }
});
