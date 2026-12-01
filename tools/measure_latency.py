#!/usr/bin/env python3
"""วัด round-trip latency Mac -> broker (Pi) -> ESP32 -> broker -> Mac

ส่ง car/cmd {"mode":"stop","v":0} พร้อม seq แล้วจับเวลาจนได้ car/ack ที่ seq ตรงกัน
รถไม่ขยับ (mode stop) จึงรันได้แม้แบตหมด  ห้ามรันพร้อม keyboard_drive / iotcar-controller

ใช้:  python3 tools/measure_latency.py [--n 300] [--hz 15]
"""
import argparse
import json
import statistics
import threading
import time

import paho.mqtt.client as mqtt

ap = argparse.ArgumentParser()
ap.add_argument("--host", default="pi.local")
ap.add_argument("--user", default="admin")
ap.add_argument("--password", default="admin")
ap.add_argument("--n", type=int, default=300, help="จำนวนข้อความ")
ap.add_argument("--hz", type=float, default=15.0, help="อัตราส่ง (เท่ากับ heartbeat จริง)")
ap.add_argument("--csv", default="", help="บันทึก RTT รายข้อความลงไฟล์ CSV")
args = ap.parse_args()

sent = {}
rtt = {}
echo = {}          # Mac -> broker -> Mac (ข้อความ car/cmd ของเราเองที่ broker ส่งกลับ)
sens_t = []        # เวลาที่ได้ car/sensors (ESP32 -> broker -> Mac)
lock = threading.Lock()


def on_message(c, u, msg):
    t = time.perf_counter()
    if msg.topic == "car/sensors":
        sens_t.append(t)
        return
    try:
        seq = int(json.loads(msg.payload)["seq"])
    except Exception:
        return
    with lock:
        if seq not in sent:
            return
        if msg.topic == "car/cmd":
            echo.setdefault(seq, (t - sent[seq]) * 1000.0)
        elif seq not in rtt:
            rtt[seq] = (t - sent[seq]) * 1000.0


c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"latency-{int(time.time())}")
c.username_pw_set(args.user, args.password)
c.on_message = on_message
c.connect(args.host, 1883, 15)
c.subscribe([("car/ack", 0), ("car/cmd", 0), ("car/sensors", 0)])
c.loop_start()
time.sleep(0.5)

base = int(time.time()) % 100000 * 1000
period = 1.0 / args.hz
print(f"sending {args.n} msgs at {args.hz} Hz to {args.host} ...")
next_t = time.perf_counter()
for i in range(args.n):
    seq = base + i
    with lock:
        sent[seq] = time.perf_counter()
    c.publish("car/cmd", json.dumps({"seq": seq, "mode": "stop", "v": 0, "steer": 0}))
    next_t += period
    time.sleep(max(0.0, next_t - time.perf_counter()))
time.sleep(1.0)
c.loop_stop()
c.disconnect()

vals = sorted(rtt.values())
lost = args.n - len(vals)
if not vals:
    print("no car/ack received — รถ online ไหม?")
    raise SystemExit(1)


def pct(p):
    return vals[min(len(vals) - 1, int(round(p / 100 * (len(vals) - 1))))]


print(f"received  {len(vals)}/{args.n}  (loss {lost / args.n * 100:.1f}%)")
print(f"RTT ms    mean {statistics.mean(vals):.1f}  median {pct(50):.1f}  "
      f"p95 {pct(95):.1f}  p99 {pct(99):.1f}  min {vals[0]:.1f}  max {vals[-1]:.1f}")
print(f"one-way ≈ {pct(50) / 2:.1f} ms (median/2)")
if echo:
    ev = sorted(echo.values())
    print(f"Mac<->broker only: median {ev[len(ev)//2]:.1f}  p95 {ev[int(0.95*(len(ev)-1))]:.1f}  max {ev[-1]:.1f} ms")
if len(sens_t) > 1:
    gaps = [(b - a) * 1000 for a, b in zip(sens_t, sens_t[1:])]
    print(f"car/sensors gaps: n={len(sens_t)}  max gap {max(gaps):.0f} ms  (>500ms: {sum(g > 500 for g in gaps)})")
if args.csv:
    with open(args.csv, "w") as f:
        f.write("seq,rtt_ms,echo_ms\n")
        for s in sorted(sent):
            f.write(f"{s},{rtt.get(s, -1):.2f},{echo.get(s, -1):.2f}\n")
    print("saved", args.csv)
