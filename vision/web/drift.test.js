import test from "node:test";
import assert from "node:assert/strict";
import { MAX_SLIP, gripLimit, slide, speedKept } from "./drift.js";
import { defaultTuning } from "./tuning.js";

const near = (actual, expected, margin = .01) => assert.ok(Math.abs(actual - expected) <= margin, `${actual} is not within ${margin} of ${expected}`);
const kmh = (value) => value / 3.6;
const degrees = (value) => value * Math.PI / 180;
const G = 9.81;
const withGrip = (grip) => ({ ...defaultTuning(), grip });

// ---- How hard the tyres hold ----

test("the usual tyres hold 1.8 g sideways", () => {
  near(gripLimit(defaultTuning()), 1.8 * G, .01);
});

test("less grip holds less: the slipperiest tyres hold 1 g", () => {
  near(gripLimit(withGrip(10)), 1 * G, .01);
  assert.ok(gripLimit(withGrip(30)) < gripLimit(withGrip(50)));
  assert.ok(gripLimit(withGrip(50)) < gripLimit(withGrip(80)));
});

test("tyres set to full grip never let go", () => {
  assert.equal(gripLimit(withGrip(100)), Infinity);
});

// ---- Sliding ----

const STEP = 1 / 120;

// Holds a turn of `yawRate` rad/s at `speed` m/s for `seconds`, starting from `slip`. Returns the last
// moment, and the widest slide angle on the way.
function hold({ speed, yawRate, seconds, slip = 0, tuning = defaultTuning(), step = STEP }) {
  let now = { slip, yawRate };
  let widest = Math.abs(slip);
  for (let index = 0; index < Math.round(seconds / step); index++) {
    now = slide({ slip: now.slip, speed, yawRate }, tuning, step);
    widest = Math.max(widest, Math.abs(now.slip));
  }
  return { ...now, widest };
}

test("in a turn the tyres can hold, the car goes very nearly where its nose points", () => {
  // 30 km/h at 1.5 rad/s pulls 12.5 m/s² sideways, under the 17.7 the tyres hold.
  const { slip, yawRate, widest } = hold({ speed: kmh(30), yawRate: 1.5, seconds: 2 });
  assert.ok(widest < degrees(5), `slid ${widest} rad`);
  assert.ok(slip > 0, "the nose leads the way the car travels");
  near(yawRate, 1.5, 1e-9);
});

test("asked to turn harder than the tyres hold, the car slides 35 degrees wide and turns only as fast as they can pull it", () => {
  // 60 km/h at 2.6 rad/s would pull 43 m/s². The tyres hold 17.66, which turns the car at 17.66 / 16.67 rad/s.
  const { slip, yawRate } = hold({ speed: kmh(60), yawRate: 2.6, seconds: 3 });
  near(slip, degrees(35), 1e-6);
  near(yawRate, 1.8 * G / kmh(60), .001);
});

test("the slide never opens beyond 35 degrees, however fast, hard or long the turn", () => {
  assert.equal(MAX_SLIP, degrees(35));
  for (const speed of [20, 60, 150, 300]) {
    for (const yawRate of [.5, 1.568, 2.6, 4.2]) {
      for (const step of [1 / 240, 1 / 120, 1 / 20]) {
        const { widest } = hold({ speed: kmh(speed), yawRate, seconds: 6, step });
        assert.ok(widest <= MAX_SLIP + 1e-9, `${speed} km/h at ${yawRate} rad/s opened to ${widest} rad`);
      }
    }
  }
});

test("a left turn slides as a right turn does, mirrored", () => {
  const right = hold({ speed: kmh(80), yawRate: 2.2, seconds: .4 });
  const left = hold({ speed: kmh(80), yawRate: -2.2, seconds: .4 });
  near(left.slip, -right.slip, 1e-12);
  near(left.yawRate, -right.yawRate, 1e-12);
});

test("rolling backwards the car slides as it does rolling forwards", () => {
  const forwards = hold({ speed: kmh(80), yawRate: 2.2, seconds: .4 });
  const backwards = hold({ speed: -kmh(80), yawRate: 2.2, seconds: .4 });
  assert.deepEqual(backwards, forwards);
});

test("a car turning on the spot does not slide", () => {
  const { slip, yawRate } = hold({ speed: 0, yawRate: 1.568, seconds: 1 });
  assert.equal(slip, 0);
  assert.equal(yawRate, 1.568);
});

test("with full grip the car never slides and turns exactly as steered", () => {
  for (const speed of [0, 60, 300]) {
    const { slip, yawRate, widest } = hold({ speed: kmh(speed), yawRate: 2.6, seconds: 2, tuning: withGrip(100) });
    assert.deepEqual([slip, yawRate, widest], [0, 2.6, 0]);
  }
});

test("less grip opens the slide at a lower speed", () => {
  // 30 km/h at 1.568 rad/s pulls 13 m/s²: held by the usual tyres, too much for the slipperiest (9.81).
  const turn = { speed: kmh(30), yawRate: 1.568, seconds: 3 };
  assert.ok(hold(turn).widest < degrees(5));
  near(hold({ ...turn, tuning: withGrip(10) }).slip, degrees(35), 1e-6);
});

test("once the steering is let go the car straightens by itself, within a second at 60 km/h, without swinging the other way", () => {
  let now = { slip: degrees(35) };
  let last = now.slip;
  for (let index = 0; index < 120; index++) {
    now = slide({ slip: now.slip, speed: kmh(60), yawRate: 0 }, defaultTuning(), STEP);
    assert.ok(now.slip >= 0 && now.slip <= last, `step ${index}: ${last} became ${now.slip}`);
    assert.equal(now.yawRate, 0);
    last = now.slip;
  }
  assert.ok(now.slip < degrees(.5), `still ${now.slip} rad wide`);
});

test("steering the other way closes the slide sooner", () => {
  const coasting = hold({ speed: kmh(60), yawRate: 0, seconds: .2, slip: degrees(35) });
  const countered = hold({ speed: kmh(60), yawRate: -1, seconds: .2, slip: degrees(35) });
  assert.ok(countered.slip < coasting.slip);
});

test("a long frame gives nearly the same slide as the same time in short steps", () => {
  for (const [speed, yawRate] of [[30, 1.5], [60, 2.6], [120, 2.6]]) {
    const fine = hold({ speed: kmh(speed), yawRate, seconds: .25, step: 1 / 240 });
    const coarse = hold({ speed: kmh(speed), yawRate, seconds: .25, step: 1 / 20 });
    near(coarse.slip, fine.slip, degrees(2));
  }
});

// ---- Speed lost in a slide ----

test("a car that is not sliding keeps all its speed, and one sliding its widest keeps 85%", () => {
  assert.equal(speedKept(0), 1);
  near(speedKept(MAX_SLIP), .85, 1e-9);
  near(speedKept(-MAX_SLIP), .85, 1e-9);
});

test("a small slide costs next to nothing: half the widest angle loses a quarter of what the widest does", () => {
  near(speedKept(MAX_SLIP / 2), 1 - .15 / 4, 1e-9);
  assert.ok(speedKept(degrees(4)) > .997);
});
