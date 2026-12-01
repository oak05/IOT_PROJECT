import test from "node:test";
import assert from "node:assert/strict";
import { createSpill } from "./spill.js";

const calm = { impact: 0, deceleration: 0, speed: 5 };

test("hitting something at 3 m/s spills, a touch at 1 m/s does not", () => {
  assert.equal(createSpill().update({ ...calm, now: 0, impact: 3 }), "bump");
  assert.equal(createSpill().update({ ...calm, now: 0, impact: 1 }), null);
});

test("braking hard from 12 m/s spills", () => {
  assert.equal(createSpill().update({ now: 0, impact: 0, deceleration: 24, speed: 12 }), "brake");
});

test("easing off from 12 m/s, or stopping hard from 5 m/s, does not spill", () => {
  assert.equal(createSpill().update({ now: 0, impact: 0, deceleration: 6, speed: 12 }), null);
  assert.equal(createSpill().update({ now: 0, impact: 0, deceleration: 24, speed: 5 }), null);
});

test("scraping along a kerb for three seconds spills once, not on every frame", () => {
  const spill = createSpill();
  let spills = 0;
  for (let frame = 0; frame < 180; frame++) {
    if (spill.update({ ...calm, now: frame / 60, impact: 3 })) spills++;
  }
  assert.equal(spills, 1);
});

test("a second hit five seconds after the first spills again", () => {
  const spill = createSpill();
  assert.equal(spill.update({ ...calm, now: 10, impact: 3 }), "bump");
  assert.equal(spill.update({ ...calm, now: 12, impact: 3 }), null);
  assert.equal(spill.update({ ...calm, now: 15, impact: 3 }), "bump");
});

test("starting the course again lets the next hit spill straight away", () => {
  const spill = createSpill();
  spill.update({ ...calm, now: 10, impact: 3 });

  spill.reset();

  assert.equal(spill.update({ ...calm, now: 10.5, impact: 3 }), "bump");
});

test("on a faster car the bar for a hard stop moves up: set to 20 m/s, stopping from 12 m/s no longer spills", () => {
  const stop = { now: 0, impact: 0, deceleration: 24 };
  assert.equal(createSpill().update({ ...stop, speed: 12, brakeSpeed: 20 }), null);
  assert.equal(createSpill().update({ ...stop, speed: 22, brakeSpeed: 20 }), "brake");
});
