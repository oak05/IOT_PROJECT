// Chat page: the slip on the right shows the statistics the server read from InfluxDB; every answer
// comes from that same set, so a reader can check an answer against the slip.

const element = (id) => document.getElementById(id);
const CHECK_MS = 5_000;
const MAX_TURNS = 8;
const WINDOW_NAMES = { 5: "5 นาที", 15: "15 นาที", 60: "1 ชั่วโมง" };

const slip = element("slip");
const slipBody = element("slip-body");
const slipMeta = element("slip-meta");
const scroller = element("talk-scroll");
const log = element("log");
const starters = element("starters");
const form = element("ask-form");
const input = element("question");
const send = form.querySelector("button");
const notice = element("notice");

const turns = [];
let minutes = 15;
let loaded = null;        // the snapshot on the slip
let canAsk = false;
let waiting = false;
let loadCount = 0;

const clock = (ms, seconds = false) => new Date(ms).toLocaleTimeString("th-TH", {
  hour: "2-digit", minute: "2-digit", ...(seconds && { second: "2-digit" }), hour12: false,
});
const number = (value, digits = 1) => value.toLocaleString("th-TH", { maximumFractionDigits: digits });

function duration(seconds) {
  if (seconds < 60) return number(seconds, 0) + " วินาที";
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)} นาที ${whole % 60} วินาที`;
}

// Largest shares first, as "name 60.5%".
function shares(table, names = {}) {
  return Object.entries(table).sort((a, b) => b[1] - a[1]).slice(0, 4)
    .map(([name, share]) => `${names[name] ?? name} ${number(share)}%`).join(", ");
}

const MODES = { stop: "หยุด", drive: "ขับ", reverse: "ถอย", scan: "สแกน" };
const ORIENTS = {
  flat: "ตั้งตรง", on_side: "ตะแคง", flipped: "คว่ำ", tilt_left: "เอียงซ้าย", tilt_right: "เอียงขวา",
  nose_up: "หน้าเชิด", nose_down: "หน้าทิ่ม",
};
const ALERTS = { tilt: "เอียง", crash: "ชน", flipped: "คว่ำ", danger: "อันตราย" };
const counts = (table, names) => Object.entries(table).sort((a, b) => b[1] - a[1])
  .map(([name, count]) => `${names[name] ?? name} ${number(count, 0)}`).join(", ");

// What the slip prints: [label, value or null]. A row with no value is left out, and a section
// with no rows says so, because a missing section means the car logged nothing for it.
function sections(stats) {
  const car = stats.car ?? {};
  const alerts = stats.alerts ?? {};
  const link = stats.link ?? {};
  const vision = stats.vision ?? {};
  const gateway = stats.gateway ?? {};
  const has = (value) => value != null;
  return [
    ["การขับ", [
      ["รถรายงานอยู่", has(car.online_s) ? duration(car.online_s) : null],
      ["กำลังเคลื่อนที่", has(car.moving_s) ? duration(car.moving_s) : null],
      ["ถอยหลัง", car.reverse_s ? duration(car.reverse_s) : null],
      ["ความเร็วเฉลี่ย", car.speed_cms ? number(car.speed_cms.avg) + " ซม./วิ." : null],
      ["โหมด", car.mode_share_pct ? shares(car.mode_share_pct, MODES) : null],
    ]],
    ["ความปลอดภัย", [
      ["เบรกอัตโนมัติ", has(car.auto_brake_events) ? `${car.auto_brake_events} ครั้ง รวม ${number(car.brake_time_s)} วินาที` : null],
      ["เซนเซอร์ชน", has(car.crash_events) ? car.crash_events + " ครั้ง" : null],
      ["ใกล้สิ่งกีดขวางสุด", has(car.closest_obstacle_cm) ? number(car.closest_obstacle_cm) + " ซม." : null],
      ["ระยะสิ่งกีดขวางกลาง", car.dist_cm ? number(car.dist_cm.p50) + " ซม." : null],
      ["เอียงมากสุด", has(car.max_tilt_deg) ? number(car.max_tilt_deg) + "°" : null],
      ["ท่าของตัวรถ", car.orient_share_pct ? shares(car.orient_share_pct, ORIENTS) : null],
      ["แจ้งเตือน", has(alerts.warn_events) ? `เตือน ${number(alerts.warn_events, 0)} อันตราย ${number(alerts.danger_events, 0)}` : null],
      ["ชนิดแจ้งเตือน", alerts.by_type && Object.keys(alerts.by_type).length ? counts(alerts.by_type, ALERTS) : null],
    ]],
    ["การเชื่อมต่อ", [
      ["คำสั่งไปกลับ (RTT) กลาง", link.rtt_ms ? number(link.rtt_ms.p50) + " ms" : null],
      ["RTT ช้าสุด 5%", link.rtt_ms ? number(link.rtt_ms.p95) + " ms" : null],
      ["รถตอบรับคำสั่ง", has(link.ack_rate_pct) ? number(link.ack_rate_pct) + "%" : null],
      ["อัตราส่งคำสั่ง", has(link.cmd_rate_hz) ? number(link.cmd_rate_hz) + " ครั้ง/วิ." : null],
      ["รถหลุด", stats.car || stats.link?.cmd_rate_hz ? (link.disconnects ?? 0) + " ครั้ง" : null],
    ]],
    ["ท่ามือ", [
      ["เฟรมจากกล้อง", has(vision.frames) ? `${number(vision.frames, 0)} เฟรม ที่ ${number(vision.fps ?? 0)} FPS` : null],
      ["ท่าที่อ่านได้", vision.gesture_share_pct ? shares(vision.gesture_share_pct) : null],
      ["ไม่เห็นมือ", has(vision.no_hand_pct) ? number(vision.no_hand_pct) + "%" : null],
    ]],
    ["Gateway", [
      ["กดแตร", has(gateway.horn_presses) ? gateway.horn_presses + " ครั้ง" : null],
      ["จำกัดความเร็ว", has(gateway.speed_limit_last) ? number(gateway.speed_limit_last * 100, 0) + "%" : null],
      ["พักการขับ", has(gateway.paused_pct) ? number(gateway.paused_pct) + "% ของเวลา" : null],
      ["แสงในห้อง", gateway.lux ? number(gateway.lux.avg, 0) + " lux" : null],
    ]],
  ];
}

function printSlip(snapshot) {
  const fresh = document.createDocumentFragment();
  for (const [title, rows] of sections(snapshot.stats)) {
    const section = document.createElement("section");
    const heading = document.createElement("h3");
    heading.textContent = title;
    section.append(heading);
    const shown = rows.filter(([, value]) => value != null);
    if (shown.length) {
      const list = document.createElement("dl");
      for (const [label, value] of shown) {
        const row = document.createElement("div");
        const term = document.createElement("dt");
        const detail = document.createElement("dd");
        term.textContent = label;
        detail.textContent = value;
        row.append(term, detail);
        list.append(row);
      }
      section.append(list);
    } else {
      const empty = document.createElement("p");
      empty.className = "slip-empty";
      empty.textContent = "ไม่มีข้อมูลในช่วงนี้";
      section.append(empty);
    }
    fresh.append(section);
  }
  slipBody.replaceChildren(fresh);
  slipMeta.textContent = `${WINDOW_NAMES[snapshot.minutes]}ล่าสุด อ่านเมื่อ ${clock(snapshot.at_ms, true)} น.`;
  element("slip-foot").textContent = `ตัวเลขชุดเดียวกับรายงานโค้ชและ Grafana อ่านใหม่ทุก ${snapshot.refresh_s} วินาที`;
  slip.setAttribute("aria-busy", "false");
  slip.dataset.state = "";
}

// Bold runs marked with ** become <strong>; everything else stays text, never HTML.
function inline(target, text) {
  text.split("**").forEach((piece, index) => {
    if (!piece) return;
    if (index % 2) {
      const strong = document.createElement("strong");
      strong.textContent = piece;
      target.append(strong);
    } else {
      target.append(piece);
    }
  });
}

// Paragraphs and bullet lists from the small subset of markdown the models write.
function prose(target, text) {
  let list = null;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) { list = null; continue; }
    const bullet = trimmed.match(/^(?:[*•-]|\d+[.)])\s+(.*)$/);
    if (bullet) {
      if (!list) { list = document.createElement("ul"); target.append(list); }
      const item = document.createElement("li");
      inline(item, bullet[1]);
      list.append(item);
    } else {
      list = null;
      const paragraph = document.createElement("p");
      inline(paragraph, trimmed);
      target.append(paragraph);
    }
  }
}

function showCoach(report) {
  const coach = element("coach");
  if (!report) { coach.hidden = true; return; }
  if (coach.dataset.at === String(report.at_ms)) return;
  coach.dataset.at = report.at_ms;
  const span = report.window_min ? ` จากข้อมูล ${report.window_min} นาที` : "";
  element("coach-meta").textContent = `เขียนเมื่อ ${clock(report.at_ms)} น.${span}`;
  const text = element("coach-text");
  const toggle = element("coach-toggle");
  text.replaceChildren();
  prose(text, report.text);
  // Show the summary first so the questions stay in view; the rest opens on request.
  text.classList.add("is-collapsed");
  coach.hidden = false;
  toggle.hidden = text.scrollHeight <= text.clientHeight + 4;
  if (toggle.hidden) text.classList.remove("is-collapsed");
  toggle.setAttribute("aria-expanded", "false");
  toggle.textContent = "อ่านรายงานทั้งฉบับ";
}

element("coach-toggle").addEventListener("click", ({ currentTarget }) => {
  const open = !element("coach-text").classList.toggle("is-collapsed");
  currentTarget.setAttribute("aria-expanded", open);
  currentTarget.textContent = open ? "ย่อรายงาน" : "อ่านรายงานทั้งฉบับ";
});

function setNotice(text) {
  notice.hidden = !text;
  notice.textContent = text;
}

function refreshForm() {
  const ready = canAsk && !waiting;
  input.disabled = send.disabled = !ready;
  for (const starter of starters.querySelectorAll("button")) starter.disabled = !ready;
}

// Read the statistics for the chosen window. The first read of a window takes about ten seconds.
async function loadData() {
  const wanted = minutes;
  const turn = ++loadCount;
  if (loaded?.minutes !== wanted) {
    slip.setAttribute("aria-busy", "true");
    slipMeta.textContent = `กำลังอ่าน ${WINDOW_NAMES[wanted]}ล่าสุดจาก InfluxDB ใช้เวลาราว ${wanted > 15 ? "15 ถึง 30" : "10"} วินาที`;
  }
  try {
    const reply = await fetch(`/chat/data?minutes=${wanted}`);
    const result = await reply.json().catch(() => ({}));
    if (turn !== loadCount) return;
    if (!reply.ok) throw new Error(result.error || "เซิร์ฟเวอร์อ่านข้อมูลไม่ได้");
    loaded = result;
    printSlip(result);
    showCoach(result.report);
    canAsk = result.gemini;
    setNotice(result.gemini ? "" : "ยังถามไม่ได้ เพราะเซิร์ฟเวอร์ไม่มี API key ของ Gemini ตั้งตัวแปร GEMINI_API_KEY แล้วเปิด chat.py ใหม่");
  } catch (error) {
    if (turn !== loadCount) return;
    // Without the database there is nothing true to answer from, so asking stops too.
    loaded = null;
    canAsk = false;
    slip.setAttribute("aria-busy", "false");
    slip.dataset.state = "error";
    slipBody.replaceChildren();
    slipMeta.textContent = error instanceof TypeError ? "ติดต่อเซิร์ฟเวอร์ไม่ได้ ตรวจว่า chat.py ยังทำงานอยู่" : error.message;
    setNotice("ยังถามไม่ได้จนกว่าจะอ่านข้อมูลของรถได้");
  }
  refreshForm();
}

function addTurn(question) {
  const turn = document.createElement("li");
  const asking = document.createElement("p");
  const answer = document.createElement("div");
  asking.className = "question";
  asking.textContent = question;
  answer.className = "answer";
  answer.dataset.state = "waiting";
  answer.textContent = "กำลังถาม Gemini";
  turn.append(asking, answer);
  log.append(turn);
  starters.hidden = true;
  scroller.scrollTop = scroller.scrollHeight;
  return answer;
}

async function ask(question) {
  const answer = addTurn(question);
  waiting = true;
  refreshForm();
  try {
    const reply = await fetch("/chat/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, minutes, turns: turns.slice(-MAX_TURNS) }),
    });
    const result = await reply.json().catch(() => ({}));
    if (!reply.ok || !result.answer) throw new Error(result.error || "เซิร์ฟเวอร์ตอบไม่ได้ ลองถามใหม่อีกครั้ง");
    answer.dataset.state = "";
    answer.replaceChildren();
    prose(answer, result.answer);
    const source = document.createElement("p");
    source.className = "source";
    source.textContent = `จากข้อมูล ${WINDOW_NAMES[result.minutes]}ล่าสุด ที่อ่านเมื่อ ${clock(result.at_ms, true)} น. ตอบโดย ${result.model}`;
    answer.after(source);
    turns.push({ role: "user", text: question }, { role: "model", text: result.answer });
  } catch (error) {
    answer.dataset.state = "error";
    answer.textContent = error instanceof TypeError ? "ติดต่อเซิร์ฟเวอร์ไม่ได้ ตรวจว่า chat.py ยังทำงานอยู่" : error.message;
  }
  waiting = false;
  refreshForm();
  scroller.scrollTop = scroller.scrollHeight;
  input.focus({ preventScroll: true });
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const question = input.value.trim();
  if (!question || !canAsk || waiting) return;
  input.value = "";
  ask(question);
});
starters.addEventListener("click", ({ target }) => {
  const starter = target.closest("button");
  if (starter && canAsk && !waiting) ask(starter.textContent);
});

element("window-switch").addEventListener("change", ({ target }) => {
  minutes = Number(target.value);
  try { localStorage.setItem("chat-window", minutes); } catch { /* the choice just won't be remembered */ }
  loadData();
});
try {
  const remembered = Number(localStorage.getItem("chat-window"));
  if (WINDOW_NAMES[remembered]) minutes = remembered;
} catch { /* start from the default window */ }
for (const option of document.querySelectorAll("input[name=window]")) option.checked = Number(option.value) === minutes;

// Read again once the slip is older than the server's refresh time for this window, and only
// while someone is looking, so a tab left in the background does not keep querying the Pi.
let reading = false;
async function keepFresh() {
  const due = !loaded || loaded.minutes !== minutes || Date.now() - loaded.at_ms > loaded.refresh_s * 1000;
  if (reading || document.hidden || !due) return;
  reading = true;
  await loadData();
  reading = false;
}
keepFresh();
setInterval(keepFresh, CHECK_MS);
document.addEventListener("visibilitychange", keepFresh);
