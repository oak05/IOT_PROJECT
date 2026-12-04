import { DrivingSimulator } from "./simulator.js";
import { cleanTuning, defaultTuning, readTuning, settings } from "./tuning.js";
import { paintSpaceSky } from "./chase-view.js";
import { attachHud } from "./hud.js";

const commands = {
  FORWARD: "เดินหน้า",
  LEFT: "หมุนซ้าย",
  RIGHT: "หมุนขวา",
  REVERSE: "ถอยหลัง",
  TURN_AROUND: "กำลังกลับรถ",
  STOP: "หยุด",
  MANEUVER_UTURN: "กลับรถ 180°",
  MANEUVER_SQUARE: "วิ่งสี่เหลี่ยม",
  MANEUVER_EIGHT: "วิ่งเลข 8",
};
const carTurns = { LEFT: "เลี้ยวซ้าย", RIGHT: "เลี้ยวขวา" };

const gestureLabels = {
  "No hand": "ไม่พบมือ",
  "Multiple hands": "พบหลายมือ",
  "Two fingers": "ชี้สองนิ้ว",
  "Back of hand": "แบมือเห็นหลังมือ",
  "Palm facing camera": "แบมือเห็นฝ่ามือ",
  "Open hand": "แบมือ ด้านมือไม่ชัด",
  "One hand": "เห็นมือข้างเดียว",
  "Wheel grip": "จับพวงมาลัย",
  "Both backs of hands": "เห็นหลังมือทั้งสอง",
  "Wheel waiting": "รอท่าพวงมาลัย",
  "Wheel too close": "ขยับมือให้ห่างกัน",
  "Thumbs together": "นิ้วโป้งประกบกัน",
  "Hands together": "มือชิดกัน · ค้าง 1 วิ เดินหน้าอัตโนมัติ",
  "Thumbs approaching": "กำลังประกบนิ้วโป้ง",
  "Speed up thumb": "โป้งขึ้น · เพิ่มความเร็วอัตโนมัติ",
  "Slow down thumb": "คว่ำโป้ง",
  "Gojo pose": "ท่า Gojo",
  Closed_Fist: "กำมือ",
  Thumb_Down: "คว่ำโป้ง · กลับรถ 180°",
  Pointing_Up: "ชูนิ้วชี้ · วิ่งสี่เหลี่ยม",
  ILoveYou: "ชูโป้ง-ชี้-ก้อย · วิ่งเลข 8",
  Unrecognized: "อ่านท่าไม่ได้",
};
const fingerDirections = { left: "ซ้าย", right: "ขวา", up: "ขึ้น", back_of_hand: "หลังมือเข้ากล้อง" };
const element = (id) => document.getElementById(id);
const toggle = element("camera-toggle");
const ignitionCamera = element("ignition-camera");
const cameraErrors = [element("error"), element("ignition-error")];
const controlMode = element("control-mode");
const vehicleType = element("vehicle-type");
const video = element("camera");
const overlay = element("hand-axis");
const overlayContext = overlay.getContext("2d");
const raceView = element("race-view");
const spaceClose = element("space-close");
const clipOverlay = element("clip-overlay");
const clip = element("gojo-clip");
const clipClose = element("clip-close");
const clipPlay = element("clip-play");
const clipHold = element("clip-hold");
const clipProgress = element("clip-progress");
const autoForward = element("auto-forward");
const autoForwardStatus = element("auto-forward-status");
const autoForwardProgress = element("auto-forward-progress");
const autoForwardSpeed = element("auto-forward-speed");
const clipHoldTime = 2000;
const maxGojoFrameGap = 260;
const turnHoldTime = 600;
const turnReleaseTime = 220;
const maxTurnFrameGap = 260;
const thumbDown = "Slow down thumb";
const capture = document.createElement("canvas");
const captureContext = capture.getContext("2d", { alpha: false });
const frameInterval = 1000 / 24;
const maxFrameBytes = 256 * 1024;
let session = null;
let autoStartOnView = true;
let clipPlayback = 0;
let beforeClipFocus;
paintSpaceSky(element("space-sky"));
const simulator = new DrivingSimulator(element("race-canvas"), element("mini-map"), ({ speed, distance, heading, leftWheel, rightWheel, wheelDegrees, state }) => {
  element("sim-speed").textContent = speed;
  element("distance").textContent = distance + " ม.";
  element("heading").textContent = heading;
  wheelStatus("left-wheel", leftWheel);
  wheelStatus("right-wheel", rightWheel);
  element("wheel-angle").textContent = angleText(wheelDegrees);
  const alert = element("sim-alert");
  if (alert.dataset.state !== state) {
    alert.dataset.state = state;
    alert.hidden = !state;
    alert.textContent = {
      braking: "เบรกอัตโนมัติ · เลี้ยวหลบหรือถอยหลัง",
      pedestrian: "หยุดให้คนข้ามถนน",
      curb: "ชนขอบถนน · เลี้ยวออกหรือถอยหลัง",
      bump: "ชนสิ่งกีดขวาง · เลี้ยวออกหรือถอยหลัง",
      timeout: "สัญญาณคำสั่งขาด · รถหยุด",
    }[state] ?? "";
  }
});
attachHud(simulator);

