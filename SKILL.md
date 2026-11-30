---
name: gesture-vision-b
description: Build and debug "Part B" of the Gesture-Controlled IoT Car project: MediaPipe hand-gesture capture from the MacBook webcam (vision.py), the controller (debounce, dead zone, PIR gate, 15 Hz car/cmd), keyboard_drive.py test tool, and eval_gesture.py (confusion matrix, fps, latency). Use this skill whenever the user mentions the gesture car, vision.py, controller.py, keyboard_drive.py, eval_gesture.py, MediaPipe Gesture Recognizer, hand gestures to drive a car, the MQTT topics vision/gesture or car/cmd, or "ส่วน B" / "จับภาพมือ" — even if they only paste an error or ask a small question about one of these files. Read WIKI.md in the same folder for the full project context.
---

# Gesture Vision — Part B

Owner of this skill's scope: **person B** on a 3-person team. Demo is **Wed 2 Dec 2026**; the MVP deadline is **Tue 1 Dec 16:30**, feature freeze **Tue 1 Dec 20:00**. Time is very short — prefer the simplest thing that works, and ship small.

Teammates: **A** = car (ESP32 firmware), **C** = Raspberry Pi (Mosquitto, sensors, Grafana, Gemini, slides). Full context: `WIKI.md`.

## Your deliverables (repo folders `vision/`, `eval/`, plus the controller)

| File | What | Due |
|---|---|---|
| `keyboard_drive.py` | WASD → `car/cmd` at 15 Hz, so A can test the car before vision exists | Mon 30 Nov ~15:00 |
| `vision.py` | webcam → MediaPipe Gesture Recognizer → `vision/gesture` every frame | Mon 30 Nov ~18:00 |
| `controller.py` | `vision/gesture` → debounce → `car/cmd` @15 Hz, using a PIR/BH1750 stub first | Mon 30 Nov ~20:30 |
| Hand-driven test with A | tune dead zone + speed range | Mon 30 Nov 24:00 |
| `eval_gesture.py` + results | confusion matrix, fps, latency, failure clips | Tue 1 Dec 11:00–19:00 |

## The contract (do NOT change topic names or field names without telling A and C)

| Topic | From → To | Rate | QoS/retain | Payload example |
|---|---|---|---|---|
| `vision/gesture` | vision.py → controller.py | every frame | 0 | `{"seq":812,"t_cap":…,"g":"Open_Palm","roll":-18,"hy":0.42}` |
| `car/cmd` | controller.py → ESP32 | fixed 15 Hz (also the heartbeat) | 0 | `{"seq":812,"t_cap":…,"mode":"drive","v":0.6,"steer":-0.3}` |
| `car/ack` | ESP32 → controller.py | every cmd | 0 | `{"seq":812}` (used for RTT) |
| `station/env` | controller.py → Telegraf | 1 Hz | 0 | `{"lux":180,"pir":1,"armed":true,"low_light":false}` |

`car/sensors` and `car/status` belong to A's firmware; just don't break them. Valid `mode` values: `stop`, `drive`, `reverse`, `scan`.

## Gesture → mode mapping (5 classes)

| Class | MediaPipe label | Meaning |
|---|---|---|
| Open palm | `Open_Palm` | `drive`: `v` from hand height, `steer` from hand roll |
| Fist | `Closed_Fist` | `stop` immediately (no debounce) |
| Two fingers | `Victory` | `scan`: car stops, servo sweeps (Should-have) |
| Thumb down | `Thumb_Down` | `reverse` at fixed low speed (Should-have) |
| No hand | `None` / no detection | `stop` immediately (no debounce) |

Other MediaPipe labels (`Thumb_Up`, `Pointing_Up`, `ILoveYou`) are not in the plan. **Assumption (confirm with team): treat them as `stop`** — the safe default.

## vision.py spec

