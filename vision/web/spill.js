// Decides when the curry in the hanging bags spills. It only sets off an effect on the page:
// a spill changes nothing about the order or the delivery.

// Speed lost against a kerb or an obstacle in one hit, in m/s.
const BUMP_SPEED = 2.5;
// Braking counts as hard above this rate (m/s²), and only when the car was travelling this fast (m/s).
// An ordinary stop from keyboard speed stays below it.
const HARD_BRAKE = 16;
const HARD_BRAKE_SPEED = 9;
// Seconds before another spill can follow, so scraping along a kerb is one spill and not one per frame.
const REST = 4;

export function createSpill() {
  let last = -Infinity;
  return {
    reset() {
      last = -Infinity;
    },

    // Call once per frame with the time `now` in seconds. `impact` is the speed lost against something
    // this frame, `deceleration` how fast the car is slowing and `speed` how fast it was going.
    // `brakeSpeed` moves the speed from which braking counts as hard, for a car with a higher top speed.
    // Returns what caused a spill ("bump" or "brake"), or null.
    update({ now, impact, deceleration, speed, brakeSpeed = HARD_BRAKE_SPEED }) {
      const cause = impact >= BUMP_SPEED ? "bump"
        : deceleration >= HARD_BRAKE && speed >= brakeSpeed ? "brake" : null;
      if (!cause || now - last < REST) return null;
      last = now;
      return cause;
    },
  };
}
