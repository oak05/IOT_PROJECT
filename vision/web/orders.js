// Delivery orders for the simulator page: which house wants food now and when it counts as delivered.
// Nothing here touches the page or the broker, so the rules can be exercised outside a browser.

// How close the car has to come to a drop point, in metres. Driving through is enough.
export const DELIVERY_RADIUS = 2.15;

// What the shop cooks. Each order asks for one of these.
export const MENU = [
  "แกงเขียวหวานไก่", "พะแนงหมู", "ไข่พะโล้", "แกงส้มชะอมกุ้ง",
  "กะเพราหมูสับ", "มัสมั่นไก่", "ต้มจืดเต้าหู้", "ผัดพริกแกงถั่วฝักยาว",
];

export function createOrders({ dropPoints, menu, random = Math.random }) {
  const pick = (list) => list[Math.min(list.length - 1, Math.floor(random() * list.length))];

  // The same house never orders twice in a row, unless it is the only house on the map.
  function nextOrder(number, served) {
    const others = dropPoints.filter((point) => point !== served);
    const point = pick(others.length ? others : dropPoints);
    return { number, point, dish: pick(menu), bags: 1 + Math.min(2, Math.floor(random() * 3)) };
  }

  const LOG_LENGTH = 3;
  const reaches = ({ point }, x, y) => Math.hypot(point.x - x, point.y - y) < DELIVERY_RADIUS;
  let approached;
  // When the clock of the current order started, or null while the car has not set off yet.
  let startedAt;

  const orders = {
    // Back at the shop: the count, the log and the clock start again.
    reset() {
      approached = false;
      startedAt = null;
      orders.current = nextOrder(1);
      orders.delivered = 0;
      // The latest receipts, newest first.
      orders.log = [];
    },

    // Seconds the current order has been running at time `now`.
    elapsed(now) {
      return startedAt === null ? 0 : now - startedAt;
    },

    // Call with the car's position after every move. `now` is in seconds and `moved` says whether the
    // car has left the shop yet. Returns the receipt of an order delivered by this move, or null.
    update({ x, y, now, moved }) {
      if (startedAt === null && moved) startedAt = now;
      const order = orders.current;
      const inside = reaches(order, x, y);
      // An order only counts once the car has been away from its drop point, so one that appears
      // under the car is not delivered on the spot.
      if (!inside) approached = true;
      if (!inside || !approached) return null;
      const receipt = { number: order.number, point: order.point, dish: order.dish, bags: order.bags, seconds: orders.elapsed(now) };
      startedAt = now;
      orders.delivered++;
      orders.log = [receipt, ...orders.log].slice(0, LOG_LENGTH);
      orders.current = nextOrder(order.number + 1, order.point);
      approached = !reaches(orders.current, x, y);
      return receipt;
    },
  };
  orders.reset();
  return orders;
}
