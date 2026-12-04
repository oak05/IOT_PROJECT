#!/bin/zsh
# ขับรถจริงด้วยท่ามือ: เปิด controller (Mac) + หน้าเว็บกล้อง (โหมดรถจริง) ในคำสั่งเดียว
#
#   ./tools/run_real_car_demo.command              # broker = pi.local
#   ./tools/run_real_car_demo.command 172.20.10.3  # ระบุ IP ของ Pi เอง
#   ดับเบิลคลิกใน Finder ก็ได้
#
# ปิด: Ctrl+C ในหน้าต่างนี้ (controller ส่ง STOP ให้รถก่อนออก)
# ท่า: ชูสองนิ้ว+เอียงมือ = ขับ/เลี้ยว · หลังมือ = ถอย · กำมือ/แบมือ = หยุด
#      คว่ำโป้ง = กลับรถ 180° · ชูนิ้วชี้ = สี่เหลี่ยม · 🤟 = เลข 8 (ค้าง ~0.4 s)
#      เอามือชิดกัน ค้าง 1 s = เดินหน้าอัตโนมัติ (ทำซ้ำ = เลิก) · ชูสองนิ้วเอียง = กลับมาขับเอง
set -e

repo="${0:A:h:h}"
host="${1:-${MQTT_HOST:-pi.local}}"
py="$repo/.venv/bin/python"
log_dir="${TMPDIR:-/tmp}/iotcar-demo"
mkdir -p "$log_dir"
cd "$repo"

# ---- 1. Python env + โมเดล ------------------------------------------------------------
if [[ ! -x "$py" ]]; then
  echo "สร้าง .venv ..."
  python3 -m venv "$repo/.venv"
fi
if ! "$py" -c 'import aiohttp, cv2, mediapipe, paho.mqtt' >/dev/null 2>&1; then
  echo "ติดตั้ง dependencies (ครั้งแรกใช้เวลาสักพัก) ..."
  "$py" -m pip install -q -r vision/requirements-mqtt.txt
fi
if [[ ! -f vision/gesture_recognizer.task ]]; then
  echo "ดาวน์โหลดโมเดล MediaPipe ..."
  curl -fL --retry 2 --max-time 60 -o vision/gesture_recognizer.task.download \
    https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task
  mv vision/gesture_recognizer.task.download vision/gesture_recognizer.task
fi

# ---- 2. ตรวจก่อนเริ่ม: broker, รถ online, ไม่มีใครส่ง car/cmd อยู่ -------------------------
if curl --silent --fail --max-time 1 -o /dev/null http://127.0.0.1:8765/; then
  echo "หน้าเว็บเปิดอยู่แล้วที่ http://127.0.0.1:8765 — ปิดตัวเดิมก่อน (Ctrl+C ในหน้าต่างนั้น)"
  exit 1
fi
"$py" - "$host" <<'EOF' || exit 1
import json, sys, time
import paho.mqtt.client as mqtt
host = sys.argv[1]
seen = {"status": None, "cmd": 0}
def on_message(client, userdata, msg):
    if msg.topic == "car/status":
        try: seen["status"] = json.loads(msg.payload)
        except ValueError: pass
    elif msg.topic == "car/cmd" and not msg.retain:
        seen["cmd"] += 1
c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
c.on_message = on_message
try:
    c.connect(host, 1883, 10)
except OSError as e:
    sys.exit(f"✗ ต่อ broker ที่ {host}:1883 ไม่ได้ ({e}) — Pi เปิดอยู่และอยู่ hotspot เดียวกันไหม")
c.subscribe([("car/status", 0), ("car/cmd", 0)])
c.loop_start(); time.sleep(2.0); c.loop_stop(); c.disconnect()
st = seen["status"] or {}
if st.get("state") != "online":
    sys.exit(f"✗ รถไม่ online (car/status = {st or 'ไม่มี'}) — เปิดรถแล้วรอเสียงปี๊บ")
if seen["cmd"]:
    sys.exit("✗ มีโปรแกรมอื่นส่ง car/cmd อยู่ (keyboard_drive_tui / iotcar-controller บน Pi / controller ตัวเก่า)\n"
             "  ปิดตัวนั้นก่อน: Q ใน keyboard_drive_tui หรือ  ssh admin@pi.local 'sudo systemctl stop iotcar-controller'")
