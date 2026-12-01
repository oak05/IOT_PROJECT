import argparse, json, math, random, time
import paho.mqtt.client as mqtt

ap = argparse.ArgumentParser(description="ส่งข้อมูลปลอมตามสัญญา MQTT ของทีม")
ap.add_argument("--broker", default="localhost")
ap.add_argument("--no-vision", action="store_true",
                help="ไม่ส่ง vision/gesture และ car/cmd (ใช้ตอน B รัน vision/controller จริง)")
ap.add_argument("--no-station", action="store_true",
                help="ไม่ส่ง station/env (ใช้ตอน station_sensors.py หรือ B --test-armed กำลังส่งอยู่)")
args = ap.parse_args()

BROKER = args.broker
try:
    c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
except AttributeError:
    c = mqtt.Client()
# Last Will ตามสัญญา: ถ้าหลุด broker จะประกาศ offline ให้เอง
c.will_set("car/status", json.dumps({"state": "offline", "brake": False}), qos=1, retain=True)
c.connect(BROKER, 1883)
c.loop_start()

def pub(topic, data, qos=0, retain=False):
    c.publish(topic, json.dumps(data), qos=qos, retain=retain)

GESTURES = ["Open_Palm"] * 6 + ["Closed_Fist", "Victory", "Thumb_Down", "None"]
# ตรงกับ controller ของ B ตอนนี้: stop / drive / reverse (scan ยังไม่ใช้)
MODES = {"Open_Palm": "drive", "Thumb_Down": "reverse"}

seq, t0 = 0, time.time()
gesture, brake = "Open_Palm", False
pub("car/status", {"state": "online", "brake": False}, qos=1, retain=True)
print("ส่งข้อมูลปลอมอยู่ กด Ctrl+C เพื่อหยุด")

try:
    while True:
        t = time.time() - t0
        seq += 1
        now = int(time.time() * 1000)  # t_cap = Unix epoch มิลลิวินาที ตามสัญญา

        # ท่ามือ เปลี่ยนทุก ~3 วินาที
        if seq % 45 == 0:
            gesture = random.choice(GESTURES)
        roll = 25 * math.sin(t / 2) if gesture == "Open_Palm" else 0
        hy = 0.5 + 0.3 * math.sin(t / 3)
        if not args.no_vision:
            pub("vision/gesture", {"seq": seq, "t_cap": now, "g": gesture,
                                   "roll": round(roll, 1), "hy": round(hy, 2)})

        # คำสั่งรถ 15 Hz
        mode = MODES.get(gesture, "stop")
        if mode == "drive":
            v = round(hy, 2)
            steer = round(max(-1, min(1, roll / 45)), 2)
        elif mode == "reverse":
            v, steer = -0.3, 0
        else:
            v, steer = 0, 0
        if not args.no_vision:
            pub("car/cmd", {"seq": seq, "t_cap": now, "mode": mode,
                            "v": v, "steer": steer})

        # เซนเซอร์รถ 5 Hz
        if seq % 3 == 0:
            dist = max(5, 60 + 50 * math.sin(t / 5) + random.uniform(-3, 3))
            pub("car/sensors", {"dist_cm": round(dist, 1),
                                "tilt": round(random.uniform(-4, 4), 1),
                                "crash": random.random() < 0.002,
                                "temp_c": round(38 + t % 60 / 10, 1)})
            new_brake = dist < 20 and v > 0
            if new_brake != brake:
                brake = new_brake
                pub("car/status", {"state": "online", "brake": brake},
                    qos=1, retain=True)

        # สถานี 1 Hz
        if seq % 15 == 0 and not args.no_station:
            lux = 30 if (t // 60) % 3 == 2 else random.uniform(250, 350)
            pub("station/env", {"lux": round(lux, 1), "pir": 1, "armed": True,
                                "low_light": lux < 50})

        time.sleep(1 / 15)
except KeyboardInterrupt:
    pub("car/status", {"state": "offline", "brake": False}, qos=1, retain=True)
    time.sleep(0.2)
