// Presentation layer for the brand: start screen, the order card, gauges, moving sky, speed, brake and
// spill effects, receipts. It reads the simulator's state every frame and never changes how the car drives.

// The gauge ends at this share of the top speed set on the page: the fastest the hand controls ask for.
const GAUGE_SHARE = .75;
// How long a command stays in force without a new one, as in the simulator.
const COMMAND_LIFE = 300;
// Screen pixels per sky pixel, to match the chunky pixels of the 3D view.
const SKY_PIXEL = 4;
const CLOUD_DRIFT = 5;
const SPEED_PIXEL = 3;
const driveCodes = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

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
// and clouds that also drift. At dusk the sun sits low, the clouds are dark against the last light and
// the first stars are out. Returns how many screen pixels the sky moves per radian of turn.
function paintSky(sky, stage, dusk) {
  const { width: stageWidth, height: stageHeight } = stage.getBoundingClientRect();
  if (!stageWidth || !stageHeight) return 0;
  const focal = stageWidth / stageHeight < 1 ? 1.30 : 1.68;
  const perRadian = focal * stageHeight / 2;
  const width = Math.max(64, Math.round(2 * Math.PI * perRadian / SKY_PIXEL));
  const height = Math.max(16, Math.round(sky.clientHeight / SKY_PIXEL));

  const [sunCanvas, sun] = strip(width, height);
  const sunX = Math.round((stageWidth / 2 + .52 * perRadian) / SKY_PIXEL) % width;
  const sunY = Math.round(height * (dusk ? .86 : .40));
  if (dusk) {
    const next = randomFrom(5);
    for (let star = 0; star < Math.round(width / 5); star++) {
      sun.fillStyle = ["#f4f1e8", "#aeb7d0", "#ffe7a8"][star % 3];
      sun.fillRect(Math.floor(next() * width), Math.floor(next() ** 1.6 * height * .7), 1, 1);
    }
  }
  for (const [radius, color] of dusk ? [[13, "#ffb3472e"], [8, "#ffc94a66"], [5, "#ffe7a8"]] : [[9, "#ffe9b026"], [5, "#fff2c8"]]) {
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
      clouds.fillStyle = dusk ? (row ? "#3d2d5ccc" : "#7d4660cc") : row ? "#eef4eae6" : "#bccdcbe6";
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

export function attachHud(simulator) {
  const stage = element("race-view");
  const sky = element("sky");
  const stillMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const toggle = element("camera-toggle");
  const plate = element("command");
  const alert = element("sim-alert");
  const ignition = element("ignition");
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
  const orderCard = document.querySelector(".order");
  const orderProgress = element("order-progress");
  const uncleSays = element("uncle-says");
  const receipt = element("receipt");
  const deliveredLog = element("delivered-log");
  const cards = [...document.querySelectorAll("[data-cmd]")];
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
    // Once the road is in view, Uncle Tong hands over the first order.
    setTimeout(announce, 1100);
  }
  element("ignition-keys").addEventListener("click", () => {
    startDrive();
    toggle.focus({ preventScroll: true });
  });
  window.addEventListener("keydown", (event) => {
    if (driveCodes.has(event.code) && !event.ctrlKey && !event.metaKey && !event.altKey) startDrive();
  });
  const cameraState = element("camera-state");
  new MutationObserver(() => {
    if (cameraState.dataset.live === "true") startDrive();
  }).observe(cameraState, { attributes: true, attributeFilter: ["data-live"] });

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

  // ---- Sky: dusk over the village, daylight over the campus ----
  const isDusk = () => stage.dataset.map !== "campus";
  let skyPerRadian = paintSky(sky, stage, isDusk());
  let skyTimer = 0;
  new ResizeObserver(() => {
    clearTimeout(skyTimer);
    skyTimer = setTimeout(() => { skyPerRadian = paintSky(sky, stage, isDusk()); }, 150);
  }).observe(stage);
  new MutationObserver(() => { skyPerRadian = paintSky(sky, stage, isDusk()); })
    .observe(stage, { attributes: true, attributeFilter: ["data-map"] });

  element("reset-course").addEventListener("click", () => {
    if (stage.dataset.phase === "drive") restart(stage, "is-wiping");
  });

  // ---- Uncle Tong: one line at a time, in a bubble beside the road ----
  let quiet = 0;
  function say(line, seconds) {
    uncleSays.textContent = line;
    uncleSays.hidden = false;
    restart(uncleSays, "is-fresh");
    clearTimeout(quiet);
    quiet = setTimeout(() => { uncleSays.hidden = true; }, seconds * 1000);
  }
  const from = (lines) => lines[Math.floor(Math.random() * lines.length)];
  const spilled = {
    bump: ["เบา ๆ หน่อย แกงหก!", "โอ๊ย ชนอีกแล้ว แกงกระฉอกหมด", "ขับดี ๆ สิ ถุงจะแตกเอา"],
    brake: ["เบรกเบา ๆ หน่อย แกงหก!", "เบรกแรงไป แกงกระฉอกแล้ว", "ค่อย ๆ เบรกสิ ถุงแกว่งหมดแล้ว"],
  };
  simulator.onSpill = (cause) => {
    say(from(spilled[cause]), 2.8);
    if (!stillMotion.matches) restart(stage, "is-spilling");
  };

  // ---- The order card, and the receipts of what has been delivered ----
  const shortTime = (seconds) => {
    const whole = Math.round(seconds);
    return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0");
  };
  // The letter that stands for the customer: the first one after the kind of place, with its vowel.
  const initialOf = (name) => name.replace(/^(บ้าน|ถนน|ทาง|ข้าง|ลาน|สนาม|ริม)/, "").match(/[เแโใไ]?[ก-ฮ]/)?.[0] ?? name[0];
  const shown = { order: null, far: 1 };
  function showOrder() {
    const { number, point, dish, bags } = shown.order = simulator.orders.current;
    shown.far = Math.max(1, Math.hypot(point.x - simulator.x, point.y - simulator.y));
    element("order-number").textContent = number;
    element("order-house").textContent = point.name;
    element("order-initial").textContent = initialOf(point.name);
    element("order-dish").textContent = `${dish} ${bags} ถุง`;
    element("goal-name").textContent = point.name;
    restart(orderCard, "is-new");
    if (stage.dataset.phase === "drive") announce();
  }
  function announce() {
    const { point, dish, bags } = simulator.orders.current;
    say(`${point.name}สั่ง${dish} ${bags} ถุง ไปส่งหน่อย`, 4.5);
  }
  function showLog() {
    element("delivered-count").textContent = simulator.orders.delivered;
    deliveredLog.replaceChildren(...simulator.orders.log.map(({ point, dish, seconds }) => {
      const row = document.createElement("li");
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("aria-hidden", "true");
      icon.append(Object.assign(document.createElementNS("http://www.w3.org/2000/svg", "use")));
      icon.firstChild.setAttribute("href", "#tick");
      const text = document.createElement("p");
      text.append(Object.assign(document.createElement("strong"), { textContent: point.name }), " ",
        Object.assign(document.createElement("span"), { textContent: dish }));
      row.append(icon, text, Object.assign(document.createElement("time"), { textContent: shortTime(seconds) }));
      return row;
    }));
  }
  let receiptTimer = 0;
  simulator.onDeliver = ({ point, dish, seconds }) => {
    element("receipt-house").textContent = point.name;
    element("receipt-detail").textContent = `${dish} ใช้เวลา ${shortTime(seconds)}`;
    receipt.hidden = false;
    restart(receipt, "is-fresh");
    clearTimeout(receiptTimer);
    receiptTimer = setTimeout(() => { receipt.hidden = true; }, 4500);
    showLog();
  };

  // ---- Per-frame readouts ----
  let previous = performance.now();
  let steerShown = 0;
  let shaking = false;
  let cloudShift = 0;
  function frame(now) {
    const elapsed = clamp((now - previous) / 1000, 0, .1);
    previous = now;

    const kmh = simulator.shownSpeed * 3.6;
    const topKmh = simulator.tuning.topSpeed;
    const pace = clamp(kmh / (topKmh * GAUGE_SHARE), 0, 1);
    drawSpeedLines(stillMotion.matches ? 0 : clamp((pace - .3) / .6, 0, 1), elapsed);
    write(gaugeFill, "stroke-dashoffset", (100 - pace * 100).toFixed(1));
    write(gaugeMarker, "transform", `rotate(${(pace * 240 - 30).toFixed(1)}deg)`);

    const live = now - simulator.input.time < COMMAND_LIFE;
    const steer = live ? clamp(simulator.input.steer, -1, 1) : 0;
    steerShown += (steer - steerShown) * (1 - Math.exp(-elapsed * 14));
    write(steerDial, "--steer", steerShown.toFixed(3));

    [simulator.speed + simulator.spin, simulator.speed - simulator.spin].forEach((wheel, index) => {
      // Square root scale, so the slow counter-rotation of a turn on the spot still shows.
      write(bars[index], "--v", (Math.sign(wheel) * Math.sqrt(Math.min(1, Math.abs(wheel) * 3.6 / topKmh))).toFixed(2));
    });

    // Moved in whole sky pixels: it stays crisp, and a parked car repaints the sky about once a second.
    cloudShift += CLOUD_DRIFT * elapsed;
    const snap = (value) => Math.round(value / SKY_PIXEL) * SKY_PIXEL;
    const turned = -simulator.cameraHeading * skyPerRadian;
    write(sky, "background-position", `${snap(turned - cloudShift)}px 0, ${snap(turned)}px 0`);

    // A new order, or a fresh start, shows on the card. A count that fell back means the course was reset.
    const orders = simulator.orders;
    if (orders.current !== shown.order) {
      if (orders.delivered === 0) {
        showLog();
        receipt.hidden = true;
      }
      showOrder();
    }
    // The arrow turns with the camera, so it always points the way to steer.
    const goal = orders.current.point;
    const away = Math.hypot(goal.x - simulator.x, goal.y - simulator.y);
    const bearing = Math.atan2(goal.x - simulator.x, simulator.y - goal.y) - simulator.cameraHeading;
    write(goalArrow, "--bearing", bearing.toFixed(2));
    const awayText = String(Math.round(away));
    if (goalDistance.textContent !== awayText) goalDistance.textContent = awayText;
    shown.far = Math.max(shown.far, away);
    write(orderProgress, "--done", clamp(1 - away / shown.far, 0, 1).toFixed(3));

    const braking = simulator.brakeLight;
    if (stage.dataset.brake !== String(braking)) stage.dataset.brake = braking;
    const shakingNow = simulator.shake > .3;
    if (shakingNow && !shaking) restart(stage, "is-jolted");
    shaking = shakingNow;

    if (!clipHold.hidden) write(holdRing, "--hold", (clipProgress.value / clipProgress.max).toFixed(2));

    const clock = clockText(orders.elapsed(simulator.clock));
    if (runTime.textContent !== clock) runTime.textContent = clock;

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
