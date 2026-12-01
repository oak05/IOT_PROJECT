import { ChaseView } from "./chase-view.js";
import { HALF_LENGTH, HALF_WIDTH, clamp, roadRect, sweepGap, touchesCar, worlds } from "./world.js";

const FORWARD_SPEED_LIMIT = 18.5;
export const FULL_FORWARD_KMH = FORWARD_SPEED_LIMIT * 3.6;
const REVERSE_SPEED_LIMIT = 14;
const REAR_AXLE_OFFSET = 1.10;
const REAR_TRACK = 1.76;
const PIVOT_WHEEL_SPEED = 1.38;
const WHEELBASE = 2.14;
const MAX_WHEEL_ANGLE = 31 * Math.PI / 180;
const WHEEL_TURN_RATE = 95 * Math.PI / 180;
const rearWheels = [
  { x: -REAR_TRACK / 2, z: REAR_AXLE_OFFSET, radius: .36, width: .29 },
  { x: REAR_TRACK / 2, z: REAR_AXLE_OFFSET, radius: .36, width: .29 },
];
const vehicles = {
  tuktuk: [...rearWheels, { x: 0, z: -1.39, radius: .33, width: .24 }],
  car: [...rearWheels, ...[-.915, .915].map((x) => ({
    x, z: REAR_AXLE_OFFSET - WHEELBASE, radius: .36, width: .29, steers: true,
  }))],
};
const COMMAND_TIMEOUT = 300;
// The physics always advances in slices no longer than this, whatever the screen refresh rate.
const PHYSICS_STEP = 1 / 120;
const DRIVE_GAIN = 11;
const SLOW_GAIN = 16;
const SPEED_EASE = 8;
const SPIN_GAIN = 6.6;
// A stop command brakes hard instead of freezing the car mid-frame.
const STOP_BRAKE = 24;
const STOP_SPIN_BRAKE = 14;
// Automatic braking, like the distance sensor on the real car: slow down early enough to stop
// short of whatever is ahead, braking no harder than ASSIST_BRAKE unless something appears suddenly.
const ASSIST_BRAKE = 12;
const EMERGENCY_BRAKE = 30;
const SENSOR_RANGE = 12;
const OBSTACLE_GAP = .6;
const PEDESTRIAN_GAP = 1.4;
const PEDESTRIAN_LANE = HALF_WIDTH + .35;
const PEDESTRIAN_FORESIGHT = 1.6;
const PEDESTRIAN_MARGIN = .15;
const PEDESTRIAN_PATIENCE = 2;
// Heading straight for a kerb, the car slows so it only nudges it. A glancing approach is left
// alone up to KERB_GLANCE_SPEED, because the car just slides along the kerb.
const KERB_TOUCH_SPEED = 1.5;
const KERB_GLANCE_SPEED = 7;
const KERB_RANGE = 5.5;
const KERB_STEP = .25;
// Speed lost per second while pushing squarely into something, and while scraping along it.
const WALL_DRAG = 8;
const SCRAPE_DRAG = 1;
// How sharply a car sliding along a surface is turned away from it, in radians per metre driven.
const DEFLECT_CURVE = .45;
const DEFLECT_LIMIT = 3.2;
// A four-wheeled car pressed against something still swings its nose the way the wheels point.
const PRESSED_SWING = .9;
const MAX_PEDESTRIANS = 5;
const PEDESTRIAN_SIZE = 0.58;

const roofColors = {
  brick: ["#934b60", "#ffb28c", "#773f51", "#5c3044"],
  blue: ["#49749b", "#a9d6ee", "#3b5b84", "#284663"],
  cream: ["#b87965", "#ffe6ae", "#a8664e", "#80513e"],
  green: ["#38766e", "#a1d5ad", "#2c655d", "#224b52"],
  plum: ["#725887", "#d2abde", "#694d78", "#513d66"],
};
const tukTukPixels = [
  "....KKK....",
  "....KKK....",
  "...H#M#H...",
  "..#MGGGM#..",
  ".#TGGGGGT#.",
  ".#TBBBBBT#.",
  ".#TBBBBBT#.",
  ".#TBBBBBT#.",
  ".#TDDDDDT#.",
  ".#TDDDDDT#.",
  ".#TTTTTTT#.",
  "K#MMMMMMM#K",
  "K#LMMMMML#K",
  "..##HHH##..",
];
const tukTukPalette = {
  "#": "#143338", H: "#ffce81", M: "#46b8cb", G: "#3b8299", K: "#1b252b",
  T: "#8bafd8", B: "#3f577e", L: "#ef715e", D: "#35476d",
};
const carPixels = [
  "...H###H...", "..#MMMMM#..", ".#MMMMMMM#.", ".#MGGGGMG#.", "K#MGGGGGM#K",
  "K#MMMMMMM#K", ".#MTTTTTM#.", ".#MTTTTTM#.", ".#MTTTTTM#.", ".#MTTTTTM#.",
  ".#MBBBBBM#.", ".#MBBBBBM#.", "K#MMMMMMM#K", "K#LMMMMML#K", "..##DDD##..",
];
const carPalette = { ...tukTukPalette, M: "#6be8cb", G: "#286070", T: "#97f4d7", B: "#419e94", D: "#558983" };