function resetCourse() {
  if (session?.turnAround?.startedAt != null) session.turnAround.latched = true;
  if (!autoForward.hidden) cancelAutoForward();
  closeClip(false);
  setSpaceTheme(false);
  heldKeys.clear();
  clearInterval(keyTimer);
  keyTimer = 0;
  keySteer = 0;
  displayCommand("STOP", 0, 0);
}

element("reset-course").addEventListener("click", () => {
  resetCourse();
  simulator.reset();
});

const mapType = element("map-type");
// A tab can still have the page from before the map picker was added.
if (mapType) {
  mapType.value = "city";
  mapType.addEventListener("change", () => {
    resetCourse();
    simulator.setMap(mapType.value);
    raceView.dataset.map = mapType.value;
    raceView.setAttribute("aria-label", "สนามจำลอง " + simulator.world.name);
    element("map-credit").hidden = mapType.value !== "campus";
    updateVehicleGuide();
  });
}
spaceClose.addEventListener("click", () => {
  setSpaceTheme(false);
  toggle.focus({ preventScroll: true });
});

function angleText(degrees) {
  if (degrees == null) return "—";
  const rounded = Math.round(degrees);
  const side = rounded < 0 ? "ซ้าย " : rounded > 0 ? "ขวา " : "";
  return side + Math.abs(rounded) + "°";
}

function wheelStatus(id, speed) {
  const label = element(id);
  const direction = speed > 0 ? "forward" : speed < 0 ? "reverse" : "stop";
  label.dataset.direction = direction;
  label.textContent = { forward: "เดินหน้า", reverse: "ถอย", stop: "หยุด" }[direction];
  label.title = Math.abs(speed).toFixed(1) + " ม./วิ.";
}

function displayCommand(command, speed, steer) {
  const display = element("command");
  if (display.dataset.command !== command) {
    display.dataset.command = command;
    element("command-name").textContent = (vehicleType.value === "car" && carTurns[command]) || commands[command];
    element("command-code").textContent = command;
  }
  const mode = speed < 0 ? "reverse" : speed > 0 || steer !== 0 ? "drive" : "stop";
  // Written like the payload the real car receives on car/cmd.
  element("sim-command").textContent = `{"mode":"${mode}","v":${speed.toFixed(2)},"steer":${steer.toFixed(2)}}`;
  simulator.setControl(speed, steer);
}

const handBones =[[0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16],
  [0, 17, 18, 19, 20], [5, 9, 13, 17]];

// Faint skeleton for every hand the tracker sees, so a rejected pose still shows the hand was found.
function displayHands(hands) {
  const { width, height } = overlay;
  overlayContext.strokeStyle = "#f7efdc8c";
  overlayContext.fillStyle = "#f7efdcd9";
  overlayContext.lineWidth = 1.5;
  for (const hand of hands) {
    for (const bone of handBones) {
      overlayContext.beginPath();
      bone.forEach((joint, at) => overlayContext[at ? "lineTo" : "moveTo"](hand[joint][0] * width, hand[joint][1] * height));
      overlayContext.stroke();
    }
    for (const [x, y] of hand) {
      overlayContext.beginPath();
      overlayContext.arc(x * width, y * height, 2, 0, 2 * Math.PI);
      overlayContext.fill();
    }
  }
}

const mqttModes = { stop: "STOP", reverse: "REVERSE" };

