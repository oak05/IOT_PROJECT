import { ChaseView } from "./chase-view.js";
import { MENU, createOrders } from "./orders.js";
import { createSpill } from "./spill.js";
import { MAX_WHEEL_ANGLE, WHEELBASE, defaultTuning, targetSpeed, turnRate, wheelAngleLimit } from "./tuning.js";
import { HALF_LENGTH, HALF_WIDTH, clamp, roadRect, sweepGap, touchesCar, worlds } from "./world.js";

const REAR_AXLE_OFFSET = 1.10;
const REAR_TRACK = 1.76;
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
// Easing off is quicker than speeding up: at least SLOW_GAIN, or this many times the acceleration.
const SLOW_GAIN = 16;
const SLOW_SHARE = 1.4;
const SPEED_EASE = 8;
// Seconds for the saleng's rear wheels to take up a full turn.
const SPIN_TIME = .21;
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
const PEDESTRIAN_MARGIN = .15;
const PEDESTRIAN_PATIENCE = 2;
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
const MAX_PEDESTRIANS = 5;
const PEDESTRIAN_SIZE = 0.58;
// The hanging bags swing like short pendulums: pulled by cornering and braking, slow to settle.
const BAG_STIFFNESS = 46;
const BAG_DAMPING = 2.6;
const BAG_LIMIT = 1.05;
const GRAVITY = 9.8;
// Sideways pull that swings the bags out to 45 degrees, in m/s². Far more than gravity, or the
// bags would be pinned flat against the roof in every fast corner.
const BAG_SIDE_PULL = 34;
// A stop spills the curry only from above this share of the top speed: the usual command stays below it.
const SPILL_SPEED_SHARE = .49;
const DRIP_LIFE = .7;