function box(context, color, x, y, width, height) {
  context.fillStyle = color;
  context.fillRect(x, y, width, height);
}

function circle(context, color, x, y, radius) {
  context.fillStyle = color;
  context.beginPath();
  context.arc(x, y, radius, 0, 2 * Math.PI);
  context.fill();
}

function drawRoads(context, { roads, roadHalf, junctions, roundabouts, crossings }, campus) {
  const sidewalk = campus ? "#b0a081" : "#617994";
  const border = campus ? "#c9bd9e" : "#b9cadb";
  const shoulders = [[1.55, sidewalk], [.38, border], [0, campus ? "#3b4345" : "#313c52"]];
  for (const [margin, color] of shoulders) {
    for (const road of roads) {
      const { x, y, w, h } = roadRect(road, roadHalf + margin);
      box(context, color, x, y, w, h);
    }
    for (const { x, y, outer } of roundabouts) circle(context, color, x, y, outer + margin);
  }
  for (const road of roads) {
    const horizontal = road.y1 === road.y2;
    const begin = horizontal ? road.x1 : road.y1;
    const end = horizontal ? road.x2 : road.y2;
    for (let at = begin + 1; at < end; at += 4.25) {
      const x = horizontal ? at : road.x1;
      const y = horizontal ? road.y1 : at;
      if (junctions.some(([jx, jy]) => Math.abs(jx - x) < roadHalf + 2 && Math.abs(jy - y) < roadHalf + 2)
        || roundabouts.some((ring) => Math.hypot(ring.x - x, ring.y - y) < ring.outer + 1)) continue;
      box(context, "#e0ba82", x - (horizontal ? 0 : .14), y - (horizontal ? .14 : 0),
        horizontal ? 2.25 : .28, horizontal ? .28 : 2.25);
    }
  }
  for (const [x, y, exits] of junctions) {
    for (const exit of exits) {
      const across = exit === "N" || exit === "S";
      const shift = (exit === "N" || exit === "W" ? -1 : 1) * (roadHalf - .7);
      for (let t = -roadHalf + 1.35; t <= roadHalf - 1.35; t += 1.35) {
        box(context, "#a7b4cf", x + (across ? t : shift), y + (across ? shift : t),
          across ? .52 : .7, across ? .7 : .52);
      }
    }
  }
  for (const crossing of crossings) {
    const acrossX = crossing.axis === "x";
    const { x, y } = crossing;
    box(context, "#45546b", x - (acrossX ? roadHalf : 1.13), y - (acrossX ? 1.13 : roadHalf),
      acrossX ? roadHalf * 2 : 2.26, acrossX ? 2.26 : roadHalf * 2);
    for (let offset = -roadHalf + .52; offset < roadHalf - .64; offset += 1.15) {
      box(context, "#dfedf3", x + (acrossX ? offset : -.91), y + (acrossX ? -.91 : offset),
        acrossX ? .57 : 1.82, acrossX ? 1.82 : .57);
    }
  }
  for (const { x, y, inner, outer, landmark } of roundabouts) {
    const lane = (inner + outer) / 2;
    context.strokeStyle = "#d8b882";
    context.lineWidth = .30;
    for (let angle = 0; angle < 2 * Math.PI; angle += Math.PI / 12) {
      context.beginPath();
      context.arc(x, y, lane, angle + .035, angle + .16);
      context.stroke();
    }
    circle(context, border, x, y, inner);
    const island = campus ? "#65874b" : landmark === "tree" ? "#546b82" : "#87bcce";
    circle(context, island, x, y, inner - .7);
    if (landmark === "skating") circle(context, "#9bd0dc", x, y, inner - 1.65);
  }
}

function drawBuilding(context, [x, y, w, h, tone, relief]) {
  const [roof, rim, wall, service] = roofColors[tone];
  box(context, "#6e83a0", x - .75, y - .65, w + 1.9, h + 2.2);
  box(context, "#667792", x + .65, y + 1.05, w + relief, h + relief * .94);
  box(context, wall, x, y, w + relief * .56, h + relief * .75);
  for (let at = x + 1; at < x + w - .5; at += 2.1) {
    box(context, "#caba86", at, y + h + relief * .19, .72, .24);
  }
  box(context, roof, x, y, w, h);
  box(context, "#dbe7f1", x + .05, y + .1, w - .1, h * .39);
  box(context, rim, x, y, w, .33);
  box(context, rim, x, y, .31, h);
  box(context, service, x + w * .62, y + h * .25, w * .25, h * .44);
  box(context, rim, x + w * .66, y + h * .29, w * .16, .29);
  box(context, wall, x + w * .2, y + h * .21, w * .23, .39);
  box(context, rim, x + w * .2, y + h * .21, w * .23, .15);
}

