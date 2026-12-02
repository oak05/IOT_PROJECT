// How the simulated car slides in a turn. The nose turns as the steering says, but the tyres can only
// pull the car sideways so hard: asked for more, the car keeps travelling wide of where its nose points.

const GRAVITY = 9.81;
// Sideways pull the tyres hold at the usual grip setting of 50%, in m/s².
const USUAL_GRIP = 1.8 * GRAVITY;

// The hardest sideways pull the tyres hold, in m/s². It doubles each time the distance left to full
// grip halves, and at 100% the tyres never let go.
export function gripLimit(tuning) {
  return USUAL_GRIP * 50 / (100 - tuning.grip);
}

// The widest the slide opens: the angle between where the nose points and where the car travels.
// Past it the nose cannot get further ahead, so the car never spins round.
export const MAX_SLIP = 35 * Math.PI / 180;
// Slide angle at which the tyres pull their hardest, in radians. Below it they pull in proportion,
// so a turn they can hold leaves the car a few degrees wide of its nose at most.
const SOFT_SLIP = .1;

// One moment of a turn. `slip` is the slide angle in radians, positive when the nose points to the
// right of where the car travels; `speed` is in m/s and `yawRate` is how fast the steering turns the
// nose, in rad/s. Returns the slide angle after `step` seconds, and how fast the nose really turned.
export function slide({ slip, speed, yawRate }, tuning, step) {
  // The fastest the tyres can turn the car's travel at this speed, in rad/s.
  const limit = gripLimit(tuning) / Math.abs(speed);
  const opened = slip + yawRate * step;
  const closed = Math.min(limit * step, Math.abs(opened) * (1 - Math.exp(-limit / SOFT_SLIP * step)));
  const next = opened - Math.sign(opened) * closed;
  if (Math.abs(next) <= MAX_SLIP) return { slip: next, yawRate };
  // The nose is held back to the widest slide.
  const held = Math.sign(next) * MAX_SLIP;
  return { slip: held, yawRate: yawRate - (next - held) / step };
}

// Share of its speed a sliding car loses at the widest slide.
const SLIDE_LOSS = .15;

// Share of its speed the car keeps at slide angle `slip`: all of it going straight, less the wider it slides.
export function speedKept(slip) {
  return 1 - SLIDE_LOSS * Math.min(1, Math.abs(slip) / MAX_SLIP) ** 2;
}
