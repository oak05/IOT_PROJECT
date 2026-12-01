#!/usr/bin/env python3
"""report.py — AI service: สรุปการขับรอบล่าสุดด้วย Gemini

ขั้นตอน:  InfluxDB (bucket car) → คำนวณสถิติด้วย Python (ตัวเลขทั้งหมดมาจากที่นี่)
          → Gemini เขียนรายงานโค้ชภาษาไทยจากตัวเลขนั้น
          → เขียนกลับ InfluxDB (measurement ai_report) ให้ Grafana แสดง + MQTT ai/report (retain) + ไฟล์ .md

ติดตั้ง (บน Pi):  ~/venv/bin/pip install google-genai paho-mqtt
ตั้งค่า:          export GEMINI_API_KEY=...        (สร้างที่ https://aistudio.google.com/apikey)
รัน:
  ~/venv/bin/python report.py                   # รายงาน 10 นาทีล่าสุด
  ~/venv/bin/python report.py --minutes 30
  ~/venv/bin/python report.py --dry-run         # ไม่เรียก Gemini แค่โชว์สถิติ + prompt
  ~/venv/bin/python report.py --serve           # รอคำสั่งทาง MQTT ai/request {"minutes":10}
  ~/venv/bin/python report.py --serve --every 5 # + ทำรายงานเองทุก 5 นาที
"""
import argparse
import csv
import io
import json
import os
import statistics
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

INFLUX_URL = os.getenv("INFLUX_URL", "http://localhost:8086")
INFLUX_ORG = os.getenv("INFLUX_ORG", "iotcar")
INFLUX_BUCKET = os.getenv("INFLUX_BUCKET", "car")
INFLUX_TOKEN = os.getenv("INFLUX_TOKEN", "iotcar-token")
MQTT_HOST = os.getenv("MQTT_HOST", "localhost")
# ลองตามลำดับ ถ้า 404 หมดจะหาเองจาก models.list() (Google เลิกให้ใช้ model รุ่นเก่ากับ key ใหม่บ่อย)
# วัดบน Pi 1 ธ.ค.: 3.5-flash ~7 s, 3.5-flash-lite ~2 s ส่วน 3.6–3.8 ตอบ 503/504 บ่อยช่วงคนใช้เยอะ
GEMINI_MODELS = [m for m in [os.getenv("GEMINI_MODEL"), "gemini-3.5-flash-lite", "gemini-3.5-flash"] if m]
REPORT_DIR = Path(os.getenv("REPORT_DIR", Path.home() / "reports"))
SENSOR_PERIOD_S = 0.2          # car/sensors 5 Hz


# ---------- InfluxDB ----------
def flux(query):
    """รัน Flux แล้วคืน list ของ dict (อ่าน CSV หลายตารางได้)"""
    body = json.dumps({"query": query, "type": "flux", "dialect": {"annotations": []}}).encode()
    req = urllib.request.Request(
        f"{INFLUX_URL}/api/v2/query?org={INFLUX_ORG}", data=body, method="POST",
        headers={"Authorization": f"Token {INFLUX_TOKEN}", "Content-Type": "application/json",
                 "Accept": "application/csv"})
    with urllib.request.urlopen(req, timeout=30) as r:
        text = r.read().decode()
    rows, header = [], None
    for line in csv.reader(io.StringIO(text)):
        if not line or all(c == "" for c in line):
            header = None
            continue
        if header is None:
            header = line
            continue
        rows.append(dict(zip(header, line)))
    return rows


def parse_time(s):
    # 2026-12-01T10:00:00.123456789Z → ตัดเหลือ microsecond ให้ datetime อ่านได้
    s = s.rstrip("Z")
    if "." in s:
        head, frac = s.split(".")
        s = f"{head}.{frac[:6]:0<6}"
    return datetime.fromisoformat(s).replace(tzinfo=timezone.utc).timestamp()