function drawTree(context, x, y) {
  box(context, "#637a9a", x - .55, y - .3, 2.3, 1.8);
  box(context, "#2b5e61", x - .8, y - .83, 1.75, 1.75);
  box(context, "#548789", x - .5, y - .96, 1.12, 1.52);
  box(context, "#c3d9e6", x - .5, y - .78, .85, .66);
}

function drawObstacle(context, { x, y, w, h, kind }) {
  const left = x - w / 2;
  const top = y - h / 2;
  box(context, "#273436", left + .3, top + .35, w, h);
  if (kind === "barrier") {
    box(context, "#eea46f", left, top, w, h);
    for (let offset = .28; offset < w - .25; offset += .78) {
      box(context, "#fff1ba", left + offset, top + .17, .28, h - .34);
    }
  } else if (kind === "van") {
    box(context, "#b8a080", left, top, w, h);
    box(context, "#e3c7a0", left + .22, top + .2, w - .44, h - .4);
    if (w > h) box(context, "#536e73", left + .35, top + .25, .66, h - .5);
    else box(context, "#536e73", left + .27, top + .42, w - .54, .64);
  } else {
    box(context, kind === "cone" ? "#c56b4c" : "#96654f", left, top, w, h);
    box(context, "#efbc81", left + .13, top + .13, w * .66, .25);
  }
}

function makeMap(world, detailed) {
  const { width, height, parks, buildings, treeSpots, obstacles, landmarks, marketStalls, start, goal } = world;
  const campus = world === worlds.campus;
  const canvas = document.createElement("canvas");
  const pixels = 5;
  canvas.width = width * pixels;
  canvas.height = height * pixels;
  const context = canvas.getContext("2d", { alpha: false });
  context.scale(pixels, pixels);
  box(context, campus ? "#9b9474" : "#8fa5bc", 0, 0, width, height);
  const flecks = campus ? ["#a8a17c", "#b5a783"] : ["#9fb2c8", "#bacadb"];
  for (let i = 0; i < 800; i++) {
    const x = (i * 73 + i * i * 3) % width;
    const y = (i * 43 + i * i * 7) % height;
    box(context, flecks[i % 3 ? 0 : 1], x, y, 1.6 + i % 4, .55 + i % 3 * .38);
  }
  const garden = campus ? ["#647758", "#788f59", "#aab28c"] : ["#687e99", "#97b3c1", "#c2ced1"];
  for (const { x, y, w, h } of parks) {
    box(context, garden[0], x, y, w, h);
    box(context, garden[1], x + .85, y + .85, w - 1.7, h - 1.7);
    box(context, garden[2], x + 1.5, y + h * .49, w - 3, 1.05);
    box(context, garden[2], x + w / 2, y + 1.5, 1.1, h - 3);
  }
  for (const { x, y, w, h } of world.ponds ?? []) {
    box(context, "#426a66", x, y, w, h);
    box(context, "#56847d", x + 1, y + 1, w - 2, h - 2);
    for (let offset = 3; offset < h - 2; offset += 4.5) {
      box(context, "#76a595", x + 2 + (offset * 3 % (w - 9)), y + offset, 4.8, .45);
    }
  }
  drawRoads(context, world, campus);
  if (detailed) {
    buildings.forEach((building) => drawBuilding(context, building));
    treeSpots.forEach(([x, y]) => drawTree(context, x, y));
    obstacles.forEach((obstacle) => drawObstacle(context, obstacle));
    for (const { x, y, kind } of landmarks) {
      if (kind === "tree" && !campus) circle(context, "#2d675f", x, y, 5.1);
      if (kind === "skating") circle(context, "#c3e3e8", x, y, 6.1);
    }
    marketStalls.forEach(([x, y, tone]) => box(context, roofColors[tone][0], x - 1.8, y - 1.3, 3.6, 2.6));
  }

  const meter = .72;
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      box(context, (row + col) % 2 === 0 ? "#ffe5a5" : "#715644",
        goal.x - 2 * meter + col * meter, goal.y - 2 * meter + row * meter, meter, meter);
    }
  }
  box(context, "#78cba8", start.x - 1.9, start.y + 2.1, 3.8, .3);
  return canvas;
}

