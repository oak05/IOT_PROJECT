// How the simulated car moves: it takes a command and the road around it and works out where the car
// is a moment later. Nothing here touches the page, so the driving can be exercised outside a browser.

import { slide, speedKept } from "./drift.js";
import { MAX_WHEEL_ANGLE, WHEELBASE, defaultTuning, targetSpeed, turnRate, wheelAngleLimit } from "./tuning.js";
import { HALF_LENGTH, HALF_WIDTH, clamp, sweepGap } from "./world.js";

const REAR_AXLE_OFFSET = 1.10;
const REAR_TRACK = 1.76;
const WHEEL_TURN_RATE = 95 * Math.PI / 180;
const rearWheels = [
  { x: -REAR_TRACK / 2, z: REAR_AXLE_OFFSET, radius: .36, width: .29 },
  { x: REAR_TRACK / 2, z: REAR_AXLE_OFFSET, radius: .36, width: .29 },
];
export const vehicles = {
  tuktuk: [...rearWheels, { x: 0, z: -1.39, radius: .33, width: .24 }],
  car: [...rearWheels, ...[-.915, .915].map((x) => ({
    x, z: REAR_AXLE_OFFSET - WHEELBASE, radius: .36, width: .29, steers: true,
  }))],
};
const COMMAND_TIMEOUT = 300;
// Easing off is quicker than speeding up: at least SLOW_GAIN, or this many times the acceleration.
const SLOW_GAIN = 16;
const SLOW_SHARE = 1.4;
const SPEED_EASE = 8;
// Seconds for the saleng's rear wheels to take up a full turn.
const SPIN_TIME = .21;
// Speed a slide takes off the car each second, in m/s². Gentle: it is the tyres scrubbing, not the brake.
const SLIDE_DRAG = 5;
// How quickly a kerb or an obstacle the car scrapes along stops it sliding sideways, per second.
const SCRAPE_GRIP = 12;
// A stop command brakes hard instead of freezing the car mid-frame.
const STOP_BRAKE = 24;
const STOP_SPIN_BRAKE = 14;
// Automatic braking, like the distance sensor on the real car: slow down early enough to stop
// short of whatever is ahead, braking no harder than ASSIST_BRAKE unless something appears suddenly.
const ASSIST_BRAKE = 12;
const EMERGENCY_BRAKE = 30;
// The car looks at least this far ahead, and further when it needs more room to stop.
const SENSOR_RANGE = 12;
const SENSOR_RANGE_LIMIT = 45;
const OBSTACLE_GAP = .6;
const PEDESTRIAN_GAP = 1.4;
const PEDESTRIAN_LANE = HALF_WIDTH + .35;
const PEDESTRIAN_FORESIGHT = 1.6;
// Heading straight for a kerb, the car slows so it only nudges it. A glancing approach is left
// alone up to KERB_GLANCE_SPEED, because the car just slides along the kerb.
const KERB_TOUCH_SPEED = 1.5;
const KERB_GLANCE_SPEED = 7;
const KERB_RANGE = 5.5;
const KERB_RANGE_LIMIT = 30;
const KERB_STEP = .25;
// Speed lost per second while pushing squarely into something, and while scraping along it.
const WALL_DRAG = 8;
const SCRAPE_DRAG = 1;
// How sharply a car sliding along a surface is turned away from it, in radians per metre driven.
const DEFLECT_CURVE = .45;
const DEFLECT_LIMIT = 3.2;
// A four-wheeled car pressed against something still swings its nose the way the wheels point.
const PRESSED_SWING = .9;

// Move toward a target at up to `rate` per second, easing off over the last stretch.
function approach(value, target, rate, ease, step) {
  const gap = target - value;
  const reach = Math.max(Math.min(rate, Math.abs(gap) * ease), rate * .05) * step;
  return Math.abs(gap) <= reach ? target : value + Math.sign(gap) * reach;
}

// The strip of crossing a walker will cover in the next moment, so the car yields before they step out.
export function walkingSpace(person) {
  const reach = person.direction * person.speed * PEDESTRIAN_FORESIGHT / 2;
  const alongX = person.crossing.axis === "x";
  return {
    x: person.x + (alongX ? reach : 0), y: person.y + (alongX ? 0 : reach),
    w: person.w + (alongX ? Math.abs(reach) * 2 : 0), h: person.h + (alongX ? 0 : Math.abs(reach) * 2),
  };
}

// The body of the car: where it is, how fast it rolls and turns, and what it last touched.
export class CarBody {
  constructor() {
    this.tuning = defaultTuning();
    this.pedestrians = [];
    // Metres driven since the car was last put back at the shop.
    this.distance = 0;
  }

