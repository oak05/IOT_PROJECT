import { DrivingSimulator } from "./simulator.js";
import { paintSpaceSky } from "./chase-view.js";
import { attachHud } from "./hud.js";

const commands = {
  FORWARD: "เดินหน้า",
  LEFT: "หมุนซ้าย",
  RIGHT: "หมุนขวา",
  REVERSE: "ถอยหลัง",
  STOP: "หยุด",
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
  "Gojo pose": "ท่า Gojo",
  Closed_Fist: "กำมือ",
  Unrecognized: "อ่านท่าไม่ได้",
};
const fingerDirections = { left: "ซ้าย", right: "ขวา", up: "ขึ้น", back_of_hand: "หลังมือเข้ากล้อง" };
const element = (id) => document.getElementById(id);
const toggle = element("camera-toggle");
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
const clipHoldTime = 2000;
const maxGojoFrameGap = 260;
const capture = document.createElement("canvas");
const captureContext = capture.getContext("2d", { alpha: false });
const frameInterval = 1000 / 24;
let session = null;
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
      finished: "ถึงจุดหมายแล้ว",
    }[state] ?? "";
  }
});
attachHud(simulator);

element("reset-course").addEventListener("click", () => {
  closeClip(false);
  setSpaceTheme(false);
  simulator.reset();
});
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
function applyCarCommand(current, { mode, v, steer }) {
  if (!clipOverlay.hidden) return;
  const command = mqttModes[mode] ?? (steer < 0 ? "LEFT" : steer > 0 ? "RIGHT" : "FORWARD");
  displayCommand(command, v, steer);
  element("sim-command").textContent = `MQTT ${current.mqtt} · ` + element("sim-command").textContent;
}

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
  const running = state !== "off";
  element("camera-state").dataset.live = live;
  element("camera-state").textContent = { live: "กล้องทำงาน", starting: "กำลังเปิดกล้อง", off: "กล้องปิด" }[state];
  element("camera-view").dataset.live = live;
  element("camera-empty").hidden = live;
  toggle.dataset.running = running;
  toggle.textContent = { live: "ปิดกล้อง", starting: "ยกเลิก", off: "เปิดกล้อง" }[state];
}

function clearReading() {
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
  if (event.key === "Escape" && !clipOverlay.hidden) closeClip(false);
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
  clearTimeout(current.frameTimer);
  clearTimeout(current.responseTimer);
  clearInterval(current.telemetryTimer);
  current.socket?.close();
  current.stream?.getTracks().forEach((track) => track.stop());
  video.srcObject = null;
  setCameraState("off");
  clearReading();
  element("error").textContent = error;
  element("error").hidden = !error;
}

function sendFrame(current) {
  const socket = current.socket;
  if (session !== current || !current.ready || socket.readyState !== WebSocket.OPEN) return;
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || video.currentTime === current.videoTime) {
    if (performance.now() - current.sentAt > 3000) {
      finish(current, "กล้องหยุดส่งภาพ ลองเปิดกล้องอีกครั้ง");
      return;
    }
    current.frameTimer = setTimeout(() => sendFrame(current), frameInterval);
    return;
  }
  current.videoTime = video.currentTime;
  current.sentAt = performance.now();
  captureContext.drawImage(video, 0, 0, capture.width, capture.height);
  capture.toBlob((jpeg) => {
    if (session !== current || current.socket !== socket || socket.readyState !== WebSocket.OPEN) return;
    if (!jpeg) {
      finish(current, "อ่านเฟรมกล้องไม่ได้ ลองเปิดกล้องอีกครั้ง");
      return;
    }
    socket.send(jpeg);
    current.responseTimer = setTimeout(() => finish(current, "ระบบจับท่าไม่ตอบสนอง ลองเปิดกล้องอีกครั้ง"), 3000);
  }, "image/jpeg", 0.78);
}