// Move toward a target at up to `rate` per second, easing off over the last stretch.
function approach(value, target, rate, ease, step) {
  const gap = target - value;
  const reach = Math.max(Math.min(rate, Math.abs(gap) * ease), rate * .05) * step;
  return Math.abs(gap) <= reach ? target : value + Math.sign(gap) * reach;
}

function pedestrianHeading({ axis }, direction) {
  return axis === "x" ? direction * Math.PI / 2 : direction > 0 ? Math.PI : 0;
}

// The strip of crossing a walker will cover in the next moment, so the car yields before they step out.
function walkingSpace(person) {
  const reach = person.direction * person.speed * PEDESTRIAN_FORESIGHT / 2;
  const alongX = person.crossing.axis === "x";
  return {
    x: person.x + (alongX ? reach : 0), y: person.y + (alongX ? 0 : reach),
    w: person.w + (alongX ? Math.abs(reach) * 2 : 0), h: person.h + (alongX ? 0 : Math.abs(reach) * 2),
  };
}

function pedestrianPosition(crossing, offset) {
  return {
    x: crossing.x + (crossing.axis === "x" ? offset : 0),
    y: crossing.y + (crossing.axis === "y" ? offset : 0),
    w: PEDESTRIAN_SIZE, h: PEDESTRIAN_SIZE,
  };
}

function vehicleSprite(pixels, palette) {
  const canvas = document.createElement("canvas");
  canvas.width = pixels[0].length;
  canvas.height = pixels.length;
  const context = canvas.getContext("2d");
  pixels.forEach((row, y) => {
    [...row].forEach((pixel, x) => {
      if (pixel !== ".") box(context, palette[pixel], x, y, 1, 1);
    });
  });
  return canvas;
}

export class DrivingSimulator {
  constructor(canvas, mapCanvas, onChange) {
    this.canvas = canvas;
    this.onChange = onChange;
    this.mapCanvas = mapCanvas;
    this.mapContext = mapCanvas.getContext("2d", { alpha: false });
    this.mapContext.imageSmoothingEnabled = false;
    this.mapVehicles = { tuktuk: vehicleSprite(tukTukPixels, tukTukPalette), car: vehicleSprite(carPixels, carPalette) };
    this.chase = new ChaseView(canvas, vehicles);
    if (!this.chase.gl) {
      this.context = canvas.getContext("2d", { alpha: false });
      mapCanvas.parentElement.hidden = true;
    }
    this.setMap("city");
    this.previousTime = performance.now();
    new ResizeObserver(() => this.resize()).observe(canvas);
    requestAnimationFrame((now) => this.animate(now));
  }

  setMap(name) {
    const world = worlds[name];
    this.world = world;
    this.map = makeMap(world, true);
    this.mapCanvas.height = name === "campus" ? 288 : 180;
    this.mapContext.imageSmoothingEnabled = false;
    if (this.chase.gl) {
      this.chase.setScene(makeMap(world, false), {
        ...world, kerbs: world.kerbStrips, roofColors, campus: name === "campus",
      });
    }
    this.reset();
  }

  reset() {
    const { start } = this.world;
    this.x = start.x;
    this.y = start.y;
    this.heading = 0;
    this.cameraHeading = 0;
    this.state = "";
    this.setVehicle(this.vehicleType ?? "tuktuk");
    this.distance = 0;
    this.pedestrians = [];
    this.spaceTheme = false;
    this.crossingDelay = .6 + Math.random() * 1.1;
  }

  setVehicle(vehicle) {
    this.vehicleType = vehicle;
    this.turnTarget = null;
    this.wheelRotations = vehicles[vehicle].map(() => 0);
    this.speed = 0;
    this.spin = 0;
    this.wheelAngle = 0;
    this.yawRate = 0;
    this.groundSpeed = 0;
    this.pressed = 0;
    this.touching = false;
    this.impact = 0;
    this.input = { speed: 0, steer: 0, time: 0 };
    Object.assign(this, { shownSpeed: 0, viewSpeed: 0, surge: 0, pitch: 0, lean: 0, shake: 0, brakeLight: false });
    if (this.state !== "finished") this.state = "";
    this.dirty = true;
  }

  setControl(speed, steer) {
    this.input = { speed, steer, time: performance.now() };
  }

  startTurnAround() {
    if (this.vehicleType !== "tuktuk" || this.state === "finished" || this.turnTarget !== null) return;
    this.turnTarget = this.heading + Math.PI;
    this.setControl(0, 0);
  }

  cancelTurnAround() {
    this.turnTarget = null;
  }