  // Put the chosen vehicle at rest where it stands.
  setVehicle(vehicle) {
    this.vehicleType = vehicle;
    this.turnTarget = null;
    this.wheelRotations = vehicles[vehicle].map(() => 0);
    this.speed = 0;
    this.spin = 0;
    this.wheelAngle = 0;
    this.yawRate = 0;
    // The slide angle, in radians: how far the nose points to the right of where the car travels.
    this.slip = 0;
    // How fast the direction of travel turns, in rad/s, and whether the slide is taking speed off.
    this.courseRate = 0;
    this.scrubbing = false;
    this.groundSpeed = 0;
    this.pressed = 0;
    this.touching = false;
    this.impact = 0;
    this.input = { speed: 0, steer: 0, time: 0 };
    this.state = "";
  }

  // The command the car is to follow from `time` on, in the page's clock (ms). It runs out by itself:
  // see COMMAND_TIMEOUT.
  setControl(speed, steer, time = performance.now()) {
    this.input = { speed, steer, time };
  }

  startTurnAround() {
    if (this.vehicleType !== "tuktuk" || this.turnTarget !== null) return;
    this.turnTarget = this.heading + Math.PI;
    this.setControl(0, 0);
  }

  cancelTurnAround() {
    this.turnTarget = null;
  }

  // Fastest the car may travel in `travel` direction (1 forward, -1 reverse) given what lies ahead,
  // and which automatic brake set that limit.
  lookAhead(travel) {
    const { obstacles, isRoad, nearestRoad } = this.world;
    // A sliding car is watched along the way it travels, which is not where its nose points.
    const course = this.heading - this.slip;
    const dirX = Math.sin(course) * travel;
    const dirY = -Math.cos(course) * travel;
    let cap = Infinity;
    let reason = "";
    const brakeFor = (gap, margin, why) => {
      const allowed = Math.sqrt(2 * ASSIST_BRAKE * Math.max(0, gap - margin));
      if (allowed < cap) {
        cap = allowed;
        reason = why;
      }
    };
    const pace = Math.abs(this.speed);
    // Room to stop from this speed at the gentle rate.
    const stoppingRoom = pace * pace / (2 * ASSIST_BRAKE);
    const sensorRange = clamp(stoppingRoom + 2, SENSOR_RANGE, SENSOR_RANGE_LIMIT);
    for (const obstacle of obstacles) {
      if (Math.abs(obstacle.x - this.x) > sensorRange || Math.abs(obstacle.y - this.y) > sensorRange) continue;
      brakeFor(sweepGap(obstacle, this.x, this.y, dirX, dirY), OBSTACLE_GAP, "braking");
    }
    for (const person of this.pedestrians) {
      // Only people beyond the bumper count. Someone beside the car is left to walk on.
      if ((person.x - this.x) * dirX + (person.y - this.y) * dirY <= HALF_LENGTH) continue;
      brakeFor(sweepGap(walkingSpace(person), this.x, this.y, dirX, dirY, PEDESTRIAN_LANE), PEDESTRIAN_GAP, "pedestrian");
    }

    // Braking for the edge of the road can be switched off: the car then slides along the kerb.
    if (!this.tuning.kerbBrake) return { cap, reason };
    // Follow the curve the car is on and find where its leading edge would leave the road.
    const kerbRange = clamp(stoppingRoom, KERB_RANGE, KERB_RANGE_LIMIT);
    const curve = pace > .8 ? clamp(this.courseRate / pace, -.6, .6) : 0;
    let heading = course;
    let x = this.x;
    let y = this.y;
    for (let gap = 0; gap <= kerbRange; gap += KERB_STEP) {
      const fx = Math.sin(heading) * travel;
      const fy = -Math.cos(heading) * travel;
      for (const side of [-1, 0, 1]) {
        const px = x + fx * (HALF_LENGTH - .05) - fy * side * (HALF_WIDTH - .12);
        const py = y + fy * (HALF_LENGTH - .05) + fx * side * (HALF_WIDTH - .12);
        if (isRoad(px, py)) continue;
        const beyondX = px + fx * .3;
        const beyondY = py + fy * .3;
        const [roadX, roadY, depth] = nearestRoad(beyondX, beyondY);
        // 1 when driving straight at the kerb, near 0 when running alongside it.
        const facing = depth ? -(fx * (roadX - beyondX) + fy * (roadY - beyondY)) / depth : 0;
        const square = clamp((facing - .7) / .25, 0, 1);
        const touch = KERB_GLANCE_SPEED + (KERB_TOUCH_SPEED - KERB_GLANCE_SPEED) * square * square * (3 - 2 * square);
        const allowed = Math.sqrt(touch ** 2 + 2 * ASSIST_BRAKE * gap);
        return allowed < cap ? { cap: allowed, reason: "" } : { cap, reason };
      }
      heading += curve * KERB_STEP;
      x += fx * KERB_STEP;
      y += fy * KERB_STEP;
    }
    return { cap, reason };
  }