// With an MQTT broker the car obeys car/cmd from controller.py, like the real ESP32.
function applyCarCommand(current, { mode, v, steer, name }) {
  if (!clipOverlay.hidden) return;
  const command = mode === "maneuver" ? `MANEUVER_${String(name).toUpperCase()}`
    : mqttModes[mode] ?? (steer < 0 ? "LEFT" : steer > 0 ? "RIGHT" : "FORWARD");
  displayCommand(command, v, steer);
  element("sim-command").textContent = `MQTT ${current.mqtt} · ` + element("sim-command").textContent;
}

function showAutoForward(current, {
  auto_forward: active = false, auto_forward_progress: progress = 0, auto_forward_speed: speed = null,
} = {}) {
  if (current?.cancelingAutoForward) {
    if (active || progress) return;
    current.cancelingAutoForward = false;
  }
  if ((active || progress) && (!clipOverlay.hidden || keyTimer)) {
    cancelAutoForward();
    return;
  }
  autoForward.hidden = !active && !progress;
  autoForward.dataset.active = active;
  autoForwardProgress.hidden = !progress;
  autoForwardProgress.value = progress;
  autoForwardSpeed.hidden = !active || !Number.isFinite(speed);
  if (!autoForwardSpeed.hidden) {
    autoForwardSpeed.value = current.mqtt ? `${Math.round(speed * 100)}%` : `${Math.round(speed * simulator.tuning.topSpeed)} กม./ชม.`;
  }
  const status = progress ? (active ? "ค้างท่าเพื่อหยุด" : "ค้างท่าเพื่อเดินหน้าตรง") : "เดินหน้าตรงอัตโนมัติ";
  if (autoForwardStatus.textContent !== status) autoForwardStatus.textContent = status;
}

function cancelAutoForward() {
  if (session?.socket?.readyState === WebSocket.OPEN) {
    session.cancelingAutoForward = true;
    session.socket.send(JSON.stringify({ action: "cancel_auto_forward" }));
  }
  showAutoForward();
  displayCommand("STOP", 0, 0);
}

element("auto-forward-stop").addEventListener("click", cancelAutoForward);

// --real-car: values come from the ESP32 (car/sensors 5 Hz, car/status retained + LWT).
let realCarSeen = 0;
function showRealCar(topic, data) {
  if (topic === "car/status") {
    const online = data.state === "online";
    element("real-state").textContent = online ? "online" : "offline";
    element("real-car").dataset.online = online;
  }
  if (topic === "car/sensors" && data.scan_angle === undefined) {
    realCarSeen = performance.now();
    element("real-dist").textContent = typeof data.dist_cm === "number" ? data.dist_cm.toFixed(1) : "—";
    element("real-drive").textContent = `v ${Number(data.v).toFixed(2)} · steer ${Number(data.steer).toFixed(2)}`;
    element("real-mode").textContent = data.mode ?? "—";
    element("real-tilt").textContent = typeof data.tilt === "number" ? data.tilt.toFixed(1) + "°" : "—";
    const brake = Boolean(data.brake), crash = Boolean(data.crash);
    element("real-alert").textContent = crash ? "CRASH" : brake ? "BRAKE" : "";
    element("real-car").dataset.alert = crash || brake;
  }
}
setInterval(() => {
  if (realCarSeen && performance.now() - realCarSeen > 1500) element("real-dist").textContent = "—";
}, 500);

function sendTelemetry(current) {
  const socket = current.socket;
  if (session !== current || socket?.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify({ telemetry: simulator.sensorReading() }));
}

// `spread` is the hand gap over the driver's neutral gap. The dashed ring marks neutral:
// hands outside it speed the car up, hands inside slow it down.
function displayAxis(axis, wheel = false, hands = [], spread = null) {
  const { width, height } = overlay;
  overlayContext.clearRect(0, 0, width, height);
  displayHands(hands);
  if (!axis) return;
  const [[baseX, baseY], [fingerX, fingerY]] = axis;
  if (wheel) {
    const radius = Math.hypot((fingerX - baseX) * width, (fingerY - baseY) * height) / 2;
    overlayContext.beginPath();
    overlayContext.arc((baseX + fingerX) * width / 2, (baseY + fingerY) * height / 2,
      radius, 0, 2 * Math.PI);
    overlayContext.strokeStyle = "#4cc9dc99";
    overlayContext.lineWidth = 3;
    overlayContext.stroke();
    if (spread) {
      overlayContext.beginPath();
      overlayContext.arc((baseX + fingerX) * width / 2, (baseY + fingerY) * height / 2,
        radius / spread, 0, 2 * Math.PI);
      overlayContext.setLineDash([7, 7]);
      overlayContext.strokeStyle = "#f7efdcb3";
      overlayContext.lineWidth = 2;
      overlayContext.stroke();
      overlayContext.setLineDash([]);
    }
  }
  overlayContext.strokeStyle = "#ffc533";
  overlayContext.fillStyle = "#ffc533";
  overlayContext.lineWidth = 3;
  overlayContext.beginPath();
  overlayContext.moveTo(baseX * width, baseY * height);
  overlayContext.lineTo(fingerX * width, fingerY * height);
  overlayContext.stroke();
  for (const [x, y] of axis) {
    overlayContext.beginPath();
    overlayContext.arc(x * width, y * height, 4, 0, 2 * Math.PI);
    overlayContext.fill();
  }
}