function showReading(current, reading) {
  const now = performance.now();
  current.readings = current.readings.filter((time) => now - time < 1000);
  current.readings.push(now);
  const times = current.readings;
  const fps = times.length > 1 ? 1000 * (times.length - 1) / (now - times[0]) : null;
  if (!clipOverlay.hidden) displayCommand("STOP", 0, 0);
  else if (!keyTimer && !current.mqtt) displayCommand(reading.command, reading.speed, reading.steer);
  displayAxis(reading.axis, current.mode === "wheel", reading.hands ?? [], reading.spread_ratio);
  element("gesture-label").textContent = gestureLabels[reading.label] ?? reading.label;
  element("gesture-direction").textContent = fingerDirections[reading.direction]
    ?? (reading.axis ? "ทิศไม่ชัด" : "—");
  element("hand-angle").textContent = angleText(reading.hand_angle_deg);
  element("gesture-hold").textContent = reading.matched_frames
    ? (reading.command === "STOP" ? "กำลังยืนยัน" : "ยืนยันแล้ว")
    : "—";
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
    clearTimeout(current.responseTimer);
    const reading = JSON.parse(data);
    if (reading.car) {
      showRealCar(reading.topic, reading.car);
      return;
    }
    if (reading.cmd) {
      if (current.mqtt) applyCarCommand(current, reading.cmd);
      return;
    }
    if (reading.ready) {
      current.ready = true;
      current.mqtt = reading.mqtt ?? null;
      clearInterval(current.telemetryTimer);
      if (current.mqtt && !reading.real) current.telemetryTimer = setInterval(() => sendTelemetry(current), 200);
      element("real-car").hidden = !reading.real;
      element("sim-speed-box").hidden = Boolean(reading.real);
      setCameraState("live");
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
  document.title = car ? "สนามจำลองรถ IoT" : "สนามจำลองตุ๊กตุ๊ก IoT";
  element("simulator-title").textContent = document.title;
  element("race-canvas").setAttribute("aria-label", car
    ? "มุมมองตามหลังรถสี่ล้อบนถนนในเมือง" : "มุมมองตามหลังตุ๊กตุ๊กสามล้อบนถนนในเมือง");
  element("rear-wheel-telemetry").hidden = car;
  element("front-wheel-telemetry").hidden = !car;
  for (const label of document.querySelectorAll("[data-turn]")) {
    label.textContent = (car ? "เลี้ยว" : "หมุน") + label.dataset.turn;
  }
  element("gesture-vehicle-tip").textContent = car
    ? "ชูสองนิ้วให้ตรงเพื่อขับ แล้วเอียงมือตามมุมที่ต้องการเลี้ยว"
    : "ชูสองนิ้วให้ตรงเพื่อขับทางตรง เอียงมือเพื่อหมุนตุ๊กตุ๊ก ยิ่งเอียงมาก รถยิ่งหมุนเร็ว";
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
// Same rule as the gesture controller: a steering tuk-tuk slows to 40% of its speed at full steer.
const heldKeys = new Set();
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
  const pace = forward > 0 ? .40 : forward < 0 ? -.25 : 0;
  const speed = clipOverlay.hidden ? Math.round(pace * (car ? 1 : 1 - .6 * steer ** 2) * 100) / 100 : 0;
  const turning = clipOverlay.hidden && (car ? speed : true) ? steer : 0;
  const command = speed < 0 ? "REVERSE" : turning < -.1 ? "LEFT" : turning > .1 ? "RIGHT" : speed > 0 ? "FORWARD" : "STOP";
  displayCommand(command, speed, turning);
}

window.addEventListener("keydown", (event) => {
  const key = driveKeys[event.code];
  if (!key || event.ctrlKey || event.metaKey || event.altKey || event.target.closest?.("select, input, textarea")) return;
  event.preventDefault();
  heldKeys.add(key);
  if (!keyTimer) keyTimer = setInterval(driveFromKeys, keyInterval);
});
window.addEventListener("keyup", (event) => heldKeys.delete(driveKeys[event.code]));
window.addEventListener("blur", () => heldKeys.clear());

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
  const current = {};
  session = current;
  element("error").hidden = true;
  setCameraState("starting");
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
    capture.width = overlay.width = Math.min(640, video.videoWidth);
    capture.height = overlay.height = Math.round(video.videoHeight * capture.width / video.videoWidth);
    captureContext.setTransform(-1, 0, 0, 1, capture.width, 0);

    connect(current);
  } catch (error) {
    const message = {
      NotAllowedError: "เบราว์เซอร์ยังไม่ได้รับสิทธิ์ใช้กล้อง อนุญาตกล้องสำหรับหน้านี้แล้วลองอีกครั้ง",
      NotFoundError: "ไม่พบกล้องที่ใช้งานได้บนเครื่องนี้",
      NotReadableError: "เปิดกล้องไม่ได้ ลองปิดแอปอื่นที่กำลังใช้กล้องแล้วเปิดใหม่",
    }[error.name] ?? "เปิดกล้องไม่ได้ ให้เปิดผ่านหน้า localhost แล้วลองอีกครั้ง";
    finish(current, message);
  }
}

toggle.addEventListener("click", () => {
  if (session) finish(session);
  else start();
});
window.addEventListener("pagehide", () => {
  if (session) finish(session);
  closeClip(false);
});