- Webcam only (the Pi Camera is a last-priority extra; vision stays on the MacBook).
- MediaPipe **Gesture Recognizer** (Tasks API), `RunningMode.VIDEO`, `num_hands=1` (a second hand in frame must not steal tracking — this is a listed failure case).
- Model file `gesture_recognizer.task` (download from MediaPipe's official model page; keep it in `vision/`).
- Flip the frame horizontally (`cv2.flip(frame, 1)`) so the image is a mirror: user's left = image left.
- Publish **every frame**, even when no hand: `g:"None"`, `roll:0`, `hy:0`.
- `roll` (degrees): angle of the vector wrist (landmark 0) → middle-finger MCP (landmark 9). Upright hand = 0. Tilt left = negative, tilt right = positive (matches `steer` sign: negative steer = turn left, because left wheel = v + steer and right wheel = v − steer).
  `roll = degrees(atan2(x9 - x0, -(y9 - y0)))` using normalized image coords (y grows downward).
- `hy` (0–1): hand height, `1 - y9` (higher hand = larger). Direct mapping to speed, no accumulation.
- `seq`: increments by 1 per frame. `t_cap`: capture timestamp taken right after `cap.read()`; use one consistent unit (suggest epoch milliseconds, `int(time.time()*1000)`) and tell the team which.
- Show an on-screen overlay (gesture, roll, hy, fps) in a debug window; it helps tuning and the demo.
- Target: **≥ 15 fps average** on the MacBook. If slower: lower capture to 640×480, avoid drawing every landmark, don't block the loop on MQTT.

### Reference skeleton (untested — verify on the machine; API names may differ by mediapipe version)

```python
import os, time, json, math
import cv2
import mediapipe as mp
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision
import paho.mqtt.client as mqtt

BROKER = os.environ.get("MQTT_HOST", "localhost")  # raspberrypi.local once the Pi broker is up

client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)  # paho-mqtt 2.x needs this; 1.x does not
client.connect(BROKER, 1883, 60)
client.loop_start()

opts = vision.GestureRecognizerOptions(
    base_options=mp_python.BaseOptions(model_asset_path="gesture_recognizer.task"),
    running_mode=vision.RunningMode.VIDEO,
    num_hands=1,
)
rec = vision.GestureRecognizer.create_from_options(opts)

cap = cv2.VideoCapture(0)
cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
seq, t0 = 0, time.time()

while True:
    ok, frame = cap.read()
    if not ok:
        continue
    t_cap = int(time.time() * 1000)
    frame = cv2.flip(frame, 1)
    rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
    res = rec.recognize_for_video(
        mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb), t_cap)  # timestamp must increase

    g, roll, hy = "None", 0.0, 0.0
    if res.gestures and res.hand_landmarks:
        g = res.gestures[0][0].category_name
        lm = res.hand_landmarks[0]
        roll = math.degrees(math.atan2(lm[9].x - lm[0].x, -(lm[9].y - lm[0].y)))
        hy = 1.0 - lm[9].y

    seq += 1
    client.publish("vision/gesture", json.dumps(
        {"seq": seq, "t_cap": t_cap, "g": g, "roll": round(roll, 1), "hy": round(hy, 3)}), qos=0)

    fps = seq / (time.time() - t0)
    cv2.putText(frame, f"{g} roll={roll:.0f} hy={hy:.2f} fps={fps:.1f}", (10, 30),
                cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 255, 0), 2)
    cv2.imshow("vision", frame)
    if cv2.waitKey(1) & 0xFF == ord("q"):
        break
```

## controller.py spec

1. `armed` = PIR saw motion within the last 20 s. Not armed → send `mode:"stop"`. (Use a stub returning `armed=True` until C's `station_sensors.py` exists.)
2. No hand or fist → `stop` **immediately**, in that very frame.
3. Any other gesture must be the same for **3 consecutive frames** before the mode changes (debounce).
4. `Open_Palm` → `drive`: `v` mapped directly from `hy`; `steer` from `roll` with **dead zone ±10°**. Starting values (tune, they are not fixed): `hy` 0.15→0.85 maps to `v` 0.25→1.0; `|roll|` 10°→45° maps to `|steer|` 0→1; clamp both.
5. `Thumb_Down` → `reverse` at a fixed low speed.
6. `Victory` → `scan` (car stops, servo sweeps).
7. Low lux (BH1750) → set `low_light:true` in `station/env`; the car can still drive.
8. Publish `car/cmd` **every 1/15 s no matter what**, even if nothing changed (it is the ESP32's heartbeat; the ESP32 stops the motors if it hears nothing for 300 ms).
9. Safety suggestion (not in the plan, tell the team): if no `vision/gesture` message arrives for ~200 ms (vision crashed, Wi-Fi hiccup), send `stop`.
10. Echo `seq` and `t_cap` from the gesture message into `car/cmd`; compute RTT from `car/ack`.
11. Move this file to the Pi on Tue 09:00–11:00 together with C (replacing the stub with real PIR/BH1750 reads). Keep config (broker host) in env vars so the move is painless. Mosquitto's hostname is `raspberrypi.local`.

Emergency stopping (watchdog 300 ms, auto-brake < 20 cm) lives on the ESP32, not here. The controller is the translator, not the safety net.

## keyboard_drive.py spec

WASD → `car/cmd` at 15 Hz (heartbeat continues even with no key pressed; no key = `stop`). Give it to A first. While the Pi broker is not ready, `brew install mosquitto` on the MacBook and use `localhost`. It doubles as the **demo fallback** if gestures misbehave on stage.

## eval_gesture.py + evaluation (Tue 1 Dec)

- Randomly show a gesture name on screen; the tester holds it 3 s; keep results from the **last 2 s** only.
- The answer for each trial is the **post-debounce** result (what the car actually does). Note: `controller` outputs `stop` for both fist and no-hand, so the 5-class confusion matrix needs the debounced **gesture label**, not just `mode`. Easiest: have `eval_gesture.py` import the controller's debounce function/class and run it on the live `vision/gesture` stream, so `car/cmd` format stays unchanged.
- 5 classes (open palm, fist, two fingers, thumb down, no hand) × 10 trials × 2 light levels (dim < 50 lux, normal > 300 lux, measured with BH1750) = 100 trials. Plot with sklearn, one matrix per light level.

| Metric | How | Target (starting values; the course may override) |
|---|---|---|
| fps | mean over 60 s on the MacBook | ≥ 15 |
| Per-gesture accuracy | confusion matrix | ≥ 90 % at normal light |
| Steering direction | left/centre/right × 20 vs the steer sign | ≥ 90 % |
| Stop latency | 240 fps slow-mo video, count frames from hand closing to wheels stopping (1 frame ≈ 4.2 ms) | < 300 ms |
| Start latency | same, open palm → wheels turning (includes debounce) | < 500 ms |
| Per-stage latency | timestamps: capture → inference → publish → ESP32 (RTT/2 from `car/ack`) | table |

Failure cases to record on video: dim light; fast hand swipe; hand at frame edge; a second hand behind. Note what the system did and whether the car still stopped.

## Pitfalls worth checking first

- **Clock skew:** vision runs on the MacBook, the controller later runs on the Pi. `t_cap` from one machine and `time.time()` on the other are not comparable unless clocks are synced. Compute durations on one host only, or use RTT/2 from `car/ack`.
- macOS needs camera permission for the terminal/IDE that runs Python; a black frame or `ok=False` is usually this.
- `recognize_for_video` requires strictly increasing timestamps.
- paho-mqtt 2.x changed the `Client()` constructor (callback API version argument). Match the installed version.
- Mosquitto 2.x only listens on localhost by default; the Pi needs `listener 1883` + `allow_anonymous true` in `/etc/mosquitto/conf.d/lan.conf`. If the MacBook can't connect, ask C.
- Wi-Fi: the Pi's IP changes with each hotspot; use `raspberrypi.local` (mDNS). Everyone uses the same hotspot SSID/password, plus a backup phone with identical credentials.
- Don't use all fingers' landmarks for logic; `roll` and `hy` from two landmarks are enough and stable.

## How to work with the user

- They are short on time. Give working code first, explanation second; one change at a time.
- Anything that changes a topic, field name, unit, or sign convention must be flagged as "tell A and C".
- If behind schedule, the **cut order** is: KY-001 → servo scan (servo fixed forward) → Gemini coach report → MPU6050. **Never cut:** watchdog, auto-brake, dashboard.
- Reply in the user's language (Thai by default, with English technical terms).