// Each map has its own look. Colours are [roof, rim, wall, shade] per building tone.
const looks = {
  // The village at dusk: laterite road, paddy green going dark, zinc and tile roofs.
  village: {
    dusk: true,
    ground: "#1f3a36", flecks: ["#24423c", "#2b4b40"], garden: ["#1a3431", "#25473b", "#36593f"],
    pond: ["#1f4f5e", "#2b6676", "#4f8fa0"],
    verge: "#33453d", edge: "#5e5158", road: "#4e424f", dash: "#75626a", stopLine: "#7c6a70",
    crossing: ["#41353e", "#cbb99b"], lane: "#8a7168", island: { tree: "#25473b", pond: "#2b6676" },
    apron: "#2a403a", shade: "#172b2b", roofLight: null, eaves: "#8a7458",
    tree: ["#172b2b", "#1f4a3c", "#2f6a4a", "#4c8a58"],
    frame: "#0e1320", labelBox: "#12172a",
    roofs: {
      brick: ["#8a3f38", "#d9a06a", "#6e4a3c", "#4a3229"],
      blue: ["#4a6680", "#a9c4d6", "#5f4a3e", "#43342c"],
      cream: ["#a8794e", "#f0d49a", "#74553f", "#523c2d"],
      green: ["#3d6b55", "#a6cf9f", "#66503d", "#47382b"],
      plum: ["#6a4c62", "#d2a9c4", "#6b4b40", "#4b352e"],
    },
  },
  campus: {
    dusk: false,
    ground: "#9b9474", flecks: ["#a8a17c", "#b5a783"], garden: ["#647758", "#788f59", "#aab28c"],
    pond: ["#426a66", "#56847d", "#76a595"],
    verge: "#b0a081", edge: "#c9bd9e", road: "#3b4345", dash: "#e0ba82", stopLine: "#a7b4cf",
    crossing: ["#45546b", "#dfedf3"], lane: "#d8b882", island: { tree: "#65874b", flag: "#65874b" },
    apron: "#6e83a0", shade: "#667792", roofLight: "#dbe7f1", eaves: "#caba86",
    tree: ["#637a9a", "#2b5e61", "#548789", "#c3d9e6"],
    frame: "#242e25", labelBox: "#1c2940",
    roofs: {
      brick: ["#934b60", "#ffb28c", "#773f51", "#5c3044"],
      blue: ["#49749b", "#a9d6ee", "#3b5b84", "#284663"],
      cream: ["#b87965", "#ffe6ae", "#a8664e", "#80513e"],
      green: ["#38766e", "#a1d5ad", "#2c655d", "#224b52"],
      plum: ["#725887", "#d2abde", "#694d78", "#513d66"],
    },
  },
};
const lookOf = (world) => world === worlds.campus ? looks.campus : looks.village;
const PLAN_GROUND = "#0e1320";
const salengPixels = [
  "....KKK....",
  "....KHK....",
  "..GGGMGGG..",
  "....#M#....",
  "....#D#....",
  ".#########.",
  ".#RWRWRWR#.",
  ".#RWRWRWR#.",
  ".#RWRWRWR#.",
  ".#RWRWRWR#.",
  ".#RWRWRWR#.",
  "K#RWRWRWR#K",
  "K#LMMMMML#K",
  "..##HHH##..",
];
const tukTukPalette = {
  "#": "#143338", H: "#ffce81", M: "#3d93b6", G: "#2b3038", K: "#1b252b",
  T: "#8bafd8", B: "#3f577e", L: "#ef715e", D: "#3a2c28", R: "#c8324f", W: "#f4f1e8",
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

function drawRoads(context, { roads, roadHalf, junctions, roundabouts, crossings }, look) {
  const border = look.edge;
  const shoulders = [[1.55, look.verge], [.38, border], [0, look.road]];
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
      box(context, look.dash, x - (horizontal ? 0 : .14), y - (horizontal ? .14 : 0),
        horizontal ? 2.25 : .28, horizontal ? .28 : 2.25);
    }
  }
  for (const [x, y, exits] of junctions) {
    for (const exit of exits) {
      const across = exit === "N" || exit === "S";
      const shift = (exit === "N" || exit === "W" ? -1 : 1) * (roadHalf - .7);
      for (let t = -roadHalf + 1.35; t <= roadHalf - 1.35; t += 1.35) {
        box(context, look.stopLine, x + (across ? t : shift), y + (across ? shift : t),
          across ? .52 : .7, across ? .7 : .52);
      }
    }
  }
  for (const crossing of crossings) {
    const acrossX = crossing.axis === "x";
    const { x, y } = crossing;
    box(context, look.crossing[0], x - (acrossX ? roadHalf : 1.13), y - (acrossX ? 1.13 : roadHalf),
      acrossX ? roadHalf * 2 : 2.26, acrossX ? 2.26 : roadHalf * 2);
    for (let offset = -roadHalf + .52; offset < roadHalf - .64; offset += 1.15) {
      box(context, look.crossing[1], x + (acrossX ? offset : -.91), y + (acrossX ? -.91 : offset),
        acrossX ? .57 : 1.82, acrossX ? 1.82 : .57);
    }
  }
  for (const { x, y, inner, outer, landmark } of roundabouts) {
    const lane = (inner + outer) / 2;
    context.strokeStyle = look.lane;
    context.lineWidth = .30;
    for (let angle = 0; angle < 2 * Math.PI; angle += Math.PI / 12) {
      context.beginPath();
      context.arc(x, y, lane, angle + .035, angle + .16);
      context.stroke();
    }
    circle(context, border, x, y, inner);
    circle(context, look.island[landmark], x, y, inner - .7);
    if (landmark === "pond") {
      circle(context, look.pond[2], x, y, inner - 1.65);
      circle(context, look.pond[1], x - .6, y + .5, inner - 2.6);
    }
  }
}

function drawBuilding(context, [x, y, w, h, tone, relief], look) {
  const [roof, rim, wall, service] = look.roofs[tone];
  box(context, look.apron, x - .75, y - .65, w + 1.9, h + 2.2);
  box(context, look.shade, x + .65, y + 1.05, w + relief, h + relief * .94);
  box(context, wall, x, y, w + relief * .56, h + relief * .75);
  for (let at = x + 1; at < x + w - .5; at += 2.1) {
    box(context, look.eaves, at, y + h + relief * .19, .72, .24);
  }
  box(context, roof, x, y, w, h);
  if (look.roofLight) box(context, look.roofLight, x + .05, y + .1, w - .1, h * .39);
  // A village roof has a ridge down the middle instead of a flat top.
  else box(context, rim, w > h ? x : x + w / 2 - .17, w > h ? y + h / 2 - .17 : y, w > h ? w : .34, w > h ? .34 : h);
  box(context, rim, x, y, w, .33);
  box(context, rim, x, y, .31, h);
  box(context, service, x + w * .62, y + h * .25, w * .25, h * .44);
  box(context, rim, x + w * .66, y + h * .29, w * .16, .29);
  box(context, wall, x + w * .2, y + h * .21, w * .23, .39);
  box(context, rim, x + w * .2, y + h * .21, w * .23, .15);
}

