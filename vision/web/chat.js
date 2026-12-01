// Ask about the drive in plain words. The page keeps the numbers for the run on screen; the server
// adds what the car logged to InfluxDB and passes both to Gemini.
import { goal } from "./world.js";

const element = (id) => document.getElementById(id);
const round = (value) => Math.round(value * 10) / 10;
const MAX_TURNS = 6;

const freshRun = () => ({ seconds: 0, meters: 0, top: 0, finished: false, commands: {}, stops: {} });

function runSummary(run) {
  if (!run) return null;
  const commands = {};
  for (const [name, { times, seconds }] of Object.entries(run.commands)) commands[name] = { times, seconds: round(seconds) };
  return { seconds: round(run.seconds), meters: round(run.meters), top_kmh: Math.round(run.top), finished: run.finished, commands, stops: run.stops };
}

// Follow the simulator frame by frame and return a function that reports the drive so far.
function trackDrive(simulator) {
  const display = element("command");
  let current = freshRun();
  let previous = null;
  let finishedRuns = 0;
  let command = "";
  let state = "";
  let last = performance.now();

  function frame(now) {
    const elapsed = Math.min((now - last) / 1000, .1);
    last = now;
    // The odometer only goes back when the course is reset.
    if (simulator.distance < current.meters) {
      if (current.meters > 0) previous = current;
      current = freshRun();
      command = "";
    }
    current.meters = simulator.distance;
    current.top = Math.max(current.top, Math.abs(simulator.shownSpeed) * 3.6);
    const finished = simulator.state === "finished";
    if (finished && !current.finished) {
      current.finished = true;
      finishedRuns += 1;
    }
    const moving = !finished && simulator.distance > 0;
    if (moving) current.seconds += elapsed;

    const now_command = display.dataset.command || "STOP";
    const entry = current.commands[now_command] ??= { times: 0, seconds: 0 };
    if (now_command !== command) entry.times += 1;
    if (moving) entry.seconds += elapsed;
    command = now_command;

    if (simulator.state !== state && simulator.state && !finished) {
      current.stops[simulator.state] = (current.stops[simulator.state] ?? 0) + 1;
    }
    state = simulator.state;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  return () => ({
    vehicle: element("vehicle-type").value,
    control: element("control-mode").value,
    camera_on: element("camera-toggle").dataset.running === "true",
    finished_runs: finishedRuns,
    current: {
      ...runSummary(current),
      kmh_now: Math.round(Math.abs(simulator.shownSpeed) * 3.6),
      goal_meters: Math.round(Math.hypot(goal.x - simulator.x, goal.y - simulator.y)),
    },
    previous: runSummary(previous),
  });
}

export function attachChat(simulator) {
  const describeDrive = trackDrive(simulator);
  const pages = { guide: element("guide"), chat: element("chat") };
  const lead = element("chat-lead");
  const log = element("chat-log");
  const starters = element("chat-starters");
  const form = element("chat-form");
  const input = element("chat-question");
  const send = form.querySelector("button");
  const turns = [];
  let minutes = 15;
  let asked = false;

  // ---- The rail shows either the poses or the chat ----
  element("rail-switch").addEventListener("change", ({ target }) => {
    for (const [name, page] of Object.entries(pages)) page.hidden = name !== target.value;
    if (target.value === "chat" && !asked) checkSources();
  });

  function setReady(ready) {
    input.disabled = send.disabled = !ready;
    for (const starter of starters.querySelectorAll("button")) starter.disabled = !ready;
  }

  // Say where the answers will come from before the first question.
  async function checkSources() {
    asked = true;
    try {
      const reply = await fetch("/chat");
      if (!reply.ok) throw new Error(reply.status);
      const sources = await reply.json();
      minutes = sources.minutes;
      lead.dataset.state = sources.gemini ? "" : "blocked";
      setReady(sources.gemini);
      if (!sources.gemini) {
        lead.textContent = "ยังถามไม่ได้ เพราะเซิร์ฟเวอร์ไม่มี API key ของ Gemini ตั้งตัวแปร GEMINI_API_KEY แล้วเปิดเซิร์ฟเวอร์ใหม่";
      } else if (sources.influx) {
        lead.textContent = `Gemini ตอบจากข้อมูลที่รถส่งขึ้น InfluxDB ใน ${minutes} นาทีล่าสุด และจากรอบที่ขับในหน้านี้`;
      } else {
        lead.textContent = "Gemini ตอบจากรอบที่ขับในหน้านี้ ยังไม่ได้ต่อ InfluxDB จึงยังไม่เห็นข้อมูลจากรถจริง";
      }
    } catch {
      asked = false;
      lead.dataset.state = "blocked";
      lead.textContent = "ติดต่อเซิร์ฟเวอร์ไม่ได้ ตรวจว่า gesture_web.py ยังทำงานอยู่ แล้วเปิดแถบนี้ใหม่";
      setReady(false);
    }
  }

  function addTurn(question) {
    const turn = document.createElement("li");
    const asking = document.createElement("p");
    const answer = document.createElement("p");
    asking.className = "chat-question";
    asking.textContent = question;
    answer.className = "chat-answer";
    answer.dataset.state = "waiting";
    answer.textContent = "กำลังอ่านข้อมูล";
    turn.append(asking, answer);
    log.append(turn);
    starters.hidden = true;
    log.scrollTop = log.scrollHeight;
    return answer;
  }

  async function ask(question) {
    const answer = addTurn(question);
    setReady(false);
    try {
      const reply = await fetch("/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, turns: turns.slice(-MAX_TURNS), drive: describeDrive() }),
      });
      const result = await reply.json().catch(() => ({}));
      if (!reply.ok || !result.answer) throw new Error(result.error || "เซิร์ฟเวอร์ตอบไม่ได้ ลองถามใหม่อีกครั้ง");
      answer.dataset.state = "";
      answer.textContent = result.answer;
      const source = document.createElement("p");
      source.className = "chat-source";
      source.textContent = result.influx
        ? `จาก InfluxDB ${minutes} นาทีล่าสุด และรอบในหน้านี้`
        : result.influx_error ? "จากรอบในหน้านี้เท่านั้น " + result.influx_error : "จากรอบในหน้านี้";
      answer.after(source);
      turns.push({ role: "user", text: question }, { role: "model", text: result.answer });
    } catch (error) {
      answer.dataset.state = "error";
      answer.textContent = error instanceof TypeError ? "ติดต่อเซิร์ฟเวอร์ไม่ได้ ตรวจว่า gesture_web.py ยังทำงานอยู่" : error.message;
    }
    setReady(true);
    log.scrollTop = log.scrollHeight;
    input.focus({ preventScroll: true });
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question) return;
    input.value = "";
    ask(question);
  });
  starters.addEventListener("click", ({ target }) => {
    if (target.closest("button")) ask(target.closest("button").textContent);
  });
}