function setCameraState(state) {
  const live = state === "live";
  const starting = state === "starting";
  const running = state !== "off";
  element("camera-state").dataset.live = live;
  element("camera-state").textContent = { live: "กล้องทำงาน", starting: "กำลังเปิดกล้อง", off: "กล้องปิด" }[state];
  element("camera-view").dataset.live = live;
  element("camera-empty").hidden = live;
  toggle.dataset.running = running;
  toggle.disabled = ignitionCamera.disabled = starting;
  toggle.textContent = { live: "ปิดกล้อง", starting: "กำลังเปิด…", off: "เปิดกล้อง" }[state];
  ignitionCamera.textContent = starting ? "กำลังเปิดกล้อง…" : "เปิดกล้อง";
}

function showCameraError(message = "") {
  for (const error of cameraErrors) {
    error.textContent = message;
    error.hidden = !message;
  }
}

function clearReading() {
  simulator.cancelTurnAround();
  showAutoForward();
  displayCommand("STOP", 0, 0);
  displayAxis(null);
  clipHold.hidden = true;
  for (const metric of ["gesture-label", "gesture-direction", "gesture-hold", "gesture-fps", "hand-angle"]) {
    element(metric).textContent = "—";
  }
}

async function playClip(playback) {
  clipPlay.hidden = true;
  clip.muted = false;
  try {
    await clip.play();
  } catch {
    if (clipOverlay.hidden || playback !== clipPlayback) return;
    clip.muted = true;
    try {
      await clip.play();
    } catch {
      if (!clipOverlay.hidden && playback === clipPlayback) clipPlay.hidden = false;
    }
  }
}

function openClip() {
  simulator.cancelTurnAround();
  beforeClipFocus = document.activeElement;
  displayCommand("STOP", 0, 0);
  clipHold.hidden = true;
  clipOverlay.hidden = false;
  clip.currentTime = 0;
  clipClose.focus({ preventScroll: true });
  playClip(++clipPlayback);
}

function setSpaceTheme(active) {
  if (active) raceView.dataset.theme = "space";
  else delete raceView.dataset.theme;
  spaceClose.hidden = !active;
  simulator.setSpaceTheme(active);
}

function closeClip(completed) {
  if (clipOverlay.hidden) return;
  clipPlayback++;
  clip.pause();
  clipOverlay.hidden = true;
  if (completed) setSpaceTheme(true);
  beforeClipFocus?.focus({ preventScroll: true });
}

clipClose.addEventListener("click", () => closeClip(false));
clipPlay.addEventListener("click", () => playClip(clipPlayback));
clip.addEventListener("ended", () => {
  if (clip.ended) closeClip(true);
});
window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (session?.turnAround?.startedAt != null) session.turnAround.latched = true;
  simulator.cancelTurnAround();
  if (!clipOverlay.hidden) closeClip(false);
  if (!autoForward.hidden) cancelAutoForward();
});

function updateGojoHold(current, label, now) {
  if (!clipOverlay.hidden) return;
  if (current.mode !== "wheel" || label !== "Gojo pose") {
    current.gojoSince = null;
    current.clipTriggered = false;
    clipHold.hidden = true;
    return;
  }
  if (current.clipTriggered) return;
  if (current.gojoSince == null || now - current.gojoLast > maxGojoFrameGap) {
    current.gojoSince = now;
  }
  current.gojoLast = now;
  const elapsed = now - current.gojoSince;
  clipProgress.value = elapsed;
  clipHold.hidden = false;
  if (elapsed >= clipHoldTime) {
    current.clipTriggered = true;
    openClip();
  }
}

