import { ChaseView } from "./chase-view.js";

const MAP_WIDTH = 163;
const MAP_HEIGHT = 90;
const ROAD_HALF = 5.2;
const FORWARD_SPEED_LIMIT = 18.5;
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
const HALF_LENGTH = 1.8;
const HALF_WIDTH = 1;
const BRAKE_CLEARANCE = 0.35;
const CROSSING_HALF = ROAD_HALF + 1.12;
const MAX_PEDESTRIANS = 5;
const PEDESTRIAN_SIZE = 0.58;
const footprint = [
  [HALF_LENGTH, HALF_WIDTH], [HALF_LENGTH, -HALF_WIDTH],
  [-HALF_LENGTH, HALF_WIDTH], [-HALF_LENGTH, -HALF_WIDTH],
  [HALF_LENGTH, 0], [-HALF_LENGTH, 0], [0, HALF_WIDTH], [0, -HALF_WIDTH],
];

const start = { x: 56, y: 63 };
const goal = { x: 144, y: 13 };
const horizontalRoads = [[13, 20, 144], [35, 20, 144], [53, 56, 144], [78, 20, 144]];
const verticalRoads = [20, 56, 90, 120, 144];
const roads = [
  ...horizontalRoads.map(([y, x1, x2]) => ({ x1, y1: y, x2, y2: y })),
  ...verticalRoads.map((x) => ({ x1: x, y1: 13, x2: x, y2: 78 })),
];
const junctions = horizontalRoads.flatMap(([y, left, right]) => verticalRoads
  .filter((x) => x >= left && x <= right)
  .map((x) => [x, y,
    (y > 13 ? "N" : "") + (y < 78 ? "S" : "") + (x > left ? "W" : "") + (x < right ? "E" : "")]));
const crossings = [
  { x: 56, y: 46, axis: "x" }, { x: 56, y: 69, axis: "x" },
  { x: 20, y: 58, axis: "x" }, { x: 34, y: 13, axis: "y" },
  { x: 75, y: 35, axis: "y" }, { x: 103, y: 53, axis: "y" },
  { x: 120, y: 44, axis: "x" }, { x: 132, y: 13, axis: "y" },
  { x: 144, y: 64, axis: "x" }, { x: 73, y: 78, axis: "y" },
];
const obstacles = [
  { x: 56, y: 24.5, w: 4.0, h: 1.2, kind: "barrier" },
  { x: 36, y: 36.7, w: 4.0, h: 1.5, kind: "barrier" },
  { x: 32, y: 36.7, w: 0.85, h: 0.85, kind: "cone" },
  { x: 68, y: 51, w: 1.85, h: 1.4, kind: "crate" },
  { x: 83, y: 37, w: 4.4, h: 2.2, kind: "van" },
  { x: 92, y: 23, w: 2.2, h: 4.1, kind: "van" },
  { x: 108, y: 54.8, w: 3.3, h: 1.3, kind: "barrier" },
  { x: 118.1, y: 65, w: 1.3, h: 1.5, kind: "crate" },
  { x: 133, y: 76.2, w: 4.0, h: 1.9, kind: "van" },
];