print(f"✓ broker {host} · รถ online · calibrated={bool(st.get('cal'))} · ไม่มีใครส่ง car/cmd")
EOF

# ---- 3. เปิด controller (พื้นหลัง) + หน้าเว็บ ---------------------------------------------
controller_pid=""
web_pid=""
tail_pid=""
cleanup() {
  trap - INT TERM
  [[ -n "$tail_pid" ]] && { pkill -f "tail -n 0 -f $log_dir/controller.log"; kill "$tail_pid"; } 2>/dev/null
  [[ -n "$web_pid" ]] && kill -TERM "$web_pid" 2>/dev/null
  [[ -n "$controller_pid" ]] && kill -TERM "$controller_pid" 2>/dev/null  # controller ส่ง STOP ให้รถก่อนออก
  wait 2>/dev/null
  echo "\nปิดแล้ว (controller ส่ง STOP ให้รถแล้ว)"
}
# ไม่พึ่ง trap EXIT (zsh + set -e ข้ามไปได้ → controller ค้างส่ง car/cmd ต่อ) : เรียก cleanup เองทุกทาง
trap 'cleanup; exit 130' INT TERM

# zsh ที่ไม่ใช่ interactive ตั้งให้ process พื้นหลังไม่สน SIGINT → ให้ Python แปลง INT/TERM เป็น
# KeyboardInterrupt เอง controller จะได้ส่ง STOP ให้รถก่อนออกทุกครั้ง
"$py" -u -c 'import runpy, signal, sys
signal.signal(signal.SIGINT, signal.default_int_handler)
signal.signal(signal.SIGTERM, signal.default_int_handler)
sys.argv = ["controller"] + sys.argv[1:]
runpy.run_module("vision.controller", run_name="__main__")' \
  --host "$host" --sensor-module station.station_sensors \
  --log-rtt --vision-timeout-ms 350 --hold-ms 120 --auto-forward ${=CONTROLLER_ARGS} > "$log_dir/controller.log" 2>&1 &
controller_pid=$!
sleep 1.5
if ! kill -0 "$controller_pid" 2>/dev/null; then
  echo "✗ controller เปิดไม่ขึ้น:"; tail -20 "$log_dir/controller.log"; exit 1
fi
echo "✓ controller ทำงาน (log: $log_dir/controller.log)"

"$py" -u vision/gesture_web.py --real-car --mqtt-host "$host" --open > "$log_dir/web.log" 2>&1 &
web_pid=$!
for _ in {1..40}; do
  curl --silent --fail --max-time 1 -o /dev/null http://127.0.0.1:8765/ && break
  kill -0 "$web_pid" 2>/dev/null || { echo "✗ หน้าเว็บเปิดไม่ขึ้น:"; tail -20 "$log_dir/web.log"; exit 1; }
  sleep 0.5
done
echo "✓ หน้าเว็บ http://127.0.0.1:8765 (log: $log_dir/web.log)"
echo
echo "⚠️  รถจริงจะวิ่งตามท่ามือ — วางรถในที่โล่ง"
echo "   ชูสองนิ้ว+เอียง = ขับ/เลี้ยว · หลังมือ = ถอย · กำมือ/แบมือ = หยุด"
echo "   คว่ำโป้ง = กลับรถ 180° · ชูนิ้วชี้ = สี่เหลี่ยม · 🤟 = เลข 8"
echo "   เอามือชิดกัน ค้าง 1 วิ = เดินหน้าอัตโนมัติ (ทำซ้ำ = เลิก)"
echo "   Ctrl+C = ปิดทั้งหมด"
echo
# แสดงเหตุการณ์จาก controller (ท่าอัตโนมัติจบ/ยกเลิก) ระหว่างรอ
tail -n 0 -f "$log_dir/controller.log" | grep --line-buffered -v "^ACK " &
tail_pid=$!
set +e
wait "$web_pid"   # ปิดแท็บ/หน้าเว็บตาย หรือกด Ctrl+C
cleanup