def value(v):
    if v in ("true", "false"):
        return v == "true"
    try:
        return float(v)
    except ValueError:
        return v


def topic_rows(topic, minutes, fields=None):
    """ข้อมูลของ topic หนึ่ง จัดเป็นแถวละ timestamp: [{'_t': epoch, field: value, ...}]"""
    field_filter = ""
    if fields:
        field_filter = " and (" + " or ".join(f'r._field == "{f}"' for f in fields) + ")"
    q = (f'from(bucket: "{INFLUX_BUCKET}") |> range(start: -{int(minutes)}m)'
         f' |> filter(fn: (r) => r._measurement == "mqtt_consumer" and r.topic == "{topic}"{field_filter})'
         f' |> keep(columns: ["_time", "_field", "_value"])')
    merged = {}
    for r in flux(q):
        merged.setdefault(r["_time"], {})[r["_field"]] = value(r["_value"])
    out = []
    for t, fields_ in merged.items():
        fields_["_t"] = parse_time(t)
        out.append(fields_)
    out.sort(key=lambda r: r["_t"])
    return out


# ---------- สถิติ (ตัวเลขทั้งหมดในรายงานมาจากตรงนี้) ----------
def rising(rows, key, test=bool):
    count, prev = 0, False
    for r in rows:
        cur = test(r.get(key, False))
        if cur and not prev:
            count += 1
        prev = cur
    return count


def pct(n, total):
    return round(100 * n / total, 1) if total else 0.0


