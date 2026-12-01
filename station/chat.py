#!/usr/bin/env python3
"""chat.py — หน้าแชต: ถามเรื่องการขับของรถเป็นภาษาคน แล้วให้ Gemini ตอบจากสถิติใน InfluxDB

ตัวเลขทั้งหมดมาจาก report.collect() ชุดเดียวกับรายงานโค้ช คำตอบจึงตรงกับรายงานและ Grafana เสมอ
หน้าเว็บแสดงสถิติชุดที่ใช้ตอบไว้ข้างบทสนทนา และเปิดด้วยรายงานโค้ชล่าสุดจาก measurement ai_report

รัน (บนโน้ตบุ๊ก):
  export GEMINI_API_KEY=...                    # สร้างที่ https://aistudio.google.com/apikey
  export INFLUX_URL=http://pi.local:8086       # ค่าอื่นของ InfluxDB ใช้ค่าเริ่มต้นเดียวกับ report.py
  python station/chat.py --open                # เปิด http://127.0.0.1:8766/
จะใส่สองค่านี้ในไฟล์ .env ที่โฟลเดอร์โปรเจกต์แทนก็ได้ (ไฟล์นี้ git ไม่เก็บ)
รันบน Pi ให้เครื่องอื่นในวงเปิดได้:  python station/chat.py --host 0.0.0.0
"""
import argparse
import asyncio
import json
import os
import time
import urllib.error
import webbrowser
from pathlib import Path

from aiohttp import ClientError, ClientSession, ClientTimeout, web


def load_env(path):
    """ตั้งตัวแปรจากไฟล์ .env (บรรทัดละ KEY=VALUE) โดยไม่ทับค่าที่ตั้งไว้ใน environment แล้ว"""
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        key, found, value = line.strip().removeprefix("export ").partition("=")
        if found and key.strip() and not key.startswith("#"):
            os.environ.setdefault(key.strip(), value.strip().strip("'\""))


# ต้องอ่าน .env ก่อน import report เพราะ report อ่านค่า INFLUX_* และ GEMINI_MODEL ตอน import
load_env(Path(__file__).resolve().parents[1] / ".env")

import report  # noqa: E402


WEB_ROOT = Path(__file__).with_name("chat_web")
FONT_ROOT = Path(__file__).resolve().parents[1] / "vision" / "web" / "fonts"
PAGE_FILES = {
    "/chat/": WEB_ROOT / "index.html",
    "/chat/chat.css": WEB_ROOT / "chat.css",
    "/chat/chat.js": WEB_ROOT / "chat.js",
}
FONT_FILES = {f"/fonts/{font.name}": font for pattern in ("*.woff2", "*.css") for font in FONT_ROOT.glob(pattern)}
SNAPSHOTS = web.AppKey("chat_snapshots", dict)
LOADING = web.AppKey("chat_loading", dict)
HTTP = web.AppKey("chat_http", ClientSession)
WINDOWS = (5, 15, 60)            # ช่วงเวลา (นาที) ที่หน้าเว็บเลือกได้
REFRESH_S = {5: 30, 15: 30, 60: 120}   # หน้าเว็บขอสถิติใหม่บ่อยแค่ไหน (ช่วงยาวอ่านหนักกว่า จึงห่างกว่า)
ANSWER_MAX_AGE_S = 150           # คำถามตอบจากสถิติชุดที่แสดงอยู่ ถ้าเก่ากว่านี้จึงอ่านใหม่
MAX_QUESTION = 300
MAX_TURNS = 8
GEMINI_API = os.getenv("GEMINI_API_URL", "https://generativelanguage.googleapis.com/v1beta").rstrip("/")