function finish(current, error = "") {
  if (session !== current) return;
  session = null;
  clearTimeout(current.startupTimer);
  clearTimeout(current.frameTimer);
  clearTimeout(current.responseTimer);
  clearInterval(current.telemetryTimer);
  current.socket?.close();
  current.stream?.getTracks().forEach((track) => track.stop());
  video.srcObject = null;
  setCameraState("off");
  clearReading();
  showCameraError(error);
}

function sendFrame(current) {
  const socket = current.socket;
  if (session !== current || !current.ready || socket.readyState !== WebSocket.OPEN) return;
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight
      || video.currentTime === current.videoTime) {
    if (performance.now() - current.sentAt > 3000) {
      finish(current, "กล้องหยุดส่งภาพ ลองเปิดกล้องอีกครั้ง");
      return;
    }
    current.frameTimer = setTimeout(() => sendFrame(current), frameInterval);
    return;
  }
  // The recognizer accepts a maximum edge of 1024 px, including tall portrait cameras.
  const scale = Math.min(1, 640 / video.videoWidth, 1024 / video.videoHeight);
  const width = Math.max(1, Math.round(video.videoWidth * scale));
  const height = Math.max(1, Math.round(video.videoHeight * scale));
  if (capture.width !== width || capture.height !== height || overlay.width !== width || overlay.height !== height) {
    capture.width = overlay.width = width;
    capture.height = overlay.height = height;
  }
  captureContext.setTransform(-1, 0, 0, 1, width, 0);
  current.videoTime = video.currentTime;
  current.sentAt = performance.now();
  captureContext.drawImage(video, 0, 0, capture.width, capture.height);
  function sendJpeg(jpeg) {
    if (session !== current || current.socket !== socket || socket.readyState !== WebSocket.OPEN) return;
    if (!jpeg || jpeg.size >= maxFrameBytes) {
      finish(current, "อ่านเฟรมกล้องไม่ได้ ลองเปิดกล้องอีกครั้ง");
      return;
    }
    socket.send(jpeg);
    current.responseTimer = setTimeout(() => finish(current, "ระบบจับท่าไม่ตอบสนอง ลองเปิดกล้องอีกครั้ง"), 3000);
  }
  capture.toBlob((jpeg) => {
    if (jpeg?.size >= maxFrameBytes) capture.toBlob(sendJpeg, "image/jpeg", 0.55);
    else sendJpeg(jpeg);
  }, "image/jpeg", 0.78);
}

function updateTurnAround(current, reading, now) {
  const hold = current.turnAround;
  const matches = reading.label === thumbDown;
  if (!matches) {
    hold.startedAt = null;
    hold.releasedAt ??= now;
    if (now - hold.releasedAt >= turnReleaseTime) hold.latched = false;
  } else {
    hold.releasedAt = null;
  }

  if (current.mode !== "wheel" || vehicleType.value !== "tuktuk" || current.mqtt || document.hidden
      || !clipOverlay.hidden || keyTimer || reading.auto_forward || reading.auto_forward_progress || current.cancelingAutoForward) {
    hold.startedAt = null;
    if (matches) hold.latched = true;
    simulator.cancelTurnAround();
    return false;
  }

  if (reading.label === "Closed_Fist" || (!matches && reading.command !== "STOP")) simulator.cancelTurnAround();
  if (!matches || hold.latched || simulator.turnTarget !== null) return false;
  if (hold.startedAt === null || now - hold.lastSeenAt > maxTurnFrameGap) hold.startedAt = now;
  hold.lastSeenAt = now;
  if (now - hold.startedAt < turnHoldTime) return true;
  hold.latched = true;
  simulator.startTurnAround();
  return false;
}