def summary(xs, digits=1):
    if not xs:
        return None
    xs = sorted(xs)
    return {"n": len(xs), "min": round(xs[0], digits), "avg": round(statistics.fmean(xs), digits),
            "p50": round(xs[len(xs) // 2], digits), "p95": round(xs[min(len(xs) - 1, int(len(xs) * 0.95))], digits),
            "max": round(xs[-1], digits)}


def rtt_from_journal(minutes):
    """RTT ที่ controller วัดเอง (ACK seq=… RTT=… ms) จาก journald — แม่นกว่า timestamp ของ Telegraf"""
    try:
        out = subprocess.run(["journalctl", "-u", "iotcar-controller", "--since", f"-{int(minutes)}min",
                              "-o", "cat", "--no-pager"], capture_output=True, text=True, timeout=15).stdout
    except (OSError, subprocess.SubprocessError):
        return []
    return [float(line.rsplit("RTT=", 1)[1].split()[0]) for line in out.splitlines() if "RTT=" in line]


def rtt_from_influx(cmds, acks):
    """สำรอง: จับคู่ seq ของ car/cmd กับ car/ack (เวลาที่ Telegraf รับบน Pi)"""
    sent = {}
    for r in cmds:
        if isinstance(r.get("seq"), float) and r["seq"] > 0:
            sent.setdefault(int(r["seq"]), r["_t"])
    got = {}
    for r in acks:
        if isinstance(r.get("seq"), float):
            got.setdefault(int(r["seq"]), r["_t"])
    return [(got[s] - t) * 1000 for s, t in sent.items() if s in got and 0 <= got[s] - t < 2], len(sent)


def _names(text):
    return [name.strip() for name in text.split(",") if name.strip()] if isinstance(text, str) else []


def device_summary(rows):
    """สิ่งที่ต่อกับ Gateway (จาก pi/inventory): รายชื่อใช้ค่าล่าสุด ส่วนสุขภาพดูทั้งช่วงเวลา"""
    if not rows:
        return None
    last = rows[-1]
    d = {"wifi_ssid": last.get("wifi_ssid"),
         "wifi_peers": _names(last.get("wifi_peers")),
         "usb_devices": _names(last.get("usb_devices")),
         "bluetooth_paired": _names(last.get("bt_paired")),
         "services_down": _names(last.get("services_down")),
         "containers_down": _names(last.get("containers_down"))}
    for key, source in (("bluetooth_connected", "bt_connected_count"), ("mqtt_clients", "mqtt_clients")):
        if isinstance(last.get(source), float):
            d[key] = int(last[source])
    if isinstance(last.get("disk_used_pct"), float):
        d["disk_used_pct"] = last["disk_used_pct"]

    def seen(key):
        return [r[key] for r in rows if isinstance(r.get(key), float)]

    for key, source, pick in (("cpu_temp_max_c", "cpu_temp_c", max), ("wifi_rssi_min_dbm", "wifi_rssi_dbm", min),
                              ("ext5v_min_v", "ext5v_v", min)):
        if seen(source):
            d[key] = pick(seen(source))
    if seen("undervolt"):
        d["undervolt_pct"] = pct(sum(1 for v in seen("undervolt") if v), len(seen("undervolt")))
    peers = seen("wifi_peer_count")
    if peers:
        d["wifi_peer_changes"] = sum(1 for a, b in zip(peers, peers[1:]) if a != b)
    return d


def _since_boot_increase(values):
    """การเพิ่มขึ้นของตัวนับที่เริ่มจาก 0 ทุกครั้งที่บอร์ดรีบูต (ค่าที่ลดลง = รีบูต นับต่อจาก 0)"""
    return int(sum(b - a if b >= a else b for a, b in zip(values, values[1:])))


def car_health_summary(rows):
    """สุขภาพของรถ (จาก car/health)"""
    if not rows:
        return None

    def seen(key):
        return [r[key] for r in rows if isinstance(r.get(key), float)]

    h = {}
    if isinstance(rows[-1].get("ip"), str):
        h["ip"] = rows[-1]["ip"]
    for key, source, pick in (("wifi_rssi_min_dbm", "rssi", min), ("free_heap_min_bytes", "heap", min),
                              ("g_peak_max", "g_peak", max)):
        if seen(source):
            h[key] = pick(seen(source))
    uptimes = seen("uptime_s")
    if uptimes:
        h["uptime_s"] = int(uptimes[-1])
        h["restarts"] = sum(1 for a, b in zip(uptimes, uptimes[1:]) if b < a)
    for key, source in (("watchdog_trips", "wd_trips"), ("mqtt_reconnects", "reconnects")):
        if seen(source):
            h[key] = _since_boot_increase(seen(source))
    return h


def collect(minutes):
    sensors = topic_rows("car/sensors", minutes)
    drive = [r for r in sensors if "scan_angle" not in r]
    scans = [r for r in sensors if "scan_angle" in r]
    cmds = topic_rows("car/cmd", minutes, ["seq", "mode", "v"])
    acks = topic_rows("car/ack", minutes, ["seq"])
    status = topic_rows("car/status", minutes, ["state"])
    alerts = topic_rows("car/alert", minutes)
    gestures = topic_rows("vision/gesture", minutes, ["g"])
    pi_env = topic_rows("pi/env", minutes)
    inventory = topic_rows("pi/inventory", minutes)
    car_health = topic_rows("car/health", minutes)

    s = {"window_min": minutes,
         "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M"),
         "data_points": {"car_sensors": len(drive), "car_cmd": len(cmds), "car_ack": len(acks),
                         "vision_gesture": len(gestures), "pi_env": len(pi_env),
                         "pi_inventory": len(inventory), "car_health": len(car_health)}}

    if drive:
        moving = [r for r in drive if abs(r.get("v", 0) or 0) > 0.05]
        dists = [r["dist_cm"] for r in drive if isinstance(r.get("dist_cm"), float) and r["dist_cm"] < 900]
        s["car"] = {
            "online_s": round(len(drive) * SENSOR_PERIOD_S),
            "moving_s": round(len(moving) * SENSOR_PERIOD_S),
            "reverse_s": round(sum(1 for r in moving if r.get("v", 0) < 0) * SENSOR_PERIOD_S),
            "mode_share_pct": {m: pct(n, len(drive)) for m, n in Counter(r.get("mode", "?") for r in drive).items()},
            "auto_brake_events": rising(drive, "brake"),
            "brake_time_s": round(sum(1 for r in drive if r.get("brake")) * SENSOR_PERIOD_S, 1),
            "crash_events": rising(drive, "crash"),
            "dist_cm": summary(dists),
            "closest_obstacle_cm": round(min(dists), 1) if dists else None,
            "no_echo_pct": pct(sum(1 for r in drive if (r.get("dist_cm") or 0) >= 900), len(drive)),
            "scan_sweeps": sum(1 for r in scans if r.get("scan_angle") == 15.0),
        }
        if any("tilt" in r for r in drive):
            s["car"]["max_tilt_deg"] = round(max(abs(r.get("tilt", 0) or 0) for r in drive), 1)
        if any("pitch" in r for r in drive):
            s["car"]["max_pitch_deg"] = round(max(abs(r.get("pitch", 0) or 0) for r in drive), 1)
            s["car"]["max_roll_deg"] = round(max(abs(r.get("roll", 0) or 0) for r in drive), 1)
            s["car"]["orient_share_pct"] = {o: pct(n, len(drive))
                                            for o, n in Counter(r.get("orient", "?") for r in drive).items()}
        speeds = [abs(r["spd_cms"]) for r in moving if isinstance(r.get("spd_cms"), float) and r["spd_cms"]]
        if speeds:
            s["car"]["speed_cms"] = summary(speeds)
        straight = [abs(r["yaw_dps"]) for r in moving
                    if isinstance(r.get("yaw_dps"), float) and abs(r.get("steer", 0) or 0) < 0.05]
        if straight:
            s["car"]["straight_line_yaw_dps"] = summary(straight)   # ยิ่งต่ำยิ่งวิ่งตรง (heading hold)
        if any("limit" in r for r in drive):
            s["car"]["speed_limit_last"] = drive[-1].get("limit")

    if alerts:
        s["alerts"] = {"warn_events": sum(1 for a in alerts if a.get("level") == 1.0),
                       "danger_events": sum(1 for a in alerts if a.get("level") == 2.0),
                       "by_type": dict(Counter(a.get("type", "?") for a in alerts if a.get("level", 0) > 0))}

    s["link"] = {"disconnects": sum(1 for r in status if r.get("state") == "offline")}
    if cmds:
        span = cmds[-1]["_t"] - cmds[0]["_t"]
        s["link"]["cmd_rate_hz"] = round(len(cmds) / span, 1) if span > 0 else None
        s["link"]["cmd_mode_share_pct"] = {m: pct(n, len(cmds)) for m, n in Counter(r.get("mode", "?") for r in cmds).items()}
    rtts = rtt_from_journal(minutes)
    if rtts:
        s["link"]["rtt_ms"] = summary(rtts)
        s["link"]["rtt_source"] = "controller (journald)"
    elif cmds and acks:
        rtts, n_sent = rtt_from_influx(cmds, acks)
        s["link"]["rtt_ms"] = summary(rtts)
        s["link"]["rtt_source"] = "influx timestamps (approx)"
        s["link"]["ack_rate_pct"] = pct(len(rtts), n_sent)

    if gestures:
        span = gestures[-1]["_t"] - gestures[0]["_t"]
        labels = Counter(r.get("g", "?") for r in gestures)
        s["vision"] = {"frames": len(gestures),
                       "fps": round(len(gestures) / span, 1) if span > 0 else None,
                       "gesture_share_pct": {g: pct(n, len(gestures)) for g, n in labels.most_common(6)},
                       "no_hand_pct": pct(labels.get("None", 0), len(gestures))}

    if pi_env:
        presses = [r["btn_presses"] for r in pi_env if isinstance(r.get("btn_presses"), float)]
        luxes = [r["lux"] for r in pi_env if isinstance(r.get("lux"), float)]
        s["gateway"] = {"horn_presses": int(max(presses) - min(presses)) if presses else None,
                        "speed_limit_last": pi_env[-1].get("limit"),
                        "paused_pct": pct(sum(1 for r in pi_env if r.get("paused")), len(pi_env))}
        if luxes:
            s["gateway"]["lux"] = summary(luxes)
    if inventory:
        s["devices"] = device_summary(inventory)
    if car_health:
        s["car_health"] = car_health_summary(car_health)
    return s


# ---------- Gemini ----------
SYSTEM = """คุณคือโค้ชการขับและวิศวกรระบบ IoT ของโปรเจกต์ "Gesture-Controlled IoT Car"
รถ 2 ล้อขับด้วยท่ามือผ่านกล้อง MacBook (MediaPipe) → MQTT → Raspberry Pi → ESP32-S3
รถมี HC-SR04 + servo scan, MPU6050 (เอียง/คว่ำ/heading hold), แตร, auto-brake ที่ 20 cm, watchdog 300 ms
Pi มีสวิตช์กดแตร และ rotary encoder ปรับความเร็วสูงสุด

ใน JSON: "devices" = สิ่งที่ต่อกับ Pi ตอนท้ายช่วงเวลา (wifi_peers คือ "IP MAC" ของเครื่องในวง Wi-Fi เดียวกัน,
services_down/containers_down คือโปรแกรมบน Pi ที่ไม่ได้รัน, undervolt_pct คือสัดส่วนเวลาที่ไฟเลี้ยง Pi ตก)
"car_health" = สุขภาพของ ESP32 บนรถ (restarts = จำนวนครั้งที่บอร์ดรีบูต, watchdog_trips = จำนวนครั้งที่รถหยุดเอง
เพราะไม่ได้รับคำสั่งเกิน 300 ms, g_peak_max = แรง g สูงสุด) ถ้าไม่มี key ไหนแปลว่าไม่มีข้อมูล ไม่ใช่ไม่มีอุปกรณ์

เขียนรายงานภาษาไทย ใช้ศัพท์เทคนิคภาษาอังกฤษได้ จากสถิติ JSON ที่ให้เท่านั้น
กติกา:
- ใช้เฉพาะตัวเลขที่มีใน JSON ห้ามแต่งตัวเลขเพิ่ม ถ้าไม่มีข้อมูลส่วนไหนให้บอกว่าไม่มีข้อมูล
- ไม่เกิน 220 คำ เป็น Markdown หัวข้อตามนี้:
  **สรุปรอบนี้** (1–2 ประโยค)
  **โค้ชการขับ** (2–3 bullet: การเบรก การเข้าใกล้สิ่งกีดขวาง ความนิ่งของท่ามือ ความเร็ว)
  **สุขภาพระบบ** (2–3 bullet: RTT, อัตราคำสั่ง, fps, การหลุด, sensor ผิดปกติ เช่น no_echo สูง)
  **ข้อแนะนำ** (3 ข้อสั้นๆ ทำได้ทันที)
- ถ้ามี danger/flipped/crash ให้ขึ้นต้นด้วย ⚠️"""


def discover_models(client):
    """text flash model ที่ key นี้ใช้ได้: flash เรียงจากใหม่สุด แล้วตามด้วย flash-lite (สำรอง เร็ว คนใช้น้อย)"""
    import re
    found = []
    for m in client.models.list():
        name = m.name.removeprefix("models/")
        if "generateContent" not in (getattr(m, "supported_actions", None) or []):
            continue
        if not re.fullmatch(r"gemini-\d+(\.\d+)?-flash(-lite)?", name):
            continue
        found.append((not name.endswith("-lite"), tuple(int(x) for x in re.findall(r"\d+", name)), name))
    return [n for *_, n in sorted(found, reverse=True)]


RETRY_NEXT_MODEL = {404, 429, 500, 503, 504}   # ไม่มี model / โควตา / server ยุ่ง → ลอง model ถัดไป


def ask_gemini(stats):
    from google import genai
    from google.genai import errors, types

    # อ่าน GEMINI_API_KEY จาก environment; timeout 30 s ต่อ model ไม่ retry ซ้ำ (ไปลอง model ถัดไปแทน)
    client = genai.Client(http_options=types.HttpOptions(
        timeout=30_000, retry_options=types.HttpRetryOptions(attempts=1)))
    prompt = "สถิติรอบล่าสุด (JSON):\n" + json.dumps(stats, ensure_ascii=False, indent=1)
    # Gemini 3.x คิดก่อนตอบ และ token ที่ใช้คิดนับรวมใน max_output_tokens → ตั้ง thinking ต่ำ + เพดานสูงพอ
    config = types.GenerateContentConfig(
        system_instruction=SYSTEM, temperature=0.3, max_output_tokens=8192,
        thinking_config=types.ThinkingConfig(thinking_level=types.ThinkingLevel.LOW))
    last, tried, discovered = None, [], False
    models = list(GEMINI_MODELS)
    while True:
        if not models and not discovered:     # ชื่อที่ตั้งไว้ใช้ไม่ได้หมด → ถาม API ว่ามีอะไรบ้าง
            discovered = True
            try:
                models = [m for m in discover_models(client) if m not in tried][:6]
            except errors.APIError as e:
                last = e
        if not models:
            break
        model = models.pop(0)
        if model in tried:
            continue
        tried.append(model)
        try:
            resp = client.models.generate_content(model=model, contents=prompt, config=config)
            finish = resp.candidates[0].finish_reason if resp.candidates else None
            if resp.text and str(finish).endswith("MAX_TOKENS"):
                last = RuntimeError(f"{model}: cut off at max_output_tokens")
                continue
            if resp.text:
                return resp.text.strip(), model
            last = RuntimeError(f"{model}: empty response")
        except errors.APIError as e:
            last = e
            print(f"[report] {model}: {e.code} {e.status}", file=sys.stderr, flush=True)
            if e.code not in RETRY_NEXT_MODEL:
                break
    raise RuntimeError(f"Gemini failed after {tried}: {last}")


def fallback_text(stats):
    car, link = stats.get("car", {}), stats.get("link", {})
    return ("**สรุปรอบนี้** (ไม่มี AI — Gemini ใช้งานไม่ได้ แสดงตัวเลขดิบ)\n"
            f"- เคลื่อนที่ {car.get('moving_s', '-')} s, auto-brake {car.get('auto_brake_events', '-')} ครั้ง, "
            f"ใกล้สุด {car.get('closest_obstacle_cm', '-')} cm\n"
            f"- RTT {link.get('rtt_ms', '-')}, หลุด {link.get('disconnects', '-')} ครั้ง")


# ---------- output ----------
def lp_escape(s):
    return s.replace("\\", "\\\\").replace('"', '\\"')


def write_influx(text, model, ok, stats):
    car, link = stats.get("car", {}), stats.get("link", {})
    nums = {"window_min": stats["window_min"], "moving_s": car.get("moving_s"),
            "auto_brake_events": car.get("auto_brake_events"), "disconnects": link.get("disconnects"),
            "rtt_p50_ms": (link.get("rtt_ms") or {}).get("p50"), "rtt_p95_ms": (link.get("rtt_ms") or {}).get("p95")}
    num_fields = "".join(f",{k}={float(v)}" for k, v in nums.items() if isinstance(v, (int, float)))

    def post(body):
        req = urllib.request.Request(
            f"{INFLUX_URL}/api/v2/write?org={INFLUX_ORG}&bucket={INFLUX_BUCKET}&precision=s",
            data=body.encode(), method="POST",
            headers={"Authorization": f"Token {INFLUX_TOKEN}", "Content-Type": "text/plain; charset=utf-8"})
        urllib.request.urlopen(req, timeout=15).close()

    head = f'ai_report,source=gemini model="{lp_escape(model)}",ok={str(ok).lower()}{num_fields},text="'
    try:
        post(head + lp_escape(text) + f'" {int(time.time())}')
    except urllib.error.HTTPError:            # บางเวอร์ชันไม่รับขึ้นบรรทัดใหม่ใน string field
        post(head + lp_escape(text.replace("\n", "  ⏎ ")) + f'" {int(time.time())}')


def publish_mqtt(client, text, model, ok, stats):
    payload = {"ts": stats["generated_at"], "model": model, "ok": ok, "text": text, "stats": stats}
    client.publish("ai/report", json.dumps(payload, ensure_ascii=False), qos=1, retain=True)


def run_once(minutes, dry_run=False, mqtt_client=None):
    stats = collect(minutes)
    if dry_run:
        print(json.dumps(stats, ensure_ascii=False, indent=1))
        print("\n--- system prompt ---\n" + SYSTEM)
        return None
    try:
        text, model, ok = *ask_gemini(stats), True
    except Exception as e:                    # เดโม่ต้องไม่ล่ม: ไม่มีเน็ต/ไม่มี key ก็ยังได้รายงานตัวเลข
        print(f"[report] {e}", file=sys.stderr)
        text, model, ok = fallback_text(stats), "none", False

    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    path = REPORT_DIR / f"report_{datetime.now():%Y%m%d_%H%M%S}.md"
    path.write_text(f"# Gesture Car report {stats['generated_at']} ({minutes} min, {model})\n\n{text}\n\n"
                    f"```json\n{json.dumps(stats, ensure_ascii=False, indent=1)}\n```\n")
    try:
        write_influx(text, model, ok, stats)
    except Exception as e:
        print(f"[report] influx write failed: {e}", file=sys.stderr)
    if mqtt_client:
        publish_mqtt(mqtt_client, text, model, ok, stats)
    print(text)
    print(f"\n→ {path}")
    return text


def mqtt_connect():
    import paho.mqtt.client as mqtt
    c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="ai-report")
    c.connect(MQTT_HOST, 1883, 30)
    c.loop_start()
    return c