SYSTEM = """You answer questions about a gesture-controlled IoT car for the students who built it.
The car is driven by hand gestures seen by a laptop camera (MediaPipe), sent over MQTT through a
Raspberry Pi gateway to an ESP32. It has an ultrasonic distance sensor, an automatic brake that
triggers at 20 cm, a tilt sensor and a horn. The gateway has a horn button and a speed-limit dial.

Answer only from the JSON in the latest message. Never invent a number. If the data does not cover
the question, say in everyday words what was not recorded (for example, that the gesture camera
logged nothing in this period). Reply in the language of the latest question, even when earlier
turns used another language. Write plain text without markdown, at most four short sentences, and
give the numbers you used with their units. Describe things in everyday words: never show JSON
field names such as auto_brake_events or window_min, and never put them in brackets.

"stats" covers the last "window_min" minutes. A missing section means nothing was logged for it.
- car: online_s is how long the car was reporting, moving_s how long it was commanded to move,
  reverse_s how long in reverse. auto_brake_events counts each time the automatic brake switched on
  and brake_time_s is how long it stayed on. crash_events counts crash-sensor hits. dist_cm
  summarises the obstacle distance (n readings, min, avg, p50, p95, max) and closest_obstacle_cm is
  the nearest reading. no_echo_pct is the share of readings where the sensor saw nothing in range.
  max_tilt_deg, max_pitch_deg and max_roll_deg are in degrees; orient_share_pct is the share of
  time in each orientation (flat, tilt_left, on_side, flipped and so on). speed_cms is measured
  speed in cm/s. straight_line_yaw_dps is the drift while driving straight (lower is straighter).
  mode_share_pct is the share of time in each drive mode. speed_limit_last is the dial, 0 to 1.
- alerts: warn_events and danger_events count safety alerts from the car; by_type splits them.
- link: disconnects counts each time the car reported offline. cmd_rate_hz is how often commands
  were sent. rtt_ms summarises the command round-trip time in milliseconds and ack_rate_pct is the
  share of commands the car acknowledged.
- vision: frames and fps of the gesture camera, gesture_share_pct per recognised gesture, and
  no_hand_pct for frames with no hand.
- gateway: horn_presses on the gateway button, speed_limit_last, and paused_pct.

"coach_report" is the latest report an AI coach wrote from the same kind of statistics, with the
time it was written. It may cover a different window, so prefer "stats" when the two disagree."""


class ChatError(Exception):
    """A failure with a message the page can show as it is."""


# ---------- InfluxDB (ผ่าน report.py) ----------
def latest_report():
    """รายงานโค้ชล่าสุดใน 24 ชั่วโมง หรือ None"""
    rows = report.flux(
        f'from(bucket: "{report.INFLUX_BUCKET}") |> range(start: -24h)'
        ' |> filter(fn: (r) => r._measurement == "ai_report"'
        ' and (r._field == "text" or r._field == "model" or r._field == "window_min"))'
        ' |> last() |> keep(columns: ["_time", "_field", "_value"])')
    found = {row["_field"]: row for row in rows if row.get("_field")}
    if "text" not in found:
        return None
    window = found.get("window_min", {}).get("_value")
    return {"text": found["text"]["_value"].replace("  ⏎ ", "\n"),
            "model": found.get("model", {}).get("_value"),
            "window_min": round(float(window)) if window else None,
            "at_ms": round(report.parse_time(found["text"]["_time"]) * 1000)}


def load(minutes):
    """อ่านสถิติของช่วงเวลาหนึ่งกับรายงานโค้ชล่าสุด (blocking: รันใน thread)"""
    try:
        stats = report.collect(minutes)
    except urllib.error.HTTPError as error:
        reason = "token หรือ org ไม่ถูกต้อง" if error.code in (401, 403) else f"InfluxDB ตอบ {error.code}"
        raise ChatError(f"อ่าน InfluxDB ที่ {report.INFLUX_URL} ไม่ได้: {reason}")
    except (OSError, ValueError) as error:
        raise ChatError(f"ต่อ InfluxDB ที่ {report.INFLUX_URL} ไม่ได้ ตรวจว่า Pi เปิดอยู่และตั้ง INFLUX_URL ถูก"
                        f" ({type(error).__name__})")
    try:
        coach = latest_report()
    except (OSError, ValueError, KeyError):
        coach = None             # ไม่มีรายงานก็ยังถามจากสถิติได้
    return {"minutes": minutes, "at_ms": round(time.time() * 1000), "stats": stats, "report": coach}


async def snapshot(app, minutes, max_age):
    """สถิติของช่วงเวลา: ใช้ชุดที่อ่านไว้ถ้ายังใหม่พอ และไม่อ่านซ้อนกันเมื่อมีคำขอพร้อมกัน"""
    cached = app[SNAPSHOTS].get(minutes)
    if cached and time.time() * 1000 - cached["at_ms"] < max_age * 1000:
        return cached
    task = app[LOADING].get(minutes)
    if task is None:
        task = app[LOADING][minutes] = asyncio.create_task(asyncio.to_thread(load, minutes))
        task.add_done_callback(lambda _task: app[LOADING].pop(minutes, None))
    app[SNAPSHOTS][minutes] = await asyncio.shield(task)
    return app[SNAPSHOTS][minutes]


