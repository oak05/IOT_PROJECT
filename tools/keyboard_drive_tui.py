#!/usr/bin/env python3
"""keyboard_drive_tui.py — ขับ Gesture Car ด้วยคีย์บอร์ดผ่าน MQTT (ใช้ทดสอบ และเป็นทางสำรองวันเดโม่)

ติดตั้ง:  pip install paho-mqtt
รัน:      python3 tools/keyboard_drive_tui.py            (broker = pi.local ใช้ได้ทุก hotspot)
          python3 tools/keyboard_drive_tui.py pi.local

ปุ่ม:  W/S = v +/- 0.1     A/D = steer -/+ 0.1     X = ล้อตรง
       Space = หยุด (+ ยกเลิก calibrate)        C = scan
       H = แตร             K = calibrate เต็ม (หันหน้าเข้าผนัง 60-190 cm)
       G = calibrate gyro อย่างเดียว (รถต้องนิ่ง)   Q = ออก (ส่ง stop ก่อนออก)
       R = ขอรายงาน Gemini 10 นาทีล่าสุด (ต้องรัน report.py --serve บน Pi)
"""
import curses
import json
import sys
import time

import paho.mqtt.client as mqtt

HOST = sys.argv[1] if len(sys.argv) > 1 else "pi.local"
RATE_HZ = 15

state = {"v": 0.0, "steer": 0.0, "seq": 0, "dist": None, "brake": 0, "status": "?",
         "yaw": None, "spd": None, "corr": None, "cal": None, "calib": "-",
         "tilt": None, "pitch": None, "roll": None, "orient": "-", "limit": None, "alert": "-",
         "ai": "-", "ai_text": ""}


def on_message(client, userdata, msg):
    try:
        data = json.loads(msg.payload)
    except ValueError:
        return
    if msg.topic == "car/sensors" and "scan_angle" not in data:
        state["dist"] = data.get("dist_cm")
        state["brake"] = data.get("brake", 0)
        state["yaw"] = data.get("yaw_dps")
        state["spd"] = data.get("spd_cms")
        state["corr"] = data.get("corr")
        for k in ("tilt", "pitch", "roll", "orient", "limit"):
            state[k] = data.get(k, state[k])
    elif msg.topic == "car/alert":
        level = data.get("level", 0)
        state["alert"] = ["ok", "WARN", "DANGER (มอเตอร์ล็อก)"][min(level, 2)] + f"  {data.get('type', '')}"
    elif msg.topic == "car/status":
        state["status"] = data.get("state", "?")
        state["cal"] = data.get("cal")
    elif msg.topic == "ai/report":
        state["ai"] = f"{data.get('ts', '?')}  model={data.get('model', '?')}" + ("" if data.get("ok") else "  (no AI)")
        state["ai_text"] = data.get("text", "")
    elif msg.topic == "car/calib_result":
        if data.get("ok"):
            state["calib"] = (f"OK  offset={data.get('steer_offset')}  drift={data.get('drift_dps')} dps  "
                              f"spd={data.get('spd_v04')}/{data.get('spd_v07')}/{data.get('spd_v10')} cm/s  "
                              f"{data.get('err', '')}")
        else:
            state["calib"] = f"FAILED: {data.get('err')}"


def clamp(x, lo, hi):
    return max(lo, min(hi, x))


def send(client, mode, v, steer):
    state["seq"] += 1
    payload = {"seq": state["seq"], "t_cap": int(time.time() * 1000), "mode": mode,
               "v": round(v, 2), "steer": round(steer, 2)}
    client.publish("car/cmd", json.dumps(payload))


def fmt(x, unit=""):
    return "-" if x is None else f"{x}{unit}"