def serve(minutes, every):
    client = mqtt_connect()
    lock = threading.Lock()

    def job(m):
        with lock:
            try:
                run_once(m, mqtt_client=client)
            except Exception as e:
                print(f"[report] failed: {e}", file=sys.stderr)

    def on_message(_c, _u, msg):
        try:
            m = int(json.loads(msg.payload or b"{}").get("minutes", minutes))
        except (ValueError, AttributeError):
            m = minutes
        threading.Thread(target=job, args=(max(1, min(m, 180)),), daemon=True).start()

    client.on_message = on_message
    client.subscribe("ai/request", qos=1)
    print(f"[report] waiting on ai/request" + (f", auto every {every} min" if every else ""), flush=True)
    while True:
        if every:
            time.sleep(every * 60)
            job(minutes)
        else:
            time.sleep(3600)


def main():
    p = argparse.ArgumentParser(description="Gemini run report for the Gesture Car")
    p.add_argument("--minutes", type=int, default=10, help="ช่วงเวลาย้อนหลังที่สรุป")
    p.add_argument("--dry-run", action="store_true", help="ไม่เรียก Gemini แสดงสถิติ + prompt")
    p.add_argument("--serve", action="store_true", help="รอ MQTT ai/request แล้วทำรายงาน")
    p.add_argument("--every", type=float, default=0, help="กับ --serve: ทำรายงานเองทุก N นาที")
    a = p.parse_args()
    if a.serve:
        serve(a.minutes, a.every)
    else:
        client = None if a.dry_run else mqtt_connect()
        run_once(a.minutes, a.dry_run, client)
        if client:
            time.sleep(0.5)
            client.loop_stop()


if __name__ == "__main__":
    main()