  // What the ESP32 would report: clear distance straight ahead (front ultrasonic, 4 m range) before the
  // car reaches an obstacle, a pedestrian or the end of the road, and the brake state.
  sensorReading() {
    const { obstacles, isRoad } = this.world;
    const dirX = Math.sin(this.heading);
    const dirY = -Math.cos(this.heading);
    let clear = 4;
    for (const obstacle of obstacles) clear = Math.min(clear, sweepGap(obstacle, this.x, this.y, dirX, dirY));
    for (const person of this.pedestrians) {
      clear = Math.min(clear, sweepGap(walkingSpace(person), this.x, this.y, dirX, dirY));
    }
    let road = 0;
    while (road < clear && isRoad(this.x + dirX * (HALF_LENGTH + road), this.y + dirY * (HALF_LENGTH + road))) road += .05;
    return { dist_cm: Math.round(Math.min(clear, road) * 100), state: this.state };
  }

  setSpaceTheme(active) {
    this.spaceTheme = active;
    this.dirty = true;
  }

  resize() {
    const { width, height } = this.canvas.getBoundingClientRect();
    if (!width || !height) return;
    this.canvas.width = clamp(Math.round(width / 2.25), 240, 560);
    this.canvas.height = Math.round(this.canvas.width * height / width);
    if (this.context) this.context.imageSmoothingEnabled = false;
    this.dirty = true;
  }