def main(scr):
    curses.curs_set(0)
    scr.nodelay(True)

    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="keyboard-drive")
    client.on_message = on_message
    client.connect(HOST, 1883, keepalive=10)
    client.subscribe([("car/sensors", 0), ("car/status", 0), ("car/calib_result", 0), ("car/alert", 0), ("ai/report", 0)])
    client.loop_start()

    period = 1.0 / RATE_HZ
    try:
        while True:
            scan_now = False
            key = scr.getch()
            while key != -1:                      # อ่านทุกปุ่มที่ค้างอยู่ในรอบนี้
                ch = chr(key).lower() if 0 <= key < 256 else ""
                if ch == "w":
                    state["v"] = clamp(state["v"] + 0.1, -1.0, 1.0)
                elif ch == "s":
                    state["v"] = clamp(state["v"] - 0.1, -1.0, 1.0)
                elif ch == "a":
                    state["steer"] = clamp(state["steer"] - 0.1, -0.6, 0.6)
                elif ch == "d":
                    state["steer"] = clamp(state["steer"] + 0.1, -0.6, 0.6)
                elif ch == "x":
                    state["steer"] = 0.0
                elif ch == " ":
                    state["v"], state["steer"] = 0.0, 0.0
                    client.publish("car/calib", json.dumps({"run": "abort"}))
                elif ch == "c":
                    state["v"], state["steer"] = 0.0, 0.0
                    scan_now = True
                elif ch == "h":
                    client.publish("car/horn", json.dumps({"ms": 300}))
                elif ch == "k":
                    state["v"], state["steer"] = 0.0, 0.0
                    state["calib"] = "running... (Space = ยกเลิก)"
                    client.publish("car/calib", json.dumps({"run": "full"}))
                elif ch == "g":
                    state["v"], state["steer"] = 0.0, 0.0
                    client.publish("car/calib", json.dumps({"run": "gyro"}))
                elif ch == "r":
                    state["ai"] = "requesting... (Gemini ใช้เวลาไม่กี่วินาที)"
                    client.publish("ai/request", json.dumps({"minutes": 10}), qos=1)
                elif ch == "q":
                    raise KeyboardInterrupt
                key = scr.getch()

            if scan_now:
                send(client, "scan", 0, 0)
            elif state["v"] == 0 and state["steer"] == 0:
                send(client, "stop", 0, 0)
            else:
                send(client, "drive", state["v"], state["steer"])

            scr.erase()
            scr.addstr(0, 0, f"broker {HOST}   car: {state['status']}   calibrated: {fmt(state['cal'])}")
            scr.addstr(2, 0, f"v     = {state['v']:+.1f}   (W/S)      speed ~ {fmt(state['spd'], ' cm/s')}")
            scr.addstr(3, 0, f"steer = {state['steer']:+.1f}   (A/D, X = ตรง)   yaw = {fmt(state['yaw'], ' deg/s')}"
                             f"   gyro corr = {fmt(state['corr'])}")
            scr.addstr(5, 0, f"dist  = {fmt(state['dist'], ' cm')}   {'BRAKE!' if state['brake'] else ''}")
            lim = state["limit"]
            scr.addstr(6, 0, f"tilt  = {fmt(state['tilt'], '°')}  pitch {fmt(state['pitch'], '°')}  roll {fmt(state['roll'], '°')}"
                             f"  [{state['orient']}]   alert: {state['alert']}"
                             f"   limit {'-' if lim is None else f'{lim:.0%}'}"[:curses.COLS - 1])
            scr.addstr(7, 0, f"calib: {state['calib']}"[:curses.COLS - 1])
            scr.addstr(9, 0, "Space = หยุด   C = scan   H = แตร   K = calibrate   G = gyro   R = AI report   Q = ออก"
                       [:curses.COLS - 1])
            scr.addstr(11, 0, f"AI report: {state['ai']}"[:curses.COLS - 1])
            lines = [ln for ln in state["ai_text"].splitlines() if ln.strip()]
            for i, ln in enumerate(lines[:max(0, curses.LINES - 13)]):
                scr.addstr(12 + i, 2, ln[:curses.COLS - 3])
            scr.refresh()
            time.sleep(period)
    except KeyboardInterrupt:
        pass
    finally:
        for _ in range(3):
            send(client, "stop", 0, 0)
            time.sleep(0.05)
        client.loop_stop()
        client.disconnect()


if __name__ == "__main__":
    curses.wrapper(main)