function showReading(current, reading) {
  if (!current.hasFrame) {
    current.hasFrame = true;
    setCameraState("live");
  }
  const now = performance.now();
  current.readings = current.readings.filter((time) => now - time < 1000);
  current.readings.push(now);
  const times = current.readings;
  const fps = times.length > 1 ? 1000 * (times.length - 1) / (now - times[0]) : null;
  if (!current.mqtt) showAutoForward(current, reading);
  const holdingTurn = updateTurnAround(current, reading, now);
  const turning = simulator.turnTarget !== null;
  if (!clipOverlay.hidden || current.cancelingAutoForward) displayCommand("STOP", 0, 0);
  else if (turning) displayCommand("TURN_AROUND", 0, 0);
  else if (!keyTimer && !current.mqtt) displayCommand(reading.command, reading.speed, reading.steer);
  displayAxis(reading.axis, current.mode === "wheel", reading.hands ?? [], reading.spread_ratio);
  const slowingAuto = reading.label === thumbDown && autoForward.dataset.active === "true";
  element("gesture-label").textContent = slowingAuto ? "โป้งลง · ลดความเร็วอัตโนมัติ"
    : gestureLabels[reading.label] ?? reading.label;
  element("gesture-direction").textContent = fingerDirections[reading.direction]
    ?? (reading.axis ? "ทิศไม่ชัด" : "—");
  element("hand-angle").textContent = angleText(reading.hand_angle_deg);
  const poseStatus = reading.matched_frames ? (reading.command === "STOP" ? "กำลังยืนยัน" : "ยืนยันแล้ว") : "—";
  element("gesture-hold").textContent = turning ? "กำลังกลับรถ" : holdingTurn ? "ค้างโป้งเพื่อกลับรถ" : poseStatus;
  element("gesture-fps").textContent = fps ? `${fps.toFixed(1)} FPS` : "—";
  updateGojoHold(current, reading.label, now);
  const delay = Math.max(0, frameInterval - (now - current.sentAt));
  current.frameTimer = setTimeout(() => sendFrame(current), delay);
}

function connect(current) {
  clearTimeout(current.frameTimer);
  clearTimeout(current.responseTimer);
  current.ready = false;
  current.readings = [];
  current.videoTime = -1;
  current.gojoSince = null;
  current.clipTriggered = false;
  current.cancelingAutoForward = false;
  current.turnAround = { startedAt: null, releasedAt: null, lastSeenAt: -Infinity, latched: false };
  current.mode = controlMode.value;
  const previous = current.socket;
  const url = new URL("/frames", location.href);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("mode", current.mode);
  url.searchParams.set("vehicle", vehicleType.value);
  const socket = current.socket = new WebSocket(url);
  previous?.close();
  current.responseTimer = setTimeout(() => finish(current, "เชื่อมต่อระบบจับท่ามือไม่ได้"), 8000);
  socket.addEventListener("message", ({ data }) => {
    if (session !== current || current.socket !== socket) return;
    const reading = JSON.parse(data);
    if (reading.car) {
      showRealCar(reading.topic, reading.car);
      return;
    }
    if (reading.cmd) {
      if (current.mqtt) {
        showAutoForward(current, reading.cmd);
        if (!current.cancelingAutoForward) applyCarCommand(current, reading.cmd);
      }
      return;
    }
    clearTimeout(current.responseTimer);
    if (reading.ready) {
      current.ready = true;
      current.mqtt = reading.mqtt ?? null;
      clearInterval(current.telemetryTimer);
      if (current.mqtt && !reading.real) current.telemetryTimer = setInterval(() => sendTelemetry(current), 200);
      element("real-car").hidden = !reading.real;
      element("sim-speed-box").hidden = Boolean(reading.real);
      current.sentAt = performance.now();
      sendFrame(current);
      return;
    }
    showReading(current, reading);
  });
  socket.addEventListener("close", () => {
    if (current.socket === socket) finish(current, "การเชื่อมต่อระบบจับท่ามือสิ้นสุดลง ลองเปิดกล้องอีกครั้ง");
  });
}

function updateModeGuide() {
  const wheel = controlMode.value === "wheel";
  element("gesture-instructions").hidden = wheel;
  element("wheel-instructions").hidden = !wheel;
  element("hand-angle-label").textContent = wheel ? "มุมพวงมาลัย" : "มุมมือ";
}

