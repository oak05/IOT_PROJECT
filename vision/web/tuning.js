// How the simulated car answers a command: how fast, how sharply, how much it slows in a turn.
// These settings change the car on this page only. The command shown on the page, and the one sent
// to the real car, stay as the controller made them.

// Each setting with its default. Numbers also have a range and the step of their slider.
export const settings = {
  // Speed at a full forward command, in km/h. The usual command is 40% of it.
  topSpeed: { default: 150, min: 60, max: 300, step: 10 },
  // Hardest acceleration, in m/s².
  acceleration: { default: 14, min: 6, max: 30, step: 1 },
  // Turn rate as a percentage of the usual one.
  steering: { default: 100, min: 60, max: 160, step: 10 },
  // Percentage of its speed the car gives up at full steer.
  turnSlow: { default: 0, min: 0, max: 60, step: 5 },
  // How well the tyres hold in a turn, as a percentage. At 100 the car never slides. See drift.js.
  grip: { default: 50, min: 10, max: 100, step: 5 },
  // Slow down by itself before the edge of the road.
  kerbBrake: { default: false },
  // People walk across at the crossings.
  pedestrians: { default: true },
};

export function defaultTuning() {
  return Object.fromEntries(Object.entries(settings).map(([name, setting]) => [name, setting.default]));
}

// Any object turned into a complete set of settings: unknown names dropped, numbers pulled into
// range, and whatever is missing or of the wrong kind replaced by its default.
export function cleanTuning(values) {
  const given = values !== null && typeof values === "object" ? values : {};
  return Object.fromEntries(Object.entries(settings).map(([name, setting]) => {
    const value = given[name];
    if (typeof setting.default === "boolean") return [name, typeof value === "boolean" ? value : setting.default];
    return [name, Number.isFinite(value) ? Math.min(setting.max, Math.max(setting.min, value)) : setting.default];
  }));
}

// The settings as kept in the browser's storage, where `stored` is the saved text or null.
export function readTuning(stored) {
  try {
    return cleanTuning(JSON.parse(stored));
  } catch {
    return defaultTuning();
  }
}

// Reverse tops out at this share of the forward top speed.
const REVERSE_SHARE = 14 / 18.5;
// The controller already slows a saleng in a curve: at full steer it sends this share of the speed
// (ARC_FULL_STEER_SPEED in gesture_control.py, and the same rule for the keyboard in app.js).
const SALENG_COMMAND_SHARE = .40;

// The speed the car aims for, in m/s, for a command with `v` from -1 to 1 and `steer` from -1 to 1.
// A saleng's command is first put back to the speed it had on the straight, then the page's own
// slowing for turns is taken off, so a setting of 0 keeps the speed through the turn.
export function targetSpeed({ v, steer, vehicle }, tuning) {
  const bend = Math.min(1, Math.abs(steer)) ** 2;
  const straight = vehicle === "tuktuk" ? v / (1 - (1 - SALENG_COMMAND_SHARE) * bend) : v;
  const limit = tuning.topSpeed / 3.6 * (v < 0 ? REVERSE_SHARE : 1);
  return straight * limit * (1 - tuning.turnSlow / 100 * bend);
}

// A saleng standing still turns on the spot at this rate, with its rear wheels 1.76 m apart
// running at 1.38 m/s against each other.
const SPOT_TURN_RATE = 2 * 1.38 / 1.76;
// Rolling faster, it holds a circle of this radius (m) at full steer, until the turn rate reaches
// FAST_TURN_RATE (rad/s). Above that the circle widens with speed.
const TIGHT_RADIUS = 6;
const FAST_TURN_RATE = 2.6;

// How fast the car turns at full steer, in rad/s, when rolling at `speed` m/s.
export function turnRate(speed, tuning) {
  const usual = Math.min(FAST_TURN_RATE, Math.max(SPOT_TURN_RATE, Math.abs(speed) / TIGHT_RADIUS));
  return usual * tuning.steering / 100;
}

export const WHEELBASE = 2.14;
export const MAX_WHEEL_ANGLE = 31 * Math.PI / 180;

// The four-wheeled car steers with its front wheels. This is how far they may turn, in radians, at
// `speed` m/s: all the way when slow, less when fast, so that it turns no faster than `turnRate`.
export function wheelAngleLimit(speed, tuning) {
  const pace = Math.abs(speed);
  return pace ? Math.min(MAX_WHEEL_ANGLE, Math.atan(turnRate(speed, tuning) * WHEELBASE / pace)) : MAX_WHEEL_ANGLE;
}