function drawTree(context, x, y, [shade, dark, mid, light]) {
  box(context, shade, x - .55, y - .3, 2.3, 1.8);
  box(context, dark, x - .8, y - .83, 1.75, 1.75);
  box(context, mid, x - .5, y - .96, 1.12, 1.52);
  box(context, light, x - .5, y - .78, .85, .66);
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
  const { width, height, parks, buildings, treeSpots, obstacles, marketStalls, shop, shopLot, dropPoints } = world;
  const look = lookOf(world);
  const canvas = document.createElement("canvas");
  const pixels = 5;
  canvas.width = width * pixels;
  canvas.height = height * pixels;
  const context = canvas.getContext("2d", { alpha: false });
  context.scale(pixels, pixels);
  box(context, look.ground, 0, 0, width, height);
  const { flecks, garden } = look;
  for (let i = 0; i < 800; i++) {
    const x = (i * 73 + i * i * 3) % width;
    const y = (i * 43 + i * i * 7) % height;
    box(context, flecks[i % 3 ? 0 : 1], x, y, 1.6 + i % 4, .55 + i % 3 * .38);
  }
  for (const { x, y, w, h } of parks) {
    box(context, garden[0], x, y, w, h);
    box(context, garden[1], x + .85, y + .85, w - 1.7, h - 1.7);
    box(context, garden[2], x + 1.5, y + h * .49, w - 3, 1.05);
    box(context, garden[2], x + w / 2, y + 1.5, 1.1, h - 3);
  }
  for (const { x, y, w, h } of world.ponds ?? []) {
    box(context, look.pond[0], x, y, w, h);
    box(context, look.pond[1], x + 1, y + 1, w - 2, h - 2);
    for (let offset = 3; offset < h - 2; offset += 4.5) {
      box(context, look.pond[2], x + 2 + (offset * 3 % (w - 9)), y + offset, 4.8, .45);
    }
  }
  drawRoads(context, world, look);
  if (detailed) {
    buildings.forEach((building) => drawBuilding(context, building, look));
    treeSpots.forEach(([x, y]) => drawTree(context, x, y, look.tree));
    obstacles.forEach((obstacle) => drawObstacle(context, obstacle));
    for (const { x, y, landmark } of world.roundabouts) {
      if (landmark === "tree" && look.dusk) circle(context, look.tree[2], x, y, 5.1);
    }
    marketStalls.forEach(([x, y, tone]) => box(context, look.roofs[tone][0], x - 1.8, y - 1.3, 3.6, 2.6));
    if (shopLot) {
      box(context, "#c8324f", shopLot.x, shopLot.y, shopLot.w, shopLot.h);
      for (let at = shopLot.y + .8; at < shopLot.y + shopLot.h; at += 1.6) box(context, "#f4f1e8", shopLot.x, at, shopLot.w, .8);
    }
  }

  // A worn patch where the car waits at the shop, and a pale strip in front of every customer's house.
  box(context, look.dash, shop.x - 1.9, shop.y + 2.1, 3.8, .3);
  for (const { x, y, house } of dropPoints) {
    const along = house === "N" || house === "S";
    box(context, look.dash, x - (along ? 2.2 : .15), y - (along ? .15 : 2.2), along ? 4.4 : .3, along ? .3 : 4.4);
  }
  return canvas;
}