function updateVehicleGuide() {
  const car = vehicleType.value === "car";
  const place = mapType?.value === "campus" ? "ในจุฬาฯ" : "ในหมู่บ้าน";
  element("race-canvas").setAttribute("aria-label", (car ? "มุมมองตามหลังรถสี่ล้อบนถนน" : "มุมมองตามหลังซาเล้งบนถนน") + place);
  element("rear-wheel-telemetry").hidden = car;
  element("front-wheel-telemetry").hidden = !car;
  const turnTip = element("turn-around-tip");
  if (turnTip) turnTip.hidden = car;
  for (const label of document.querySelectorAll("[data-turn]")) {
    label.textContent = (car ? "เลี้ยว" : "หมุน") + label.dataset.turn;
  }
  element("gesture-vehicle-tip").textContent = car
    ? "ชูสองนิ้วให้ตรงเพื่อขับ แล้วเอียงมือตามมุมที่ต้องการเลี้ยว"
    : "ชูสองนิ้วให้ตรงเพื่อขับทางตรง เอียงมือเพื่อหมุนซาเล้ง ยิ่งเอียงมาก รถยิ่งหมุนเร็ว";
  element("gesture-reverse").textContent = car
    ? "หันหลังมือเข้ากล้อง แล้วเอียงมือเพื่อเลี้ยวขณะถอย" : "แบมือให้ตรงแล้วหันหลังมือเข้ากล้อง";
  element("wheel-reverse").textContent = car
    ? "หันหลังมือทั้งสองเข้ากล้อง แล้วเอียงแนวมือเพื่อเลี้ยว"
    : "หันหลังมือทั้งสองเข้ากล้อง แล้ววางมือระดับเดียวกัน";
}

// Keyboard driving, for trying the simulator without a camera. It sends the same kind of
// command as a hand pose would and takes over from the camera while a key is held.
const driveKeys = {
  KeyW: "forward", ArrowUp: "forward", KeyS: "reverse", ArrowDown: "reverse",
  KeyA: "left", ArrowLeft: "left", KeyD: "right", ArrowRight: "right",
};
const keyInterval = 1000 / 30;
const heldKeys = new Set();
// Shift held down: the fastest speed a hand on the wheel can ask for, instead of the usual one.
let keyBoost = false;
let keySteer = 0;
let keyTimer = 0;

function driveFromKeys() {
  const forward = heldKeys.has("forward") - heldKeys.has("reverse");
  const turn = heldKeys.has("right") - heldKeys.has("left");
  const car = vehicleType.value === "car";
  // A tap is a small correction and a hold builds up to full steer.
  const change = (turn ? 2.6 : 5) * keyInterval / 1000;
  keySteer += Math.max(-change, Math.min(change, turn - keySteer));
  if (!heldKeys.size && !keySteer) {
    clearInterval(keyTimer);
    keyTimer = 0;
    displayCommand("STOP", 0, 0);
    return;
  }
  const steer = Math.round(keySteer * 100) / 100;
  const pace = forward > 0 ? (keyBoost ? .60 : .40) : forward < 0 ? -.25 : 0;
  // Same rule as the gesture controller: a steering saleng is sent 40% of its speed at full steer.
  const speed = clipOverlay.hidden ? Math.round(pace * (car ? 1 : 1 - .6 * steer ** 2) * 100) / 100 : 0;
  const turning = clipOverlay.hidden && (car ? speed : true) ? steer : 0;
  const command = speed < 0 ? "REVERSE" : turning < -.1 ? "LEFT" : turning > .1 ? "RIGHT" : speed > 0 ? "FORWARD" : "STOP";
  displayCommand(command, speed, turning);
}

window.addEventListener("keydown", (event) => {
  const key = driveKeys[event.code];
  if (!key || event.ctrlKey || event.metaKey || event.altKey || event.target.closest?.("select, input, textarea")) return;
  event.preventDefault();
  simulator.cancelTurnAround();
  if (!autoForward.hidden) cancelAutoForward();
  heldKeys.add(key);
  if (!keyTimer) keyTimer = setInterval(driveFromKeys, keyInterval);
});
window.addEventListener("keydown", (event) => { keyBoost = event.shiftKey; }, true);
window.addEventListener("keyup", (event) => {
  keyBoost = event.shiftKey;
  heldKeys.delete(driveKeys[event.code]);
});
window.addEventListener("blur", () => {
  keyBoost = false;
  heldKeys.clear();
});

// ---- The settings panel under the road. What it holds is described in tuning.js. ----
const TUNING_KEY = "lungtong.tuning";
const tuningInputs = [...document.querySelectorAll("[data-tuning]")];
const tuningText = {
  topSpeed: (value) => value + " กม./ชม.",
  // Shown as the time to reach 100 km/h, which says more than m/s².
  acceleration: (value) => `0–100 ใน ${(100 / 3.6 / value).toFixed(1)} วิ`,
  steering: (value) => value + "%",
  turnSlow: (value) => value ? value + "%" : "ไม่ชะลอ",
  grip: (value) => value < 100 ? value + "%" : "ไม่ไถล",
};