  advance(now, step) {
    if (!(step > 0)) return;
    const { obstacles, settle } = this.world;
    const { speed: throttle, steer, time } = this.input;
    const expired = now - time > COMMAND_TIMEOUT;
    const live = !expired;
    const frontSteering = this.vehicleType === "car";
    const turningAround = this.turnTarget !== null;
    const pivoting = turningAround && this.speed === 0;
    const remainingTurn = turningAround ? this.turnTarget - this.heading : 0;
    let steering = live ? clamp(steer, -1, 1) : 0;
    if (turningAround) steering = pivoting ? clamp(Math.sqrt(Math.max(0, remainingTurn)), .12, .85) : 0;
    const drive = live && !turningAround ? throttle : 0;
    let state = expired && !turningAround && (throttle || steer) ? "timeout" : "";
    const tuning = this.tuning;
    if (frontSteering) {
      // The faster the car rolls, the less its front wheels may turn.
      const widest = wheelAngleLimit(this.speed, tuning);
      this.wheelAngle = clamp(approach(this.wheelAngle, drive ? steering * widest : 0, WHEEL_TURN_RATE, 12, step), -widest, widest);
    }

    const target = targetSpeed({ v: drive, steer: steering, vehicle: this.vehicleType }, tuning);
    const stopping = !drive && (frontSteering || !steering);
    const travel = Math.abs(this.speed) > .3 ? Math.sign(this.speed) : Math.sign(target) || Math.sign(this.speed);
    const { cap, reason } = travel ? this.lookAhead(travel) : { cap: Infinity, reason: "" };
    let wanted = target;
    if (wanted * travel > 0 && Math.abs(wanted) > cap) {
      wanted = travel * cap;
      if (Math.abs(target) - cap > .5) state ||= reason;
    }
    this.scrubbing = false;
    if (stopping) {
      this.speed = approach(this.speed, 0, STOP_BRAKE, 1e3, step);
    } else {
      const slowing = Math.abs(wanted) < Math.abs(this.speed) || wanted * this.speed < 0;
      // A sliding car holds less than the speed it is asked for.
      const held = wanted * speedKept(this.slip);
      this.scrubbing = !slowing && Math.abs(held) < Math.abs(this.speed);
      const gain = this.scrubbing ? SLIDE_DRAG
        : slowing ? Math.max(SLOW_GAIN, tuning.acceleration * SLOW_SHARE) : tuning.acceleration;
      this.speed = approach(this.speed, slowing ? wanted : held, gain, SPEED_EASE, step);
    }
    if (this.speed * travel > cap) {
      this.speed = travel * Math.max(cap, Math.abs(this.speed) - EMERGENCY_BRAKE * step);
    }
    if (!frontSteering) {
      // Two driven wheels: their mean is the forward speed and their difference the turn,
      // so the saleng follows a curve whenever a command carries both.
      const fullSpin = turnRate(this.speed, tuning) * REAR_TRACK / 2;
      this.spin = approach(this.spin, steering * fullSpin, stopping ? STOP_SPIN_BRAKE : fullSpin / SPIN_TIME, 14, step);
      if (turningAround) this.spin = Math.min(this.spin, remainingTurn * REAR_TRACK / (2 * step));
    }
    if (!this.speed && !this.spin) {
      Object.assign(this, { yawRate: 0, slip: 0, courseRate: 0, groundSpeed: 0, pressed: 0, touching: false });
      this.state = state;
      return;
    }

    const steered = frontSteering ? this.speed * Math.tan(this.wheelAngle) / WHEELBASE : 2 * this.spin / REAR_TRACK;
    // The steering turns the nose. Where the car travels follows only as fast as the tyres can pull it.
    const { slip, yawRate } = slide({ slip: this.slip, speed: this.speed, yawRate: steered }, tuning, step);
    const travelled = this.speed * step;
    const turn = yawRate * step;
    const heading = this.heading + turn;
    const courseBefore = this.heading - this.slip;
    const course = heading - slip;
    const motionHeading = (courseBefore + course) / 2;
    // Integrate at the rear axle, then move the collision box with the vehicle center.
    const x = this.x + Math.sin(motionHeading) * travelled
      + (Math.sin(heading) - Math.sin(this.heading)) * REAR_AXLE_OFFSET;
    const y = this.y - Math.cos(motionHeading) * travelled
      - (Math.cos(heading) - Math.cos(this.heading)) * REAR_AXLE_OFFSET;

    // Nothing stops the car dead: an overlap pushes it back out, and a car that clips something at an
    // angle is turned away from it, so it slides along kerbs and can always turn or reverse away.
    const solids = [...obstacles, ...this.pedestrians];
    // Squeezed into a gap, the whole move may not fit. Then drive without turning, or turn without driving.
    const straight = [this.x + Math.sin(courseBefore) * travelled, this.y - Math.cos(courseBefore) * travelled, this.heading, this.slip];
    const onTheSpot = [this.x + (Math.sin(heading) - Math.sin(this.heading)) * REAR_AXLE_OFFSET,
      this.y - (Math.cos(heading) - Math.cos(this.heading)) * REAR_AXLE_OFFSET, heading, slip];
    let free;
    let pose;
    for (const [tryX, tryY, tryHeading, trySlip] of [[x, y, heading, slip], ...(travelled && turn ? [straight, onTheSpot] : [])]) {
      free = settle(tryX, tryY, tryHeading, solids);
      pose = { x: free.x, y: free.y, heading: tryHeading, slip: trySlip };
      if (!free.wedged) break;
    }
    if (pivoting && free.kind) {
      // Keep the pivot clear of the kerb, vehicles and pedestrians.
      this.cancelTurnAround();
      Object.assign(this, { spin: 0, yawRate: 0, slip: 0, courseRate: 0, groundSpeed: 0, state: free.kind });
      return;
    }
    if (free.wedged) {
      if (turningAround) this.cancelTurnAround();
      // No room at all, such as turning on the spot in a gap narrower than the car is long.
      Object.assign(pose, { x: this.x, y: this.y, heading: this.heading, slip: 0 });
      this.speed = 0;
      this.spin = 0;
      state ||= free.kind;
    } else if (free.kind && this.speed) {
      const direction = Math.sign(this.speed);
      // What counts is the way the car travels, which in a slide is not where its nose points.
      const fx = Math.sin(pose.heading - pose.slip);
      const fy = -Math.cos(pose.heading - pose.slip);
      const undone = -(free.pushX * fx + free.pushY * fy) * direction;
      const share = clamp(undone / Math.abs(travelled), 0, 1);
      if (!this.touching) this.impact = Math.max(this.impact, Math.abs(this.speed) * Math.sqrt(share));
      if (undone > 0 && free.kind !== "pedestrian") {
        // Positive when the surface is to the car's left, so the nose swings right, and the other way round.
        const sideOn = -fy * free.nx + fx * free.ny;
        const before = pose.heading;
        pose.heading += direction * sideOn * Math.min(DEFLECT_LIMIT, DEFLECT_CURVE * Math.abs(this.speed)) * step;
        if (frontSteering) pose.heading += direction * this.wheelAngle / MAX_WHEEL_ANGLE * PRESSED_SWING * share * step;
        const turned = settle(pose.x, pose.y, pose.heading, solids);
        if (turned.wedged) pose.heading = before;
        else Object.assign(pose, { x: turned.x, y: turned.y });
      }
      this.speed *= Math.exp(-(WALL_DRAG * share + SCRAPE_DRAG) * step);
      pose.slip *= Math.exp(-SCRAPE_GRIP * step);
      this.pressed = share > .25 ? this.pressed + step : 0;
      if (this.pressed > .3) state ||= free.kind;
    } else {
      this.pressed = 0;
    }
    this.touching = Boolean(free.kind);

    const covered = Math.hypot(pose.x - this.x, pose.y - this.y);
    this.groundSpeed = covered / step;
    this.yawRate = yawRate;
    this.courseRate = yawRate - (slip - this.slip) / step;
    this.slip = pose.slip;
    this.x = pose.x;
    this.y = pose.y;
    this.heading = pose.heading;
    this.distance += covered;
    const rearDifference = yawRate * REAR_TRACK / 2;
    vehicles[this.vehicleType].forEach(({ radius, steers }, index) => {
      const wheelSpeed = index === 0 ? this.speed + rearDifference : index === 1 ? this.speed - rearDifference
        : steers ? this.speed / Math.cos(this.wheelAngle) : this.speed;
      this.wheelRotations[index] = (this.wheelRotations[index] - wheelSpeed * step / radius)
        % (2 * Math.PI);
    });
    this.state = state;
    if (this.turnTarget !== null && this.heading >= this.turnTarget - 1e-7) {
      this.cancelTurnAround();
      this.spin = 0;
    }
  }
}