const buildings = [
  [7, 9, 5.8, 11.6, "brick", 1.2],
  [8.6, 24, 4.2, 10, "blue", 1.8],
  [27, 20, 11.4, 7.3, "cream", 1.2],
  [41.1, 20.6, 7.2, 7.6, "brick", 1.8],
  [64.2, 20, 10.5, 8.1, "blue", 1.9],
  [77, 20.6, 5.1, 7.2, "cream", 1.25],
  [26.8, 42.5, 11.9, 8.5, "green", 1.6],
  [40.9, 43, 7.9, 13.8, "brick", 1.7],
  [64, 42.3, 6.1, 3.9, "cream", 1.2],
  [73, 42.3, 9.5, 3.7, "blue", 1.4],
  [67.2, 60.7, 11.4, 4.6, "brick", 1.7],
  [80, 61.4, 3.5, 4.3, "green", 1.5],
  [98, 21, 6.2, 7.7, "cream", 1.8],
  [98.6, 41, 6, 5.1, "blue", 1.2],
  [107.5, 20, 5.2, 6.2, "blue", 2],
  [107.6, 41.1, 5.7, 4.8, "brick", 1.4],
  [98.2, 62, 11.6, 8.4, "green", 1.2],
  [127.1, 20.9, 9.1, 7.3, "brick", 2.35],
  [127, 42, 9.0, 4.2, "cream", 1.7],
  [127.6, 61.6, 8.7, 9.2, "blue", 1.8],
  [151.7, 20.8, 7.4, 9, "green", 1.4],
  [151.9, 38, 7.1, 10.1, "cream", 1.7],
  [151.1, 58, 7.6, 13, "brick", 2],
  [30.7, 61.3, 8.4, 6.3, "cream", 1.2],
  [43.1, 63.3, 5.4, 8.1, "green", 1.7],
];
const treeSpots = [
  [4, 16], [9, 21], [30, 30], [46, 18.9], [48, 29.5], [67, 29.5],
  [81, 18.4], [84.7, 28.8], [12, 44], [16, 43], [24, 47], [47, 59.5],
  [38, 57], [41, 61.5], [80, 58.8], [97.5, 59.6], [107, 28.5], [111.5, 62],
  [133, 29.3], [136.9, 41.3], [112.9, 71], [136.7, 59.6], [156.7, 15.3],
  [156.3, 54.4], [151.3, 73], [24, 85.7], [52, 85.7], [107.1, 86], [141.2, 86],
];
const roofColors = {
  brick: ["#b07061", "#da9c78", "#794f4d", "#8d5a54"],
  blue: ["#66888d", "#9abbb4", "#3b5964", "#4b646e"],
  cream: ["#b3a180", "#e0c79c", "#756b5b", "#97846a"],
  green: ["#688974", "#97ac8b", "#3c5952", "#4d7060"],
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

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function box(context, color, x, y, width, height) {
  context.fillStyle = color;
  context.fillRect(x, y, width, height);
}

function roadRect(road, margin) {
  return {
    x: road.x1 - margin, y: road.y1 - margin,
    w: road.x2 - road.x1 + margin * 2, h: road.y2 - road.y1 + margin * 2,
  };
}

const drivable = roads.map((road) => roadRect(road, ROAD_HALF));
const isRoad = (x, y) => drivable.some((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);

function drawRoads(context) {
  for (const [size, color] of [[ROAD_HALF + 1.05, "#65766f"], [ROAD_HALF + .38, "#b5ad90"], [ROAD_HALF, "#34434c"]]) {
    for (const road of roads) {
      const { x, y, w, h } = roadRect(road, size);
      box(context, color, x, y, w, h);
    }
  }
  for (const road of roads) {
    const horizontal = road.y1 === road.y2;
    const begin = horizontal ? road.x1 : road.y1;
    const end = horizontal ? road.x2 : road.y2;
    for (let at = begin + 1; at < end; at += 3.2) {
      const x = horizontal ? at : road.x1;
      const y = horizontal ? road.y1 : at;
      if (junctions.some(([jx, jy]) => Math.abs(jx - x) < 6.5 && Math.abs(jy - y) < 6.5)) continue;
      box(context, "#d9bb79", x - (horizontal ? 0 : .1), y - (horizontal ? .1 : 0),
        horizontal ? 1.7 : .22, horizontal ? .22 : 1.7);
    }
  }
  for (const [x, y, exits] of junctions) {
    for (const exit of exits) {
      const across = exit === "N" || exit === "S";
      const shift = (exit === "N" || exit === "W" ? -1 : 1) * 4.45;
      for (let t = -3.65; t <= 3.65; t += 1.04) {
        box(context, "#b4c6bf", x + (across ? t : shift), y + (across ? shift : t),
          across ? .52 : .7, across ? .7 : .52);
      }
    }
  }
  for (const crossing of crossings) {
    const acrossX = crossing.axis === "x";
    const { x, y } = crossing;
    box(context, "#3f5158", x - (acrossX ? ROAD_HALF : 1.13), y - (acrossX ? 1.13 : ROAD_HALF),
      acrossX ? ROAD_HALF * 2 : 2.26, acrossX ? 2.26 : ROAD_HALF * 2);
    for (let offset = -4.8; offset < 4.85; offset += 1.06) {
      box(context, "#d5e0cd", x + (acrossX ? offset : -.91), y + (acrossX ? -.91 : offset),
        acrossX ? .57 : 1.82, acrossX ? 1.82 : .57);
    }
  }
}

function drawBuilding(context, [x, y, w, h, tone, relief]) {
  const [roof, rim, wall, service] = roofColors[tone];
  box(context, "#344b46", x - .75, y - .65, w + 1.9, h + 2.2);
  box(context, "#31504c", x + .65, y + 1.05, w + relief, h + relief * .94);
  box(context, wall, x, y, w + relief * .56, h + relief * .75);
  for (let at = x + 1; at < x + w - .5; at += 2.1) {
    box(context, "#caba86", at, y + h + relief * .19, .72, .24);
  }
  box(context, roof, x, y, w, h);
  box(context, rim, x, y, w, .36);
  box(context, rim, x, y, .31, h);
  box(context, service, x + w * .62, y + h * .25, w * .25, h * .44);
  box(context, rim, x + w * .66, y + h * .29, w * .16, .29);
  box(context, wall, x + w * .2, y + h * .21, w * .23, .39);
  box(context, rim, x + w * .2, y + h * .21, w * .23, .15);
}

function drawTree(context, x, y) {
  box(context, "#2d4641", x - .55, y - .3, 2.3, 1.8);
  box(context, "#385b4a", x - .8, y - .83, 1.75, 1.75);
  box(context, "#629471", x - .5, y - .96, 1.12, 1.52);
  box(context, "#7ca67c", x - .5, y - .78, .64, .48);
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

function makeMap(detailed = true) {
  const canvas = document.createElement("canvas");
  const pixels = 5;
  canvas.width = MAP_WIDTH * pixels;
  canvas.height = MAP_HEIGHT * pixels;
  const context = canvas.getContext("2d", { alpha: false });
  context.scale(pixels, pixels);
  box(context, "#455f51", 0, 0, MAP_WIDTH, MAP_HEIGHT);
  for (let y = 0; y < MAP_HEIGHT; y += 3) {
    box(context, y % 2 === 0 ? "#496353" : "#466051", 0, y, MAP_WIDTH, 1.3);
  }
  box(context, "#516b58", 5, 43, 34, 23);
  box(context, "#778171", 7.2, 45.5, 19, 1);
  box(context, "#778171", 7.2, 45.5, 1.05, 13);
  drawRoads(context);
  if (detailed) {
    buildings.forEach((building) => drawBuilding(context, building));
    treeSpots.forEach(([x, y]) => drawTree(context, x, y));
    obstacles.forEach((obstacle) => drawObstacle(context, obstacle));
  }

  const meter = .72;
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      box(context, (row + col) % 2 === 0 ? "#ffe5a5" : "#715644",
        goal.x - 2 * meter + col * meter, goal.y - 2 * meter + row * meter, meter, meter);
    }
  }
  box(context, "#78cba8", start.x - 1.9, start.y + 2.1, 3.8, .3);
  context.font = "bold 2.15px monospace";
  context.fillStyle = "#ffe5a5";
  context.fillText("GOAL", goal.x - 2.6, goal.y - 2.2);
  return canvas;
}

function intersectsCar(object, x, y, fx, fy, margin = 0, direction = 0) {
  const sx = -fy;
  const sy = fx;
  const extra = margin / 2;
  const length = HALF_LENGTH + extra;
  const dx = object.x - (x + fx * extra * direction);
  const dy = object.y - (y + fy * extra * direction);
  const w = object.w / 2;
  const h = object.h / 2;
  return Math.abs(dx) < w + length * Math.abs(fx) + HALF_WIDTH * Math.abs(sx)
    && Math.abs(dy) < h + length * Math.abs(fy) + HALF_WIDTH * Math.abs(sy)
    && Math.abs(dx * fx + dy * fy) < length + w * Math.abs(fx) + h * Math.abs(fy)
    && Math.abs(dx * sx + dy * sy) < HALF_WIDTH + w * Math.abs(sx) + h * Math.abs(sy);
}

function checkPosition(x, y, heading, direction, pedestrians, pedestrianClearance) {
  const fx = Math.sin(heading);
  const fy = -Math.cos(heading);
  const sx = -fy;
  const sy = fx;
  if (!footprint.every(([f, s]) => isRoad(x + f * fx + s * sx, y + f * fy + s * sy))) {
    return "curb";
  }

  if (pedestrians.some((person) => intersectsCar(person, x, y, fx, fy, pedestrianClearance, direction))) {
    return "pedestrian";
  }
  return obstacles.some((obstacle) => intersectsCar(obstacle, x, y, fx, fy, BRAKE_CLEARANCE, direction))
    ? "braking" : "";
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
    this.map = makeMap();
    this.mapCanvas = mapCanvas;
    this.mapContext = mapCanvas.getContext("2d", { alpha: false });
    this.mapContext.imageSmoothingEnabled = false;
    this.mapVehicles = { tuktuk: vehicleSprite(tukTukPixels, tukTukPalette), car: vehicleSprite(carPixels, carPalette) };
    this.chase = new ChaseView(canvas, makeMap(false), {
      width: MAP_WIDTH, height: MAP_HEIGHT, buildings, obstacles, roofColors, treeSpots, goal, vehicles,
    });
    if (!this.chase.gl) {
      this.context = canvas.getContext("2d", { alpha: false });
      mapCanvas.parentElement.hidden = true;
    }
    this.reset();
    this.previousTime = performance.now();
    new ResizeObserver(() => this.resize()).observe(canvas);
    requestAnimationFrame((now) => this.animate(now));
  }

  reset() {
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
    this.wheelRotations = vehicles[vehicle].map(() => 0);
    this.speed = 0;
    this.spin = 0;
    this.wheelAngle = 0;
    this.input = { speed: 0, steer: 0, time: 0 };
    this.pedestrianBrake = null;
    if (this.state !== "finished") this.state = "";
    this.dirty = true;
  }

  setControl(speed, steer) {
    this.input = { speed, steer, time: performance.now() };
  }

  // What the ESP32 would report: clear distance ahead (front ultrasonic) and the brake state.
  sensorReading() {
    const fx = Math.sin(this.heading);
    const fy = -Math.cos(this.heading);
    let dist = 0;
    while (dist < 4 && !checkPosition(this.x + fx * dist, this.y + fy * dist, this.heading, 1,
      this.pedestrians, 0)) dist += .05;
    return { dist_cm: Math.round(Math.min(dist, 4) * 100), state: this.state };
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

  advance(now, step) {
    if (this.state === "finished") return;
    this.state = "";
    const { speed, steer, time } = this.input;
    const expired = now - time > COMMAND_TIMEOUT;
    const frontSteering = this.vehicleType === "car";
    const steering = clamp(steer, -1, 1);
    if (frontSteering) {
      const targetAngle = speed && !expired ? steering * MAX_WHEEL_ANGLE : 0;
      const wheelStep = WHEEL_TURN_RATE * step;
      this.wheelAngle += clamp(targetAngle - this.wheelAngle, -wheelStep, wheelStep);
    }
    if (expired || (!speed && (frontSteering || !steer))) {
      this.speed = 0;
      this.spin = 0;
      if (expired && (speed || steer)) this.state = "timeout";
      return;
    }
    const speedLimit = speed > 0 ? FORWARD_SPEED_LIMIT : REVERSE_SPEED_LIMIT;
    const spinStep = 6.6 * step;
    if (frontSteering) {
      const target = speed * speedLimit * (1 - .52 * Math.abs(steering));
      const acceleration = (Math.abs(target) < Math.abs(this.speed) ? 16 : 11) * step;
      if (Math.sign(this.speed) !== Math.sign(target)) this.speed = 0;
      this.speed += clamp(target - this.speed, -acceleration, acceleration);
    } else if (steer) {
      const brake = 16 * step;
      this.speed += clamp(-this.speed, -brake, brake);
      const targetSpin = this.speed === 0 ? steering * PIVOT_WHEEL_SPEED : 0;
      this.spin += clamp(targetSpin - this.spin, -spinStep, spinStep);
    } else {
      this.spin += clamp(-this.spin, -spinStep, spinStep);
      const target = this.spin === 0 ? speed * speedLimit : 0;
      const acceleration = 11 * step;
      this.speed += clamp(target - this.speed, -acceleration, acceleration);
    }
    if (!this.speed && !this.spin) return;

    const yawRate = frontSteering ? this.speed * Math.tan(this.wheelAngle) / WHEELBASE : 2 * this.spin / REAR_TRACK;
    const travel = this.speed * step;
    const turn = yawRate * step;
    const motionHeading = this.heading + turn / 2;
    const heading = this.heading + turn;
    // Integrate at the rear axle, then move the collision box with the vehicle center.
    const x = this.x + Math.sin(motionHeading) * travel
      + (Math.sin(heading) - Math.sin(this.heading)) * REAR_AXLE_OFFSET;
    const y = this.y - Math.cos(motionHeading) * travel
      - (Math.cos(heading) - Math.cos(this.heading)) * REAR_AXLE_OFFSET;
    const direction = Math.sign(this.speed);
    const waiting = this.pedestrianBrake?.direction === direction;
    const clearance = waiting ? this.pedestrianBrake.clearance
      : direction ? .7 + Math.abs(this.speed) * .32 : .25;
    const blocked = checkPosition(x, y, heading, direction, this.pedestrians, clearance);
    if (blocked === "pedestrian" && !waiting) {
      this.pedestrianBrake = { direction, clearance: clearance + Math.abs(travel) };
    } else if (blocked !== "pedestrian") {
      this.pedestrianBrake = null;
    }
    if (blocked) {
      this.speed = 0;
      this.spin = 0;
      this.state = blocked;
      return;
    }

    this.x = x;
    this.y = y;
    this.heading = heading;
    this.distance += Math.abs(travel);
    const rearDifference = yawRate * REAR_TRACK / 2;
    vehicles[this.vehicleType].forEach(({ radius, steers }, index) => {
      const wheelSpeed = index === 0 ? this.speed + rearDifference : index === 1 ? this.speed - rearDifference
        : steers ? this.speed / Math.cos(this.wheelAngle) : this.speed;
      this.wheelRotations[index] = (this.wheelRotations[index] - wheelSpeed * step / radius)
        % (2 * Math.PI);
    });
    if (Math.hypot(goal.x - x, goal.y - y) < 2.15) {
      this.speed = 0;
      this.spin = 0;
      this.state = "finished";
    }
  }

  addPedestrian() {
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
    const offset = -direction * CROSSING_HALF;
    const heading = crossing.axis === "x" ? direction * Math.PI / 2 : direction > 0 ? Math.PI : 0;
    this.pedestrians.push({
      ...pedestrianPosition(crossing, offset), crossing, direction, offset, heading,
      speed: 1.30 + Math.random() * .64, outfit: Math.floor(Math.random() * 3), walked: 0,
    });
    return true;
  }

  advancePedestrians(step) {
    if (this.spaceTheme) return false;
    let changed = false;
    const fx = Math.sin(this.heading);
    const fy = -Math.cos(this.heading);
    for (const person of this.pedestrians) {
      const offset = clamp(person.offset + person.direction * person.speed * step, -CROSSING_HALF, CROSSING_HALF);
      const position = pedestrianPosition(person.crossing, offset);
      if (offset !== person.offset && !intersectsCar(position, this.x, this.y, fx, fy)) {
        person.walked += Math.abs(offset - person.offset);
        Object.assign(person, position, { offset });
        changed = true;
      }
    }
    this.pedestrians = this.pedestrians.filter((person) => person.offset * person.direction < CROSSING_HALF);
    this.crossingDelay -= step;
    if (this.crossingDelay <= 0 && this.pedestrians.length < MAX_PEDESTRIANS) {
      this.crossingDelay = 1.45 + Math.random() * 2.8;
      changed = this.addPedestrian() || changed;
    }
    return changed;
  }

  animate(now) {
    const step = clamp((now - this.previousTime) / 1000, 0, 0.05);
    this.previousTime = now;
    const before = [this.x, this.y, this.heading, this.state, this.cameraHeading, this.wheelAngle];
    const pedestriansMoved = this.advancePedestrians(step);
    this.advance(now, step);
    const offset = this.heading - this.cameraHeading;
    this.cameraHeading += Math.abs(offset) < .001 ? offset : offset * (1 - Math.exp(-step * 6.5));
    if (this.dirty || pedestriansMoved || before[0] !== this.x || before[1] !== this.y
      || before[2] !== this.heading || before[3] !== this.state || before[4] !== this.cameraHeading
      || before[5] !== this.wheelAngle) {
      this.draw();
      this.dirty = false;
    }

    const speed = Math.round(Math.abs(this.speed) * 3.6);
    const distance = Math.floor(this.distance);
    const compass = ((Math.round(this.heading / (Math.PI / 2)) % 4) + 4) % 4;
    const heading = ["เหนือ", "ตะวันออก", "ใต้", "ตะวันตก"][compass];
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

  draw() {
    const braking = this.state === "braking" || this.state === "curb" || this.state === "pedestrian";
    if (this.chase.gl) {
      this.chase.draw({
        x: this.x, z: this.y, heading: this.heading,
        vehicleType: this.vehicleType, cameraHeading: this.cameraHeading,
        wheelAngle: this.wheelAngle, wheelRotations: this.wheelRotations, braking,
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
    const scale = Math.min(width / MAP_WIDTH, height / MAP_HEIGHT);
    const offsetX = Math.round((width - MAP_WIDTH * scale) / 2);
    const offsetY = Math.round((height - MAP_HEIGHT * scale) * .46);
    box(context, "#39554a", 0, 0, width, height);
    for (let y = 0; y < height; y += 9) {
      box(context, "#3e594c", 0, y, width, 1);
    }
    context.drawImage(this.map, offsetX, offsetY, Math.round(MAP_WIDTH * scale), Math.round(MAP_HEIGHT * scale));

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
    if (this.state === "braking" || this.state === "curb" || this.state === "pedestrian") {
      box(context, "#ffb06c", -1.04 * scale, 1.23 * scale, .38 * scale, .31 * scale);
      box(context, "#ffb06c", .66 * scale, 1.23 * scale, .38 * scale, .31 * scale);
    }
    context.restore();
  }
}