function showTuning(tuning) {
  for (const input of tuningInputs) {
    const name = input.dataset.tuning;
    if (input.type === "checkbox") {
      input.checked = tuning[name];
      continue;
    }
    input.value = tuning[name];
    document.querySelector(`[data-value="${name}"]`).textContent = tuningText[name](tuning[name]);
  }
  const top = tuning.topSpeed;
  document.querySelector('[data-note="topSpeed"]').textContent =
    `ความเร็วเมื่อสั่งเต็ม 100% · ขับปกติ (40%) ${Math.round(top * .4)} · เร่งสุดด้วยมือ (60%) ${Math.round(top * .6)} กม./ชม.`;
}

function applyTuning(tuning) {
  simulator.setTuning(tuning);
  showTuning(tuning);
  // Storage can be switched off in the browser. The settings then last until the page is closed.
  try {
    localStorage.setItem(TUNING_KEY, JSON.stringify(tuning));
  } catch {}
}

for (const input of tuningInputs) {
  const { min, max, step } = settings[input.dataset.tuning];
  if (input.type === "range") Object.assign(input, { min, max, step });
  input.addEventListener("input", () => {
    const value = input.type === "checkbox" ? input.checked : Number(input.value);
    applyTuning(cleanTuning({ ...simulator.tuning, [input.dataset.tuning]: value }));
  });
}
element("tuning-reset").addEventListener("click", () => applyTuning(defaultTuning()));
try {
  applyTuning(readTuning(localStorage.getItem(TUNING_KEY)));
} catch {
  applyTuning(defaultTuning());
}
function startCameraWhenVisible() {
  if (document.hidden || !autoStartOnView) return;
  autoStartOnView = false;
  start();
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    simulator.cancelTurnAround();
    if (!autoForward.hidden) cancelAutoForward();
  }
  startCameraWhenVisible();
});

controlMode.value = "wheel";
vehicleType.value = "tuktuk";
updateModeGuide();
updateVehicleGuide();
controlMode.addEventListener("change", () => {
  updateModeGuide();
  clearReading();
  if (session?.socket) connect(session);
});
vehicleType.addEventListener("change", () => {
  simulator.setVehicle(vehicleType.value);
  updateVehicleGuide();
  clearReading();
  if (session?.socket) connect(session);
});

async function start() {
  if (session) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    showCameraError("เปิดกล้องผ่าน http://localhost หรือ http://127.0.0.1 แล้วลองอีกครั้ง");
    return;
  }
  const current = {};
  session = current;
  showCameraError();
  setCameraState("starting");
  current.startupTimer = setTimeout(() => finish(current,
    "กล้องยังไม่พร้อม ตรวจหน้าต่างอนุญาตกล้องของเบราว์เซอร์แล้วลองอีกครั้ง"), 20000);
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false,
    });
    if (session !== current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    current.stream = stream;
    stream.getVideoTracks()[0].addEventListener("ended", () => finish(current, "การเชื่อมต่อกล้องสิ้นสุดลง"));
    video.srcObject = stream;
    await video.play();
    if (session !== current) return;
    clearTimeout(current.startupTimer);
    connect(current);
  } catch (error) {
    const message = {
      NotAllowedError: "อนุญาตกล้องสำหรับเว็บไซต์นี้และสำหรับเบราว์เซอร์ในตั้งค่าเครื่อง แล้วลองอีกครั้ง",
      NotFoundError: "ไม่พบกล้องที่ใช้งานได้บนเครื่องนี้",
      NotReadableError: "เปิดกล้องไม่ได้ ลองปิดแอปอื่นที่กำลังใช้กล้องแล้วเปิดใหม่",
    }[error.name] ?? "เปิดกล้องไม่ได้ ให้เปิดผ่านหน้า localhost แล้วลองอีกครั้ง";
    finish(current, message);
  }
}

ignitionCamera.addEventListener("click", start);
toggle.addEventListener("click", () => {
  if (session?.hasFrame) finish(session);
  else start();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) autoStartOnView = true;
  startCameraWhenVisible();
});
// A module loaded after pageshow still needs to start the camera.
if (document.readyState === "complete") startCameraWhenVisible();
window.addEventListener("pagehide", () => {
  autoStartOnView = false;
  if (session) finish(session);
  closeClip(false);
});