  // Fastest the car may travel in `travel` direction (1 forward, -1 reverse) given what lies ahead,
  // and which automatic brake set that limit.
  lookAhead(travel) {
    const { obstacles, isRoad, nearestRoad } = this.world;
    const dirX = Math.sin(this.heading) * travel;
    const dirY = -Math.cos(this.heading) * travel;
    let cap = Infinity;
    let reason = "";
    const brakeFor = (gap, margin, why) => {
      const allowed = Math.sqrt(2 * ASSIST_BRAKE * Math.max(0, gap - margin));
      if (allowed < cap) {
        cap = allowed;
        reason = why;
      }
    };
    for (const obstacle of obstacles) {
      if (Math.abs(obstacle.x - this.x) > SENSOR_RANGE || Math.abs(obstacle.y - this.y) > SENSOR_RANGE) continue;
      brakeFor(sweepGap(obstacle, this.x, this.y, dirX, dirY), OBSTACLE_GAP, "braking");
    }
    for (const person of this.pedestrians) {
      // Only people beyond the bumper count. Someone beside the car is left to walk on.
      if ((person.x - this.x) * dirX + (person.y - this.y) * dirY <= HALF_LENGTH) continue;
      brakeFor(sweepGap(walkingSpace(person), this.x, this.y, dirX, dirY, PEDESTRIAN_LANE), PEDESTRIAN_GAP, "pedestrian");
    }

    // Follow the curve the car is on and find where its leading edge would leave the road.
    const pace = Math.abs(this.speed);
    const curve = pace > .8 ? clamp(this.yawRate / pace, -.6, .6) : 0;
    let heading = this.heading;
    let x = this.x;
    let y = this.y;
    for (let gap = 0; gap <= KERB_RANGE; gap += KERB_STEP) {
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
    const { obstacles, settle, goal } = this.world;
    const finished = this.state === "finished";
    const { speed: throttle, steer, time } = this.input;
    const expired = now - time > COMMAND_TIMEOUT;
    const live = !finished && !expired;
    const frontSteering = this.vehicleType === "car";
    const turningAround = this.turnTarget !== null && !finished;
    const pivoting = turningAround && this.speed === 0;
    const remainingTurn = turningAround ? this.turnTarget - this.heading : 0;
    let steering = live ? clamp(steer, -1, 1) : 0;
    if (turningAround) steering = pivoting ? clamp(Math.sqrt(Math.max(0, remainingTurn)), .12, .85) : 0;
    const drive = live && !turningAround ? throttle : 0;
    let state = expired && !finished && !turningAround && (throttle || steer) ? "timeout" : "";
    if (frontSteering) {
      this.wheelAngle = approach(this.wheelAngle, drive ? steering * MAX_WHEEL_ANGLE : 0, WHEEL_TURN_RATE, 12, step);
    }

    const speedLimit = drive > 0 ? FORWARD_SPEED_LIMIT : REVERSE_SPEED_LIMIT;
    const target = drive * speedLimit * (frontSteering ? 1 - .52 * Math.abs(steering) : 1);
    const stopping = !drive && (frontSteering || !steering);
    const travel = Math.abs(this.speed) > .3 ? Math.sign(this.speed) : Math.sign(target) || Math.sign(this.speed);
    const { cap, reason } = travel ? this.lookAhead(travel) : { cap: Infinity, reason: "" };
    let wanted = target;
    if (wanted * travel > 0 && Math.abs(wanted) > cap) {
      wanted = travel * cap;
      if (Math.abs(target) - cap > .5) state ||= reason;
    }
    if (stopping) {
      this.speed = approach(this.speed, 0, STOP_BRAKE, 1e3, step);
    } else {
      const slowing = Math.abs(wanted) < Math.abs(this.speed) || wanted * this.speed < 0;
      this.speed = approach(this.speed, wanted, slowing ? SLOW_GAIN : DRIVE_GAIN, SPEED_EASE, step);
    }
    if (this.speed * travel > cap) {
      this.speed = travel * Math.max(cap, Math.abs(this.speed) - EMERGENCY_BRAKE * step);
    }
    if (!frontSteering) {
      // Two driven wheels: their mean is the forward speed and their difference the turn,
      // so the tuk-tuk follows a curve whenever a command carries both.
      this.spin = approach(this.spin, steering * PIVOT_WHEEL_SPEED, stopping ? STOP_SPIN_BRAKE : SPIN_GAIN, 14, step);
      if (turningAround) this.spin = Math.min(this.spin, remainingTurn * REAR_TRACK / (2 * step));
    }
    if (!this.speed && !this.spin) {
      Object.assign(this, { yawRate: 0, groundSpeed: 0, pressed: 0, touching: false });
      this.state = finished ? "finished" : state;
      return;
    }

    const yawRate = frontSteering ? this.speed * Math.tan(this.wheelAngle) / WHEELBASE : 2 * this.spin / REAR_TRACK;
    const travelled = this.speed * step;
    const turn = yawRate * step;
    const motionHeading = this.heading + turn / 2;
    const heading = this.heading + turn;
    // Integrate at the rear axle, then move the collision box with the vehicle center.
    const x = this.x + Math.sin(motionHeading) * travelled
      + (Math.sin(heading) - Math.sin(this.heading)) * REAR_AXLE_OFFSET;
    const y = this.y - Math.cos(motionHeading) * travelled
      - (Math.cos(heading) - Math.cos(this.heading)) * REAR_AXLE_OFFSET;

    // Nothing stops the car dead: an overlap pushes it back out, and a car that clips something at an
    // angle is turned away from it, so it slides along kerbs and can always turn or reverse away.
    const solids = [...obstacles, ...this.pedestrians];
    // Squeezed into a gap, the whole move may not fit. Then drive without turning, or turn without driving.
    const straight = [this.x + Math.sin(this.heading) * travelled, this.y - Math.cos(this.heading) * travelled, this.heading];
    const onTheSpot = [this.x + (Math.sin(heading) - Math.sin(this.heading)) * REAR_AXLE_OFFSET,
      this.y - (Math.cos(heading) - Math.cos(this.heading)) * REAR_AXLE_OFFSET, heading];
    let free;
    let pose;
    for (const [tryX, tryY, tryHeading] of [[x, y, heading], ...(travelled && turn ? [straight, onTheSpot] : [])]) {
      free = settle(tryX, tryY, tryHeading, solids);
      pose = { x: free.x, y: free.y, heading: tryHeading };
      if (!free.wedged) break;
    }
    if (pivoting && free.kind) {
      // Keep the pivot clear of the kerb, vehicles and pedestrians.
      this.cancelTurnAround();
      Object.assign(this, { spin: 0, yawRate: 0, groundSpeed: 0, state: free.kind });
      return;
    }
    if (free.wedged) {
      if (turningAround) this.cancelTurnAround();
      // No room at all, such as turning on the spot in a gap narrower than the car is long.
      Object.assign(pose, { x: this.x, y: this.y, heading: this.heading });
      this.speed = 0;
      this.spin = 0;
      state ||= free.kind;
    } else if (free.kind && this.speed) {
      const direction = Math.sign(this.speed);
      const fx = Math.sin(pose.heading);
      const fy = -Math.cos(pose.heading);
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
      this.pressed = share > .25 ? this.pressed + step : 0;
      if (this.pressed > .3) state ||= free.kind;
    } else {
      this.pressed = 0;
    }
    this.touching = Boolean(free.kind);

    const covered = Math.hypot(pose.x - this.x, pose.y - this.y);
    this.groundSpeed = covered / step;
    this.yawRate = yawRate;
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
    // Reaching the goal lets go of the controls; the car then brakes to a halt by itself.
    this.state = finished || Math.hypot(goal.x - this.x, goal.y - this.y) < 2.15 ? "finished" : state;
    if (this.turnTarget !== null && (this.state === "finished" || this.heading >= this.turnTarget - 1e-7)) {
      this.cancelTurnAround();
      this.spin = 0;
    }
  }

  addPedestrian() {
    const { crossings, roadHalf } = this.world;
    const free = crossings.filter((crossing) => !this.pedestrians.some((person) => person.crossing === crossing)
      && Math.hypot(crossing.x - this.x, crossing.y - this.y) > 3.5);
    const fx = Math.sin(this.heading);
    const fy = -Math.cos(this.heading);
    const nearby = free.filter(({ x, y }) => Math.hypot(x - this.x, y - this.y) < 55);
    const ahead = nearby.filter(({ x, y }) => Math.hypot(x - this.x, y - this.y) < 30
      && (x - this.x) * fx + (y - this.y) * fy > 3);
    const candidates = ahead.length ? ahead : nearby.length ? nearby : free;
    if (!candidates.length) return false;
    const crossing = candidates[Math.floor(Math.random() * candidates.length)];
    const direction = Math.random() < .5 ? -1 : 1;
    const offset = -direction * (roadHalf + 1.12);
    this.pedestrians.push({
      ...pedestrianPosition(crossing, offset), crossing, direction, offset, solid: "pedestrian",
      heading: pedestrianHeading(crossing, direction), waited: 0,
      speed: 1.30 + Math.random() * .64, outfit: Math.floor(Math.random() * 3), walked: 0,
    });
    return true;
  }

  advancePedestrians(step) {
    if (this.spaceTheme) return false;
    const crossingHalf = this.world.roadHalf + 1.12;
    let changed = false;
    for (const person of this.pedestrians) {
      const offset = clamp(person.offset + person.direction * person.speed * step, -crossingHalf, crossingHalf);
      if (offset === person.offset) continue;
      const position = pedestrianPosition(person.crossing, offset);
      const closer = Math.hypot(position.x - this.x, position.y - this.y) < Math.hypot(person.x - this.x, person.y - this.y);
      if (closer && touchesCar(position, this.x, this.y, this.heading, PEDESTRIAN_MARGIN)) {
        // The car is in the way. After a short wait the walker gives up and turns back.
        person.waited += step;
        if (person.waited > PEDESTRIAN_PATIENCE) {
          person.direction = -person.direction;
          person.heading = pedestrianHeading(person.crossing, person.direction);
          person.waited = 0;
          changed = true;
        }
        continue;
      }
      person.waited = 0;
      person.walked += Math.abs(offset - person.offset);
      Object.assign(person, position, { offset });
      changed = true;
    }
    this.pedestrians = this.pedestrians.filter((person) => person.offset * person.direction < crossingHalf);
    this.crossingDelay -= step;
    if (this.crossingDelay <= 0 && this.pedestrians.length < MAX_PEDESTRIANS) {
      this.crossingDelay = 1.45 + Math.random() * 2.8;
      changed = this.addPedestrian() || changed;
    }
    return changed;
  }

  // Body movement and camera effects that follow from the physics: nose dip under braking,
  // lean in corners, a jolt on impact.
  settleView(elapsed) {
    const blend = (rate) => 1 - Math.exp(-elapsed * rate);
    const acceleration = clamp((this.speed - this.viewSpeed) / elapsed, -30, 30);
    this.viewSpeed = this.speed;
    this.surge += (acceleration - this.surge) * blend(10);
    this.pitch += (clamp(this.surge * .003, -.05, .035) - this.pitch) * blend(9);
    this.lean += (clamp(this.speed * this.yawRate * .0075, -.07, .07) - this.lean) * blend(7);
    this.shownSpeed += (this.groundSpeed - this.shownSpeed) * blend(12);
    this.shake = Math.max(this.shake * Math.exp(-elapsed * 6), Math.min(1, this.impact / 7));
    this.impact = 0;
    for (const value of ["pitch", "lean", "shake", "surge", "shownSpeed"]) {
      if (Math.abs(this[value]) < .002) this[value] = 0;
    }
    const slowing = this.surge * Math.sign(this.speed) < -3;
    this.brakeLight = slowing || ["braking", "pedestrian", "curb", "bump"].includes(this.state);
    const offset = this.heading - this.cameraHeading;
    this.cameraHeading += Math.abs(offset) < .001 ? offset : offset * blend(6.5);
  }

  animate(now) {
    const elapsed = clamp((now - this.previousTime) / 1000, 0, 0.1);
    this.previousTime = now;
    let pedestriansMoved = false;
    if (elapsed > 0) {
      const steps = Math.ceil(elapsed / PHYSICS_STEP);
      const step = elapsed / steps;
      for (let index = 1; index <= steps; index++) {
        pedestriansMoved = this.advancePedestrians(step) || pedestriansMoved;
        this.advance(now - (steps - index) * step * 1000, step);
      }
      this.settleView(elapsed);
    }
    const view = [this.x, this.y, this.heading, this.cameraHeading, this.wheelAngle, this.state,
      this.pitch, this.lean, this.shake, this.shownSpeed, this.brakeLight].join(":");
    if (this.dirty || pedestriansMoved || view !== this.view) {
      this.view = view;
      this.draw(now);
      this.dirty = false;
    }

    const speed = Math.round(this.shownSpeed * 3.6);
    const distance = Math.floor(this.distance);
    const compass = ((Math.round(this.heading / (Math.PI / 2)) % 4) + 4) % 4;
    const directions = this.world === worlds.campus
      ? ["เหนือ", "ตะวันออก", "ใต้", "ตะวันตก"]
      : ["North", "East", "South", "West"];
    const heading = directions[compass];
    const leftWheel = Math.round((this.speed + this.spin) * 10) / 10;
    const rightWheel = Math.round((this.speed - this.spin) * 10) / 10;
    const wheelDegrees = Math.round(this.wheelAngle * 180 / Math.PI);
    const telemetry = [speed, distance, heading, leftWheel, rightWheel, wheelDegrees, this.state].join(":");
    if (telemetry !== this.telemetry) {
      this.telemetry = telemetry;
      this.onChange({ speed, distance, heading, leftWheel, rightWheel, wheelDegrees, state: this.state });
    }
    requestAnimationFrame((next) => this.animate(next));
  }

  draw(now = 0) {
    if (this.chase.gl) {
      this.chase.draw({
        x: this.x, z: this.y, heading: this.heading,
        vehicleType: this.vehicleType, cameraHeading: this.cameraHeading,
        wheelAngle: this.wheelAngle, wheelRotations: this.wheelRotations, braking: this.brakeLight,
        pitch: this.pitch, lean: this.lean, shake: this.shake, time: now / 1000,
        pace: Math.min(1, this.shownSpeed / 11),
        pedestrians: this.pedestrians,
        spaceTheme: this.spaceTheme,
      });
      this.drawMap(this.mapCanvas, this.mapContext, true);
    } else {
      this.drawMap(this.canvas, this.context, false);
    }
  }

  drawMap(canvas, context, inset) {
    const { width, height } = canvas;
    const world = this.world;
    const campus = world === worlds.campus;
    const scale = Math.min(width / world.width, height / world.height);
    const offsetX = Math.round((width - world.width * scale) / 2);
    const offsetY = Math.round((height - world.height * scale) * .46);
    box(context, campus ? "#242e25" : "#1d2a46", 0, 0, width, height);
    context.drawImage(this.map, offsetX, offsetY, Math.round(world.width * scale), Math.round(world.height * scale));
    const minimumLabel = !inset ? 10 : campus ? 17 : 12;
    const labelSize = Math.max(minimumLabel, Math.round(scale * 7));
    context.font = `bold ${labelSize}px system-ui`;
    context.textAlign = "center";
    for (const { x, y, label, kind } of world.landmarks) {
      const px = offsetX + x * scale;
      const py = offsetY + y * scale;
      const labelY = py - 5 * scale;
      const labelWidth = context.measureText(label).width + 8;
      box(context, "#1c2940", px - labelWidth / 2, labelY - labelSize, labelWidth, labelSize + 4);
      box(context, kind === "goal" || kind === "tree" ? "#ffe4a3" : "#a6e7e5", px - 2, py - 2, 4, 4);
      context.fillStyle = kind === "goal" ? "#ffe4a3" : "#f4f7f9";
      context.fillText(label, px, labelY);
    }

    for (const person of this.pedestrians) {
      const size = Math.max(2, Math.round(scale * .73));
      box(context, "#ffe29d", Math.round(offsetX + person.x * scale - size / 2),
        Math.round(offsetY + person.y * scale - size / 2), size, size);
    }

    const x = Math.round(offsetX + this.x * scale);
    const y = Math.round(offsetY + this.y * scale);
    const markerRadius = scale * 2.25;
    for (const dx of [-markerRadius, markerRadius]) {
      for (const dy of [-markerRadius, markerRadius]) {
        const left = x + dx;
        const top = y + dy;
        box(context, "#95f2d0", left - (dx > 0 ? 2 : 0), top, 3, 1);
        box(context, "#95f2d0", left, top - (dy > 0 ? 2 : 0), 1, 3);
      }
    }
    context.save();
    context.translate(x, y);
    context.rotate(this.heading);
    box(context, "#1d3433", -1.05 * scale, -1.45 * scale, 2.55 * scale, 3.52 * scale);
    const vehicleScale = inset ? scale * 1.35 : scale;
    context.drawImage(this.mapVehicles[this.vehicleType], -1.19 * vehicleScale, -1.84 * vehicleScale,
      2.38 * vehicleScale, 3.68 * vehicleScale);
    if (this.brakeLight) {
      box(context, "#ffb06c", -1.04 * scale, 1.23 * scale, .38 * scale, .31 * scale);
      box(context, "#ffb06c", .66 * scale, 1.23 * scale, .38 * scale, .31 * scale);
    }
    context.restore();
  }
}
