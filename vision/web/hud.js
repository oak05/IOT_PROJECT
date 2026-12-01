// Presentation layer for the brand: start screen, gauges, moving sky, speed and brake effects, finish screen.
// It reads the simulator's state every frame and never changes how the car drives.

const GAUGE_TOP_KMH = 70;
// The simulator's forward speed limit in m/s, used to scale the wheel bars.
const WHEEL_TOP = 18.5;
// How long a command stays in force without a new one, as in the simulator.
const COMMAND_LIFE = 300;
// Screen pixels per sky pixel, to match the chunky pixels of the 3D view.
const SKY_PIXEL = 4;
const CLOUD_DRIFT = 5;
const SPEED_PIXEL = 3;
const driveCodes = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

import { goal } from "./world.js";

const element = (id) => document.getElementById(id);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

// Small repeatable random source, so the sky looks the same on every load.
function randomFrom(seed) {
  return () => {
    seed = seed + 0x6d2b79f5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function clockText(seconds) {
  const minutes = Math.floor(seconds / 60);
  return minutes + ":" + (seconds - minutes * 60).toFixed(1).padStart(4, "0");
}

function restart(target, name) {
  target.classList.remove(name);
  void target.offsetWidth;
  target.classList.add(name);
}

function strip(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return [canvas, canvas.getContext("2d")];
}

// Paint one full turn of sky as two tiling strips: a sun that only moves when the camera turns,
// and clouds that also drift. Returns how many screen pixels the sky moves per radian of turn.
function paintSky(sky, stage) {
  const { width: stageWidth, height: stageHeight } = stage.getBoundingClientRect();
  if (!stageWidth || !stageHeight) return 0;
  const focal = stageWidth / stageHeight < 1 ? 1.30 : 1.68;
  const perRadian = focal * stageHeight / 2;
  const width = Math.max(64, Math.round(2 * Math.PI * perRadian / SKY_PIXEL));
  const height = Math.max(16, Math.round(sky.clientHeight / SKY_PIXEL));

  const [sunCanvas, sun] = strip(width, height);
  const sunX = Math.round((stageWidth / 2 + .52 * perRadian) / SKY_PIXEL) % width;
  const sunY = Math.round(height * .40);
  for (const [radius, color] of [[9, "#ffe9b026"], [5, "#fff2c8"]]) {
    sun.fillStyle = color;
    for (let y = -radius; y <= radius; y++) {
      const half = Math.floor(Math.sqrt(radius ** 2 - y ** 2));
      sun.fillRect(sunX - half, sunY + y, half * 2 + 1, 1);
    }
  }

  const [cloudCanvas, clouds] = strip(width, height);
  const next = randomFrom(11);
  for (let index = 0; index < Math.round(width / 34); index++) {
    const left = Math.round(next() * width);
    const base = Math.round((.2 + next() * .62) * height);
    let span = Math.round(18 + next() * 30);
    let inset = 0;
    for (let row = 0; row < 4 && span > 5; row++) {
      clouds.fillStyle = row ? "#eef4eae6" : "#bccdcbe6";
      // Drawn twice so a cloud crossing the right edge carries on at the left.
      for (const x of [left + inset, left + inset - width]) clouds.fillRect(x, base - row * 3, span, 3);
      const trim = 3 + Math.floor(next() * 5);
      inset += trim - Math.floor(next() * 2);
      span -= trim * 2;
    }
  }
  sky.style.backgroundImage = `url(${cloudCanvas.toDataURL()}), url(${sunCanvas.toDataURL()})`;
  sky.style.backgroundSize = `${width * SKY_PIXEL}px ${height * SKY_PIXEL}px`;
  return perRadian;
}

// Short streaks flying out from the vanishing point. `strength` runs from 0 (none) to 1.
function speedLines(canvas) {
  const context = canvas.getContext("2d");
  const lines = Array.from({ length: 64 }, () => ({
    angle: Math.random() * 2 * Math.PI, reach: .35 + Math.random() * .9, pace: .7 + Math.random() * .9,
  }));
  let drawn = false;
  return (strength, elapsed) => {
    const width = Math.round(canvas.clientWidth / SPEED_PIXEL);
    const height = Math.round(canvas.clientHeight / SPEED_PIXEL);
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    if (!drawn && strength <= 0) return;
    context.clearRect(0, 0, width, height);
    drawn = strength > 0;
    const span = Math.hypot(width, height) / 2;
    for (const line of lines) {
      line.reach += line.pace * (1.1 + strength * 2.2) * elapsed;
      if (line.reach > 1.25) Object.assign(line, { reach: .36 + Math.random() * .25, angle: Math.random() * 2 * Math.PI });
      const from = line.reach * span;
      const to = from + span * (.04 + strength * .13) * line.reach;
      const x = Math.cos(line.angle);
      const y = Math.sin(line.angle);
      // Faint near the middle of the view, where the car is, and stronger toward the edges.
      context.strokeStyle = `rgb(247 239 220 / ${(strength * clamp((line.reach - .36) * 2.4, 0, 1) * .9).toFixed(2)})`;
      context.beginPath();
      context.moveTo(width / 2 + x * from, height * .52 + y * from);
      context.lineTo(width / 2 + x * to, height * .52 + y * to);
      context.stroke();
    }
  };
}

function confetti(canvas) {
  const { width, height } = canvas.getBoundingClientRect();
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  const style = getComputedStyle(canvas);
  const colors = ["--plate", "--teal", "--coral", "--cream"].map((name) => style.getPropertyValue(name).trim());
  const pieces = Array.from({ length: 240 }, (_, index) => {
    const fromLeft = index % 2 === 0;
    return {
      x: fromLeft ? -10 : width + 10, y: height * (.6 + Math.random() * .35),
      vx: (fromLeft ? 1 : -1) * (width * .15 + Math.random() * width * .55), vy: -(height * .55 + Math.random() * height * .85),
      wait: index % 3 === 0 ? .45 : 0,
      size: 5 + Math.random() * 7, turn: Math.random() * 6.3, spin: (Math.random() - .5) * 14,
      color: colors[index % colors.length],
    };
  });
  let previous = performance.now();
  const began = previous;
  const run = (now) => {
    const step = Math.min(.05, (now - previous) / 1000);
    previous = now;
    context.clearRect(0, 0, width, height);
    for (const piece of pieces) {
      // A third of the pieces hold back for a second volley.
      piece.wait -= step;
      if (piece.wait > 0) continue;
      piece.vy += height * 1.25 * step;
      piece.vx *= Math.exp(-step * .9);
      piece.x += piece.vx * step;
      piece.y += piece.vy * step;
      piece.turn += piece.spin * step;
      context.save();
      context.translate(piece.x, piece.y);
      context.rotate(piece.turn);
      context.fillStyle = piece.color;
      // Squashing the width with the spin makes a flat piece look like it tumbles.
      context.fillRect(-piece.size / 2 * Math.cos(piece.turn * 1.7), -piece.size * .3, piece.size * Math.cos(piece.turn * 1.7), piece.size * .6);
      context.restore();
    }
    if (now - began < 4600 && !canvas.closest("[hidden]")) requestAnimationFrame(run);
    else context.clearRect(0, 0, width, height);
  };
  requestAnimationFrame(run);
}

export function attachHud(simulator) {
  const stage = element("race-view");
  const sky = element("sky");
  const toggle = element("camera-toggle");
  const plate = element("command");
  const alert = element("sim-alert");
  const ignition = element("ignition");
  const finish = element("finish");
  const clipHold = element("clip-hold");
  const clipProgress = element("clip-progress");
  const holdRing = clipHold.querySelector(".hold-ring");
  const gaugeFill = element("gauge-fill");
  const gaugeMarker = element("gauge-marker");
  const steerDial = element("steer-dial");
  const bars = [element("left-bar"), element("right-bar")];
  const runTime = element("run-time");
  const goalArrow = element("goal-arrow");
  const goalDistance = element("goal-distance");
  const cards = [...document.querySelectorAll("[data-cmd]")];
  const stillMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const drawSpeedLines = speedLines(element("speed-lines"));

  // Writing a style only when its text changes keeps the frame loop from dirtying layout for nothing.
  const written = new Map();
  const write = (target, name, value) => {
    const key = target.id + name;
    if (written.get(key) === value) return;
    written.set(key, value);
    target.style.setProperty(name, value);
  };

  // ---- Start screen ----
  function startDrive() {
    if (stage.dataset.phase === "drive") return;
    stage.dataset.phase = "drive";
    restart(stage, "is-wiping");
    ignition.classList.add("is-leaving");
    setTimeout(() => { ignition.hidden = true; }, 600);
  }
  element("ignition-camera").addEventListener("click", () => {
    startDrive();
    toggle.focus({ preventScroll: true });
    toggle.click();
  });
  element("ignition-keys").addEventListener("click", () => {
    startDrive();
    toggle.focus({ preventScroll: true });
  });
  window.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.target.closest?.("select, input, textarea")) return;
    if (driveCodes.has(event.code)) startDrive();
  });
  new MutationObserver(() => {
    if (toggle.dataset.running === "true") startDrive();
  }).observe(toggle, { attributes: true, attributeFilter: ["data-running"] });

  // ---- Switches: each one drives the select the app listens to ----
  for (const group of document.querySelectorAll(".segments[data-for]")) {
    const select = element(group.dataset.for);
    group.addEventListener("change", ({ target }) => {
      select.value = target.value;
      select.dispatchEvent(new Event("change"));
    });
    // The app sets its starting values after this runs, so match the switch to them a moment later.
    requestAnimationFrame(() => {
      for (const option of group.querySelectorAll("input")) option.checked = option.value === select.value;
    });
  }

  // ---- Camera box: take the shape of the picture the camera sends ----
  const camera = element("camera");
  const fitCamera = () => {
    if (camera.videoWidth) element("camera-view").style.setProperty("--camera-ratio", `${camera.videoWidth} / ${camera.videoHeight}`);
  };
  camera.addEventListener("loadedmetadata", fitCamera);
  camera.addEventListener("resize", fitCamera);

  // ---- Command plate and the matching row of the guide ----
  function showCommand() {
    const command = plate.dataset.command;
    for (const card of cards) card.classList.toggle("is-active", card.dataset.cmd === command);
    restart(plate, "is-stamped");
  }
  new MutationObserver(showCommand).observe(plate, { attributes: true, attributeFilter: ["data-command"] });
  showCommand();

  // ---- Alerts: the app writes one line, shown here as a headline and what to do about it ----
  new MutationObserver(() => {
    if (alert.firstElementChild || !alert.textContent) return;
    const [headline, advice] = alert.textContent.split(" · ");
    const text = document.createElement("div");
    text.append(Object.assign(document.createElement("b"), { textContent: headline }));
    if (advice) text.append(Object.assign(document.createElement("small"), { textContent: advice }));
    alert.replaceChildren(text);
  }).observe(alert, { childList: true });

  // ---- The space theme recolours the whole brand, not just the road ----
  new MutationObserver(() => {
    if (stage.dataset.theme) document.documentElement.dataset.theme = stage.dataset.theme;
    else delete document.documentElement.dataset.theme;
  }).observe(stage, { attributes: true, attributeFilter: ["data-theme"] });

  // ---- Sky ----
  let skyPerRadian = paintSky(sky, stage);
  let skyTimer = 0;
  new ResizeObserver(() => {
    clearTimeout(skyTimer);
    skyTimer = setTimeout(() => { skyPerRadian = paintSky(sky, stage); }, 150);
  }).observe(stage);

  // ---- Finish screen ----
  const trip = { time: 0, top: 0, distance: 0, shown: false };
  let trips = 0;
  element("finish-again").addEventListener("click", () => element("reset-course").click());
  element("reset-course").addEventListener("click", () => {
    if (stage.dataset.phase === "drive") restart(stage, "is-wiping");
  });
  function showFinish() {
    trip.shown = true;
    // A short beat first, so the car is seen rolling over the line.
    setTimeout(() => {
      if (simulator.state !== "finished") return;
      element("finish-run").textContent = ++trips;
      element("finish-time").textContent = clockText(trip.time);
      element("finish-distance").textContent = Math.floor(simulator.distance) + " ม.";
      element("finish-top").textContent = Math.round(trip.top) + " กม./ชม.";
      finish.hidden = false;
      element("finish-again").focus({ preventScroll: true });
      if (!stillMotion.matches) confetti(element("confetti"));
    }, 450);
  }

  // ---- Per-frame readouts ----
  let previous = performance.now();
  let steerShown = 0;
  let shaking = false;
  let cloudShift = 0;
  function frame(now) {
    const elapsed = clamp((now - previous) / 1000, 0, .1);
    previous = now;

    const kmh = simulator.shownSpeed * 3.6;
    const pace = clamp(kmh / GAUGE_TOP_KMH, 0, 1);
    drawSpeedLines(stillMotion.matches ? 0 : clamp((pace - .3) / .6, 0, 1), elapsed);
    write(gaugeFill, "stroke-dashoffset", (100 - pace * 100).toFixed(1));
    write(gaugeMarker, "transform", `rotate(${(pace * 240 - 30).toFixed(1)}deg)`);

    const live = now - simulator.input.time < COMMAND_LIFE && simulator.state !== "finished";
    const steer = live ? clamp(simulator.input.steer, -1, 1) : 0;
    steerShown += (steer - steerShown) * (1 - Math.exp(-elapsed * 14));
    write(steerDial, "--steer", steerShown.toFixed(3));

    [simulator.speed + simulator.spin, simulator.speed - simulator.spin].forEach((wheel, index) => {
      // Square root scale, so the slow counter-rotation of a turn on the spot still shows.
      write(bars[index], "--v", (Math.sign(wheel) * Math.sqrt(Math.min(1, Math.abs(wheel) / WHEEL_TOP))).toFixed(2));
    });

    // Moved in whole sky pixels: it stays crisp, and a parked car repaints the sky about once a second.
    cloudShift += CLOUD_DRIFT * elapsed;
    const snap = (value) => Math.round(value / SKY_PIXEL) * SKY_PIXEL;
    const turned = -simulator.cameraHeading * skyPerRadian;
    write(sky, "background-position", `${snap(turned - cloudShift)}px 0, ${snap(turned)}px 0`);

    // The arrow turns with the camera, so it always points the way to steer.
    const away = Math.hypot(goal.x - simulator.x, goal.y - simulator.y);
    const bearing = Math.atan2(goal.x - simulator.x, simulator.y - goal.y) - simulator.cameraHeading;
    write(goalArrow, "--bearing", bearing.toFixed(2));
    const awayText = Math.round(away) + " ม.";
    if (goalDistance.textContent !== awayText) goalDistance.textContent = awayText;

    const braking = simulator.brakeLight && simulator.state !== "finished";
    if (stage.dataset.brake !== String(braking)) stage.dataset.brake = braking;
    const shakingNow = simulator.shake > .3;
    if (shakingNow && !shaking) restart(stage, "is-jolted");
    shaking = shakingNow;

    if (!clipHold.hidden) write(holdRing, "--hold", (clipProgress.value / clipProgress.max).toFixed(2));

    // A drop in distance means the course was reset.
    const finished = simulator.state === "finished";
    if (simulator.distance < trip.distance || (trip.shown && !finished)) {
      Object.assign(trip, { time: 0, top: 0, shown: false });
      finish.hidden = true;
    }
    trip.distance = simulator.distance;
    if (!finished && simulator.distance > 0) trip.time += elapsed;
    trip.top = Math.max(trip.top, kmh);
    const clock = clockText(trip.time);
    if (runTime.textContent !== clock) runTime.textContent = clock;
    if (finished && !trip.shown) showFinish();

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