// The small map is a plain plan: bare roads on a dark ground, so the route and the houses stand out.
function makePlan(world) {
  const road = "#39446e";
  const plan = {
    verge: "#1a2140", edge: "#1a2140", road, dash: road, stopLine: road, crossing: [road, road], lane: road,
    island: { tree: "#161c36", pond: "#1f4f5e", flag: "#161c36" }, pond: ["#18324a", "#1f4f5e", "#1f4f5e"],
  };
  const canvas = document.createElement("canvas");
  const pixels = 3;
  canvas.width = world.width * pixels;
  canvas.height = world.height * pixels;
  const context = canvas.getContext("2d", { alpha: false });
  context.scale(pixels, pixels);
  box(context, PLAN_GROUND, 0, 0, world.width, world.height);
  for (const { x, y, w, h } of world.parks) box(context, "#131b30", x, y, w, h);
  for (const { x, y, w, h } of world.ponds ?? []) box(context, plan.pond[0], x, y, w, h);
  drawRoads(context, world, plan);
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
    // Set by the page: called with the receipt of each delivery, and with the cause of each spill.
    this.onDeliver = null;
    this.onSpill = null;
    this.spill = createSpill();
    this.mapCanvas = mapCanvas;
    this.mapContext = mapCanvas.getContext("2d", { alpha: false });
    this.mapContext.imageSmoothingEnabled = false;
    this.mapVehicles = { tuktuk: vehicleSprite(salengPixels, tukTukPalette), car: vehicleSprite(carPixels, carPalette) };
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
    this.plan = makePlan(world);
    this.mapCanvas.height = name === "campus" ? 288 : 180;
    this.mapContext.imageSmoothingEnabled = false;
    this.look = lookOf(world);
    if (this.chase.gl) {
      this.chase.setScene(makeMap(world, false), {
        ...world, kerbs: world.kerbStrips, roofColors: this.look.roofs, campus: name === "campus", dusk: this.look.dusk,
      });
    }
    this.orders = createOrders({ dropPoints: world.dropPoints, menu: MENU });
    this.tuning ??= defaultTuning();
    this.reset();
  }

  reset() {
    const { shop } = this.world;
    this.x = shop.x;
    this.y = shop.y;
    this.heading = 0;
    this.cameraHeading = 0;
    this.state = "";
    this.setVehicle(this.vehicleType ?? "tuktuk");
    this.distance = 0;
    // Seconds of driving time since the car was last put back at the shop.
    this.clock = 0;
    this.orders.reset();
    this.spill.reset();
    this.route = null;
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
    // Swing of the hanging bags to the side and to the front, in radians, with their turn rates.
    this.bags = { side: 0, fore: 0, sideRate: 0, foreRate: 0 };
    this.drips = [];
    this.state = "";
    this.dirty = true;
  }

  // How the car answers a command, as set on the page. See tuning.js.
  setTuning(tuning) {
    this.tuning = tuning;
    if (!tuning.pedestrians && this.pedestrians.length) this.pedestrians = [];
    this.dirty = true;
  }

  setControl(speed, steer) {
    this.input = { speed, steer, time: performance.now() };
  }

  startTurnAround() {
    if (this.vehicleType !== "tuktuk" || this.turnTarget !== null) return;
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
    // The WebGL view keeps its pixel size on a wide screen. The plain canvas fallback draws fewer pixels.
    this.canvas.width = clamp(Math.round(width / 2.25), 240, this.chase.gl ? 1000 : 560);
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
    const curve = pace > .8 ? clamp(this.yawRate / pace, -.6, .6) : 0;
    let heading = this.heading;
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
    if (stopping) {
      this.speed = approach(this.speed, 0, STOP_BRAKE, 1e3, step);
    } else {
      const slowing = Math.abs(wanted) < Math.abs(this.speed) || wanted * this.speed < 0;
      const gain = slowing ? Math.max(SLOW_GAIN, tuning.acceleration * SLOW_SHARE) : tuning.acceleration;
      this.speed = approach(this.speed, wanted, gain, SPEED_EASE, step);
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
      Object.assign(this, { yawRate: 0, groundSpeed: 0, pressed: 0, touching: false });
      this.state = state;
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
    this.state = state;
    if (this.turnTarget !== null && this.heading >= this.turnTarget - 1e-7) {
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
    if (this.spaceTheme || !this.tuning.pedestrians) return false;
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
    const pace = Math.abs(this.viewSpeed);
    const slowingRate = -acceleration * Math.sign(this.viewSpeed);
    this.swingBags(elapsed, acceleration);
    const cause = this.spill.update({
      now: this.clock, impact: this.impact, deceleration: slowingRate, speed: pace,
      brakeSpeed: this.tuning.topSpeed / 3.6 * SPILL_SPEED_SHARE,
    });
    if (cause) {
      this.spillDrips();
      this.onSpill?.(cause);
    }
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

  // The bags hang from the roof rails. Cornering throws them outward, braking throws them forward,
  // and a hit gives them a kick; then they swing until they settle.
  swingBags(elapsed, acceleration) {
    const bags = this.bags;
    const sideways = this.speed * this.yawRate;
    const targets = { side: -Math.atan(sideways / BAG_SIDE_PULL), fore: Math.atan(-acceleration * Math.sign(this.speed || 1) / GRAVITY) };
    if (this.impact > 1) {
      bags.foreRate += this.impact * 1.1 * Math.sign(this.speed || 1);
      bags.sideRate += this.impact * .8 * (Math.random() - .5);
    }
    // Two half steps keep the swing steady when a frame runs long.
    for (let half = 0; half < 2; half++) {
      const step = elapsed / 2;
      for (const axis of ["side", "fore"]) {
        const rate = axis + "Rate";
        bags[rate] += (BAG_STIFFNESS * (targets[axis] - bags[axis]) - BAG_DAMPING * bags[rate]) * step;
        bags[axis] = clamp(bags[axis] + bags[rate] * step, -BAG_LIMIT, BAG_LIMIT);
        if (Math.abs(bags[axis]) === BAG_LIMIT) bags[rate] = 0;
      }
    }
    for (const axis of ["side", "fore"]) {
      if (Math.abs(bags[axis]) < .002 && Math.abs(bags[axis + "Rate"]) < .01) bags[axis] = bags[axis + "Rate"] = 0;
    }
    for (const drip of this.drips) {
      drip.vy -= GRAVITY * elapsed;
      drip.x += drip.vx * elapsed;
      drip.y += drip.vy * elapsed;
      drip.z += drip.vz * elapsed;
      drip.life -= elapsed;
    }
    this.drips = this.drips.filter((drip) => drip.life > 0 && drip.y > 0);
  }

  // Drops of curry fly out behind the car. They are only for show.
  spillDrips() {
    const sin = Math.sin(this.heading);
    const cos = Math.cos(this.heading);
    for (let index = 0; index < 14; index++) {
      const across = (Math.random() - .5) * 1.5;
      const back = 1.15 + Math.random() * .5;
      const push = this.speed * .5;
      this.drips.push({
        x: this.x + across * cos - back * sin, y: 1.25 + Math.random() * .4, z: this.y + across * sin + back * cos,
        vx: sin * push + (Math.random() - .5) * 2.6, vy: 1.4 + Math.random() * 2.2,
        vz: -cos * push + (Math.random() - .5) * 2.6, life: DRIP_LIFE, tone: index % 4,
      });
    }
  }

  // Cells of road between the car and the drop point, for the line on the small map. Found again
  // when the order changes or the car has moved on a few metres.
  findRoute() {
    const { point } = this.orders.current;
    const cell = 3;
    const from = [Math.round(this.x / cell), Math.round(this.y / cell)];
    const to = [Math.round(point.x / cell), Math.round(point.y / cell)];
    const fresh = this.route && this.route.point === point
      && Math.hypot(this.route.from[0] - from[0], this.route.from[1] - from[1]) < 2;
    if (fresh) return this.route.cells;
    const { isRoad, width, height } = this.world;
    const columns = Math.ceil(width / cell) + 1;
    const key = ([x, y]) => y * columns + x;
    // Searched from the house back to the car, so each cell remembers the next one toward the house.
    const next = new Map([[key(to), null]]);
    const queue = [to];
    for (let at = 0; at < queue.length && !next.has(key(from)); at++) {
      const [x, y] = queue[at];
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const step = [x + dx, y + dy];
        if (step[0] < 0 || step[1] < 0 || step[0] * cell > width || step[1] * cell > height
          || next.has(key(step)) || !isRoad(step[0] * cell, step[1] * cell)) continue;
        next.set(key(step), [x, y]);
        queue.push(step);
      }
    }
    const cells = [];
    for (let at = next.has(key(from)) ? from : null; at; at = next.get(key(at))) cells.push([at[0] * cell, at[1] * cell]);
    if (cells.length) cells[cells.length - 1] = [point.x, point.y];
    this.route = { point, from, cells };
    return cells;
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
      this.clock += elapsed;
      const receipt = this.orders.update({ x: this.x, y: this.y, now: this.clock, moved: this.distance > 0 });
      if (receipt) {
        this.dirty = true;
        this.onDeliver?.(receipt);
      }
      this.settleView(elapsed);
    }
    const swinging = this.bags.side || this.bags.fore || this.drips.length;
    const view = [this.x, this.y, this.heading, this.cameraHeading, this.wheelAngle, this.state,
      this.pitch, this.lean, this.shake, this.shownSpeed, this.brakeLight].join(":");
    // The marker over the drop point keeps moving, so a 3D view is drawn on every frame.
    if (this.dirty || pedestriansMoved || swinging || this.chase.gl || view !== this.view) {
      this.view = view;
      this.draw(now);
      this.dirty = false;
    }

    const speed = Math.round(this.shownSpeed * 3.6);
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

  draw(now = 0) {
    if (this.chase.gl) {
      this.chase.draw({
        x: this.x, z: this.y, heading: this.heading,
        vehicleType: this.vehicleType, cameraHeading: this.cameraHeading,
        wheelAngle: this.wheelAngle, wheelRotations: this.wheelRotations, braking: this.brakeLight,
        pitch: this.pitch, lean: this.lean, shake: this.shake, time: now / 1000,
        // 1 at the fastest a hand on the wheel can ask for, 60% of the top speed.
        pace: Math.min(1, this.shownSpeed / (this.tuning.topSpeed / 3.6 * .6)),
        pedestrians: this.pedestrians,
        spaceTheme: this.spaceTheme,
        bags: this.bags, drips: this.drips, dropPoint: this.orders.current.point,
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
    const look = this.look;
    const scale = Math.min(width / world.width, height / world.height);
    const offsetX = Math.round((width - world.width * scale) / 2);
    const offsetY = Math.round((height - world.height * scale) * .46);
    box(context, inset ? PLAN_GROUND : look.frame, 0, 0, width, height);
    context.drawImage(inset ? this.plan : this.map, offsetX, offsetY, Math.round(world.width * scale), Math.round(world.height * scale));
    const place = (x, y) => [offsetX + x * scale, offsetY + y * scale];
    const order = this.orders.current;

    // The way to the house, then every house as a dot with the one that ordered lit up.
    const route = this.findRoute();
    if (route.length > 1) {
      context.strokeStyle = "#ffc94a";
      context.lineWidth = Math.max(3, scale * 1.6);
      context.lineJoin = context.lineCap = "round";
      context.beginPath();
      context.moveTo(...place(this.x, this.y));
      for (const [x, y] of route.slice(1)) context.lineTo(...place(x, y));
      context.stroke();
    }
    const dot = Math.max(3, Math.round(scale * 2.2));
    for (const point of world.dropPoints) {
      const [px, py] = place(point.x, point.y);
      const ordered = point === order.point;
      const size = ordered ? dot * 2 : dot;
      box(context, look.labelBox, px - size / 2 - 1, py - size / 2 - 1, size + 2, size + 2);
      box(context, ordered ? "#ffc94a" : "#aeb7d0", px - size / 2, py - size / 2, size, size);
    }
    const [shopX, shopY] = place(world.shop.x, world.shop.y);
    box(context, look.labelBox, shopX - dot - 1, shopY - dot - 1, dot * 2 + 2, dot * 2 + 2);
    box(context, "#ff6b57", shopX - dot, shopY - dot, dot * 2, dot * 2);

    const minimumLabel = !inset ? 10 : campus ? 17 : 12;
    const labelSize = Math.max(minimumLabel, Math.round(scale * 7));
    context.font = `bold ${labelSize}px system-ui`;
    context.textAlign = "center";
    // The small map has the name of the house under it. The full map names the house and the landmarks.
    const labels = inset ? [] : [{ ...order.point, label: order.point.name, lit: true }, ...world.landmarks];
    for (const { x, y, label, lit } of labels) {
      const [px, py] = place(x, y);
      const labelWidth = context.measureText(label).width + 8;
      const labelX = clamp(px, labelWidth / 2 + 1, width - labelWidth / 2 - 1);
      const labelY = py - 5 * scale < labelSize + 2 ? py + 5 * scale + labelSize : py - 5 * scale;
      box(context, look.labelBox, labelX - labelWidth / 2, labelY - labelSize, labelWidth, labelSize + 4);
      context.fillStyle = lit ? "#ffe7a8" : "#f4f7f9";
      context.fillText(label, labelX, labelY);
    }

    for (const person of this.pedestrians) {
      const size = Math.max(2, Math.round(scale * .73));
      box(context, "#f4f1e8", Math.round(offsetX + person.x * scale - size / 2),
        Math.round(offsetY + person.y * scale - size / 2), size, size);
    }

    const x = Math.round(offsetX + this.x * scale);
    const y = Math.round(offsetY + this.y * scale);
    if (inset) {
      // On the small map the car is an arrowhead, large enough to find at a glance.
      context.save();
      context.translate(x, y);
      context.rotate(this.heading);
      for (const [size, color] of [[1.45, PLAN_GROUND], [1, "#4cc9dc"]]) {
        context.fillStyle = color;
        context.beginPath();
        context.moveTo(0, -8 * size);
        context.lineTo(6 * size, 7 * size);
        context.lineTo(0, 3 * size);
        context.lineTo(-6 * size, 7 * size);
        context.fill();
      }
      context.restore();
      return;
    }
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
