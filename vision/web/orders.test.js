import test from "node:test";
import assert from "node:assert/strict";
import { createOrders } from "./orders.js";

const houses = [
  { name: "บ้านป้าศรี", x: 0, y: 0 },
  { name: "บ้านตาชม", x: 100, y: 0 },
  { name: "บ้านครูนิด", x: 0, y: 100 },
];
const menu = ["แกงเขียวหวานไก่", "พะแนงหมู"];
const away = { x: 50, y: 50 };

// A repeatable stand-in for Math.random that walks through the given values.
function sequence(...values) {
  let at = 0;
  return () => values[at++ % values.length];
}

test("the first order asks for a dish from the menu at one of the houses", () => {
  const orders = createOrders({ dropPoints: houses, menu, random: sequence(.5) });
  const { number, point, dish, bags } = orders.current;
  assert.equal(number, 1);
  assert.ok(houses.includes(point));
  assert.ok(menu.includes(dish));
  assert.ok(Number.isInteger(bags) && bags >= 1 && bags <= 3);
  assert.equal(orders.delivered, 0);
});

test("driving to within 2.15 m of the drop point delivers the order and brings the next one", () => {
  const orders = createOrders({ dropPoints: houses, menu, random: sequence(.5) });
  const first = orders.current;
  assert.equal(orders.update({ ...away, now: 0, moved: true }), null);

  const receipt = orders.update({ x: first.point.x + 2.14, y: first.point.y, now: 10, moved: true });

  assert.equal(receipt.number, 1);
  assert.equal(receipt.point, first.point);
  assert.equal(receipt.dish, first.dish);
  assert.equal(orders.delivered, 1);
  assert.equal(orders.current.number, 2);
});

test("passing 2.2 m from the drop point delivers nothing", () => {
  const orders = createOrders({ dropPoints: houses, menu, random: sequence(.5) });
  const { point } = orders.current;
  orders.update({ ...away, now: 0, moved: true });

  assert.equal(orders.update({ x: point.x, y: point.y + 2.2, now: 10, moved: true }), null);
  assert.equal(orders.delivered, 0);
  assert.equal(orders.current.number, 1);
});

test("the next order is never for the house that was just served", () => {
  // Values chosen to land on every house, including the ends of the range.
  for (const value of [0, .2, .34, .5, .67, .9, .999999]) {
    const orders = createOrders({ dropPoints: houses, menu, random: sequence(value) });
    for (let served = 0; served < 6; served++) {
      const { point } = orders.current;
      orders.update({ ...away, now: served, moved: true });
      orders.update({ x: point.x, y: point.y, now: served + .5, moved: true });
      assert.notEqual(orders.current.point, point);
      assert.ok(houses.includes(orders.current.point));
    }
    assert.equal(orders.delivered, 6);
  }
});

test("a car that stays on the drop point is not served a second time", () => {
  const onlyHouse = [houses[0]];
  const orders = createOrders({ dropPoints: onlyHouse, menu, random: sequence(.5) });
  orders.update({ ...away, now: 0, moved: true });
  assert.ok(orders.update({ x: 0, y: 0, now: 1, moved: true }));

  // The next order is for the same house, the only one there is. Standing still must not deliver it.
  for (let frame = 0; frame < 120; frame++) {
    assert.equal(orders.update({ x: 0, y: 0, now: 1 + frame / 60, moved: true }), null);
  }
  assert.equal(orders.delivered, 1);

  // Leaving and coming back does.
  orders.update({ ...away, now: 5, moved: true });
  assert.ok(orders.update({ x: 0, y: 0, now: 9, moved: true }));
  assert.equal(orders.delivered, 2);
});

test("an order that appears under the car waits for the car to leave and come back", () => {
  const orders = createOrders({ dropPoints: [houses[0]], menu, random: sequence(.5) });

  assert.equal(orders.update({ x: 0, y: 0, now: 0, moved: false }), null);
  assert.equal(orders.update({ x: 1, y: 0, now: 1, moved: true }), null);
  assert.equal(orders.delivered, 0);
});

test("the first order is timed from the moment the car first moves", () => {
  const orders = createOrders({ dropPoints: houses, menu, random: sequence(.5) });
  const { point } = orders.current;
  // Parked at the shop for 30 s before setting off.
  orders.update({ ...away, now: 0, moved: false });
  orders.update({ ...away, now: 30, moved: false });
  assert.equal(orders.elapsed(30), 0);
  orders.update({ ...away, now: 31, moved: true });
  assert.equal(orders.elapsed(36), 5);

  const receipt = orders.update({ x: point.x, y: point.y, now: 43, moved: true });

  assert.equal(receipt.seconds, 12);
});

test("each later order is timed from the delivery before it", () => {
  const orders = createOrders({ dropPoints: houses, menu, random: sequence(.5) });
  const first = orders.current.point;
  orders.update({ ...away, now: 0, moved: true });
  orders.update({ x: first.x, y: first.y, now: 20, moved: true });
  const second = orders.current.point;
  assert.equal(orders.elapsed(27), 7);

  const receipt = orders.update({ x: second.x, y: second.y, now: 65, moved: true });

  assert.equal(receipt.seconds, 45);
});

test("the log keeps the three latest receipts, newest first", () => {
  const orders = createOrders({ dropPoints: houses, menu, random: sequence(.1, .7, .4) });
  assert.deepEqual(orders.log, []);
  for (let served = 1; served <= 4; served++) {
    const { point } = orders.current;
    orders.update({ ...away, now: served * 10, moved: true });
    orders.update({ x: point.x, y: point.y, now: served * 10 + 5, moved: true });
  }

  assert.deepEqual(orders.log.map((receipt) => receipt.number), [4, 3, 2]);
});

test("starting the course again clears the count, the log and the clock", () => {
  const orders = createOrders({ dropPoints: houses, menu, random: sequence(.5) });
  const { point } = orders.current;
  orders.update({ ...away, now: 0, moved: true });
  orders.update({ x: point.x, y: point.y, now: 8, moved: true });

  orders.reset();

  assert.equal(orders.delivered, 0);
  assert.equal(orders.current.number, 1);
  assert.deepEqual(orders.log, []);
  assert.equal(orders.elapsed(50), 0);
  // The car is back at the shop and has not moved yet.
  assert.equal(orders.update({ ...away, now: 60, moved: false }), null);
  assert.equal(orders.elapsed(70), 0);
});