# ---------- Gemini ----------
async def ask_gemini(http, question, turns, data):
    contents = [{"role": "model" if turn["role"] == "model" else "user", "parts": [{"text": turn["text"]}]}
                for turn in turns]
    facts = json.dumps(data, ensure_ascii=False)
    # คำสั่งเรื่องภาษาอยู่ติดกับคำถาม เพราะเมื่อบทสนทนาก่อนหน้าเป็นอีกภาษา รุ่นเล็กมักตอบตามภาษาเดิม
    contents.append({"role": "user", "parts": [{"text": (
        f"Data:\n{facts}\n\nQuestion: {question}\n\n(Answer in the language this question is written in.)")}]})
    body = {"systemInstruction": {"parts": [{"text": SYSTEM}]}, "contents": contents}
    problem = "ยังไม่ได้ตั้งรุ่นของ Gemini"
    # ลองทีละรุ่นตามลำดับเดียวกับรายงานโค้ช: รุ่นที่ไม่มี โควตาเต็ม หรือ server ยุ่ง ให้ข้ามไปรุ่นถัดไป
    for model in report.GEMINI_MODELS:
        try:
            async with http.post(f"{GEMINI_API}/models/{model}:generateContent", json=body,
                                 headers={"x-goog-api-key": os.environ["GEMINI_API_KEY"]},
                                 timeout=ClientTimeout(total=30)) as reply:
                status = reply.status
                result = await reply.json(content_type=None)
        except (ClientError, asyncio.TimeoutError, ValueError) as error:
            problem = f"ต่อ Gemini ไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่ ({type(error).__name__})"
            continue
        if status == 200:
            parts = ((result.get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
            answer = "".join(part.get("text", "") for part in parts if not part.get("thought")).strip()
            if answer:
                return answer, model
            problem = "Gemini ไม่ได้ส่งคำตอบกลับมา ลองถามใหม่อีกครั้ง"
            continue
        detail = (result.get("error") or {}).get("message", "") if isinstance(result, dict) else ""
        problem = {
            400: "Gemini ไม่รับคำขอนี้ ตรวจว่า GEMINI_API_KEY ถูกต้อง",
            401: "GEMINI_API_KEY ใช้ไม่ได้ สร้าง key ใหม่ที่ Google AI Studio",
            403: "GEMINI_API_KEY ไม่มีสิทธิ์ใช้ Gemini",
            404: f"key นี้ใช้รุ่น {model} ไม่ได้ ตั้ง GEMINI_MODEL เป็นรุ่นที่ใช้ได้",
            429: "ใช้ Gemini ครบโควตาแล้ว รอสักครู่แล้วถามใหม่",
        }.get(status, f"Gemini ตอบ {status} ลองถามใหม่อีกครั้ง")
        if detail:
            problem += f" ({detail[:160]})"
        if status not in report.RETRY_NEXT_MODEL:
            break
    raise ChatError(problem)


# ---------- เว็บ ----------
def add_chat_routes(app, beside_simulator=False):
    """เพิ่มหน้าแชตที่ /chat/ และ API ที่ /chat/data กับ /chat/ask ให้ app

    เซิร์ฟเวอร์ของหน้า Sim (vision/gesture_web.py) เรียกฟังก์ชันนี้ด้วย beside_simulator=True
    หน้าแชตจึงแสดงแท็บกลับไปหน้า Sim ซึ่งอยู่ที่ / ของเซิร์ฟเวอร์เดียวกัน
    """
    app[SNAPSHOTS], app[LOADING] = {}, {}

    async def open_http(app):
        app[HTTP] = ClientSession()
        yield
        await app[HTTP].close()

    async def show_page(request):
        if request.path != "/chat/":
            return web.FileResponse(PAGE_FILES[request.path])
        page = PAGE_FILES["/chat/"].read_text(encoding="utf-8")
        if beside_simulator:
            page = page.replace('data-simulator="false"', 'data-simulator="true"')
        return web.Response(text=page, content_type="text/html")

    async def to_page(_request):
        raise web.HTTPFound("/chat/")

    def window(text):
        try:
            minutes = int(text)
        except (TypeError, ValueError):
            minutes = None
        if minutes not in WINDOWS:
            raise web.HTTPBadRequest(text=f"minutes must be one of {WINDOWS}")
        return minutes

    async def data(request):
        try:
            minutes = window(request.query.get("minutes"))
            found = await snapshot(request.app, minutes, REFRESH_S[minutes] - 5)
        except ChatError as error:
            return web.json_response({"error": str(error)}, status=502)
        return web.json_response({**found, "refresh_s": REFRESH_S[minutes],
                                  "gemini": bool(os.getenv("GEMINI_API_KEY"))})

    async def ask(request):
        # รับคำถามจากหน้านี้เท่านั้น ไม่ให้เว็บอื่นใช้ key ผ่านเบราว์เซอร์ของผู้ใช้
        if request.headers.get("Origin") != f"{request.scheme}://{request.host}":
            raise web.HTTPForbidden()
        try:
            body = await request.json()
            question = body["question"].strip()
            turns = [{"role": turn["role"], "text": turn["text"][:2000]} for turn in body.get("turns", [])]
        except (ValueError, KeyError, TypeError, AttributeError):
            raise web.HTTPBadRequest(text="Expected a question")
        if not question or len(question) > MAX_QUESTION:
            raise web.HTTPBadRequest(text="Question is empty or too long")
        minutes = window(body.get("minutes"))
        if not os.getenv("GEMINI_API_KEY"):
            return web.json_response({"error": "ยังไม่ได้ตั้ง GEMINI_API_KEY ให้เซิร์ฟเวอร์"}, status=503)
        try:
            found = await snapshot(request.app, minutes, ANSWER_MAX_AGE_S)
            answer, model = await ask_gemini(request.app[HTTP], question, turns[-MAX_TURNS:],
                                             {"stats": found["stats"], "coach_report": found["report"]})
        except ChatError as error:
            return web.json_response({"error": str(error)}, status=502)
        return web.json_response({"answer": answer, "model": model, "minutes": minutes, "at_ms": found["at_ms"]})

    app.cleanup_ctx.append(open_http)
    app.add_routes([web.get(path, show_page) for path in PAGE_FILES])
    app.router.add_get("/chat", to_page)
    app.router.add_get("/chat/data", data)
    app.router.add_post("/chat/ask", ask)


def make_app(open_url=None):
    """เซิร์ฟเวอร์ที่มีแต่หน้าแชต: หน้าแรกพาไป /chat/ และเสิร์ฟฟอนต์เอง"""
    app = web.Application()
    add_chat_routes(app)

    async def home(_request):
        raise web.HTTPFound("/chat/")

    async def show_font(request):
        return web.FileResponse(FONT_FILES[request.path])

    async def launch_browser(_app):
        asyncio.get_running_loop().call_later(0.5, webbrowser.open, open_url)

    app.router.add_get("/", home)
    app.add_routes([web.get(path, show_font) for path in FONT_FILES])
    if open_url:
        app.on_startup.append(launch_browser)
    return app


def main():
    parser = argparse.ArgumentParser(description="Chat page for the Gesture Car's driving data")
    parser.add_argument("--port", type=int, default=8766)
    parser.add_argument("--host", default="127.0.0.1", help="ใช้ 0.0.0.0 เมื่อรันบน Pi ให้เครื่องอื่นเปิดได้")
    parser.add_argument("--open", action="store_true", help="เปิดเบราว์เซอร์ตอนเริ่ม")
    args = parser.parse_args()
    url = f"http://127.0.0.1:{args.port}/chat/"
    if not os.getenv("GEMINI_API_KEY"):
        print("[chat] ยังไม่ได้ตั้ง GEMINI_API_KEY: หน้าเว็บจะแสดงสถิติได้ แต่ยังถามไม่ได้", flush=True)
    print(f"[chat] InfluxDB {report.INFLUX_URL} (org {report.INFLUX_ORG}, bucket {report.INFLUX_BUCKET})", flush=True)
    web.run_app(make_app(url if args.open else None), host=args.host, port=args.port,
                print=lambda message: print(message, flush=True))


if __name__ == "__main__":
    main()
