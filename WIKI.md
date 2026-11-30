# WIKI — Gesture-Controlled IoT Car (เดโม่ พุธ 2 ธ.ค. 2026)

> สรุปจากเอกสาร "แผนสร้าง Gesture-Controlled IoT Car" (ลงวันที่ 26 พ.ย. 2026, @ASW.ICE) ใช้เป็น context ให้ AI agent
> ตัวเลขทุกตัวเป็นค่าเริ่มต้นสำหรับจูน ไม่ใช่ค่าตายตัว

## 1. เป้าหมายและ scope

ขับรถ ESP32 ด้วยท่ามือผ่านกล้อง MacBook ผ่าน MQTT มี dashboard แสดงข้อมูลสด

- **ต้องได้ภายในคืนจันทร์ 30 พ.ย.:** ขับรถด้วยมือได้
- **MVP ครบภายใน อังคาร 1 ธ.ค. 16:30**
- เหลือเวลาประมาณ 1 วันครึ่งก่อนเดโม่ และรถยังไม่ได้ประกอบ จึงย้าย vision ไปรันบน **MacBook (webcam ในตัว)** และให้ Pi เป็น gateway (broker, controller, เซนเซอร์สถานี, dashboard)
- Pi Camera + ย้าย vision ขึ้น Pi + มือถือบนรถ = ทำเมื่อทุกอย่างเสร็จแล้วเท่านั้น

### ระดับงาน

| ระดับ | งาน | เสร็จภายใน |
|---|---|---|
| **MVP** (ขาดไม่ได้) | รถรับ `car/cmd` ผ่าน MQTT; vision บน MacBook; แบมือ = ขับ (เอียง = เลี้ยว, สูง–ต่ำ = ความเร็ว); กำมือ = หยุด; มือหาย = หยุด; watchdog; auto-brake ด้วย HC-SR04; PIR + BH1750 บน Pi; Grafana พื้นฐาน | อ 1 ธ.ค. 16:30 |
| **Should** | Servo scan (ชูสองนิ้ว), ถอยหลัง (คว่ำนิ้วโป้ง), MPU6050, KY-001, evaluation ฉบับย่อ, Gemini รายงานโค้ช | อ 1 ธ.ค. 20:00 |
| **ตัดออก** | Pi Camera + ย้าย vision ขึ้น Pi, มือถือบนรถ | — |

### ถ้าช้ากว่าแผน ตัดตามลำดับ

1. KY-001
2. Servo scan (ให้ servo ค้างไว้หน้าตรง)
3. Gemini รายงานโค้ช
4. MPU6050

ถ้าวิชาบังคับให้มี AI service บน cloud ให้เลื่อน Gemini ไปตัดท้ายสุด

**สามอย่างที่ห้ามตัดเด็ดขาด: watchdog, auto-brake, dashboard**

### อะไหล่ที่ไม่ใช้

- Arduino UNO + Sensor Shield V5 (UNO ไม่มี WiFi, shield ใส่กับ ESP32 ไม่ได้)
- Pi Camera: ถ้าจะใช้กับ Pi 5 ต้องใช้สาย 22-pin ของ Pi 5 และเขียนโค้ดด้วย Picamera2 — เก็บไว้ทำหลังสุด

## 2. ทีมและการแบ่งงาน

| คน | รับผิดชอบ | ส่งมอบ |
|---|---|---|
| **A · รถ** | ประกอบรถ, ต่อสาย, firmware ESP32 | รถที่รับ `car/cmd`, watchdog, auto-brake, servo scan, `car/sensors` |
| **B · Vision + control** | MediaPipe, controller, เครื่องมือทดสอบ, นำ evaluation | `keyboard_drive.py`, `vision.py`, `controller.py`, `eval_gesture.py`, ผล evaluation |
| **C · Pi + data + นำเสนอ** | Pi, Mosquitto, PIR + BH1750, InfluxDB/Telegraf/Grafana, Gemini, สไลด์ | Broker, `station_sensors.py`, dashboard, `report.py`, สไลด์ + วิดีโอ backup |

ทั้งสามคนคุยกันผ่านตาราง MQTT topics (หัวข้อ 4) ซึ่งเป็น **สัญญากลาง ห้ามเปลี่ยนชื่อ topic หรือ field โดยไม่บอกทีม**

Kickoff 15 นาที (จ 13:45–14:00): อ่านตาราง topic + logic ด้วยกัน, ตกลงชื่อและรหัส hotspot, สร้าง git repo โฟลเดอร์ `firmware/`, `vision/`, `station/`, `dashboard/`, `eval/`

## 3. Checkpoints ร่วม

| เวลา | ต้องทำงานได้ | ใคร |
|---|---|---|
| จ 30 พ.ย. 20:30 | ขับรถด้วย `keyboard_drive.py` ผ่าน broker บน Pi | A + B + C |
| จ 30 พ.ย. 24:00 | ขับรถอ้อมสิ่งกีดขวางด้วยมือได้อย่างเดียว | A + B |
| อ 1 ธ.ค. 13:00 | PIR gate + auto-brake ทำงาน และข้อมูลรถขึ้น Grafana | ทุกคน |
| อ 1 ธ.ค. 16:30 | MVP ครบ ขับเต็มรอบด้วยแบตเตอรี่ | ทุกคน |
| อ 1 ธ.ค. 20:00 | Feature freeze แล้วซ้อม 3 รอบ + อัดวิดีโอ backup | ทุกคน |

Checkpoint ไหนไม่ผ่าน ให้ทั้งทีมหยุดงานตัวเองมาช่วยแก้ก่อน แล้วตัด scope ตามลำดับข้างบน

## 4. สถาปัตยกรรมและ MQTT

```
vision.py (MacBook, MediaPipe + webcam)
   │ vision/gesture
   ▼
controller.py (debounce, dead zone, อ่าน PIR + BH1750)
   │ car/cmd 15 Hz                 │ station/env
   ▼                               ▼
ESP32 บนรถ ──car/sensors, car/status──► Telegraf ──► InfluxDB ──► Grafana
(watchdog 300 ms, auto-brake)                          ▲
                                           report.py ◄─► Gemini API
```

**หลักการ:** ทุกคำสั่งผ่าน MQTT แต่การหยุดฉุกเฉินตัดสินบน ESP32 เอง จึงยังหยุดรถได้แม้ Pi หรือ hotspot ล่ม Broker = Mosquitto บน Pi 5 (ระหว่างรอ ใช้ `brew install mosquitto` บน MacBook ไปก่อน)

| Topic | จาก → ถึง | ความถี่ | QoS / retain | Payload ตัวอย่าง |
|---|---|---|---|---|
| `vision/gesture` | vision.py → controller.py | ทุกเฟรม | 0 | `{"seq":812,"t_cap":…,"g":"Open_Palm","roll":-18,"hy":0.42}` |
| `car/cmd` | controller.py → ESP32 | 15 Hz คงที่ (เป็น heartbeat ด้วย) | 0 | `{"seq":812,"t_cap":…,"mode":"drive","v":0.6,"steer":-0.3}` |
| `car/ack` | ESP32 → controller.py | ทุก cmd | 0 | `{"seq":812}` ใช้คิด RTT |
| `car/sensors` | ESP32 → Telegraf | 5 Hz | 0 | `{"dist_cm":43,"tilt":3.1,"crash":false,"temp_c":41.5}` |
| `car/status` | ESP32 → ทุกตัว | เมื่อสถานะเปลี่ยน | 1, retain, Last Will = offline | `{"state":"online","brake":false}` |
| `station/env` | controller.py → Telegraf | 1 Hz | 0 | `{"lux":180,"pir":1,"armed":true,"low_light":false}` |

### Logic ของ controller.py

1. `armed` = PIR เห็นการเคลื่อนไหวภายใน 20 วินาทีล่าสุด ถ้าไม่ armed ให้ส่ง `mode: stop`
2. ไม่เจอมือ หรือเจอกำมือ → `stop` ทันทีในเฟรมนั้น
3. ท่าอื่นต้องเป็นท่าเดิม 3 เฟรมติดกันก่อนเปลี่ยนโหมด (debounce)
4. แบมือ → `drive`: `v` มาจากความสูงมือแบบ map ตรง (ไม่ใช่เร่งสะสม), `steer` มาจากมุมเอียง โดยมี dead zone ±10°
5. คว่ำนิ้วโป้ง → `reverse` ด้วยความเร็วต่ำคงที่
6. ชูสองนิ้ว → `scan`: รถหยุดแล้ว servo กวาด
7. lux ต่ำกว่าเกณฑ์ → ตั้ง `low_light: true` ใน `station/env` ให้ dashboard เตือน แต่ยังขับได้
8. ส่ง `car/cmd` ทุก 1/15 วินาทีเสมอ แม้คำสั่งไม่เปลี่ยน

### Logic บน ESP32

- ไม่ได้รับ `car/cmd` นานเกิน 300 ms → หยุดมอเตอร์ (watchdog)
- `dist_cm < 20` และ `v > 0` → ตัดความเร็วเดินหน้าเป็น 0 แต่ยังถอยและเลี้ยวได้ แล้วส่ง `car/status` ว่า `brake: true`
- ล้อซ้าย = `v + steer`, ล้อขวา = `v − steer` (จำกัด −1 ถึง 1) แล้วคูณค่า trim

## 5. Wiring & config (ฝั่งรถ — A เป็นเจ้าของ แต่ B ควรรู้)

| อุปกรณ์ | ขา GPIO |
|---|---|
| L298N ENA, IN1, IN2 | 25, 26, 27 |
| L298N IN3, IN4, ENB | 32, 33, 13 |
| HC-SR04 TRIG / ECHO (ผ่าน divider) | 18 / 34 |
| SG90 signal | 19 |
| MPU6050 SDA / SCL | 21 / 22 |
| KY-001 (DS18B20) data | 4 |

จุดที่พังบ่อย:

- Echo ของ HC-SR04 ออก 5V → ผ่าน 1 kΩ (จาก Echo) + 2 kΩ (ลง GND) ก่อนเข้า GPIO 34 หรือใช้ HC-SR04P
- GND ของ power bank (ESP32) ต้องต่อรวมกับ GND ของราง 18650 (L298N)
- ESP32 ใช้ไฟจาก power bank ทาง USB ห้ามต่อขา 5V ของ L298N เข้า ESP32
- SG90 ใช้ไฟ 5V จาก power bank (ไม่ใช่ขา 3.3V) + capacitor 470 µF คร่อม 5V–GND ใกล้ servo
- ห้ามใช้ GPIO 0, 2, 12, 15 (strapping pins) กับมอเตอร์; GPIO 34–39 เป็น input อย่างเดียว
- servo สั่น / มอเตอร์เพี้ยนหลังใส่ servo → เช็กว่า PWM servo (50 Hz) กับมอเตอร์ไม่ได้ใช้ LEDC timer ตัวเดียวกัน
- L298N กินแรงดัน ~2 V (ถ่าน 2 ก้อน ≈ 7.4 V เหลือถึงมอเตอร์ ~5–6 V) เป็นเรื่องปกติ

## 6. ฝั่งสถานี (Pi 5) และเครือข่าย

- เปิด I2C ด้วย `raspi-config` สำหรับ BH1750
- PIR (HC-SR501): jumper เป็น H (repeat trigger), หมุน hold time ให้ยาว; PIR ตรวจ "การเคลื่อนไหว" ไม่ใช่การมีคนยืนอยู่; warm-up 30–60 วินาทีหลังเปิดเครื่อง
- Mosquitto 2.x ฟังแค่ localhost โดยค่าเริ่มต้น ให้สร้าง `/etc/mosquitto/conf.d/lan.conf`:
  ```
  listener 1883
  allow_anonymous true
  ```
  แล้ว `sudo systemctl restart mosquitto`
- ESP32 หา broker ด้วย mDNS (`MDNS.queryHost("raspberrypi")`) เพราะ IP ของ Pi เปลี่ยนทุกครั้งที่ต่อ hotspot ถ้า mDNS ไม่ตอบ ให้ดู IP จากหน้า hotspot บนมือถือ
- เตรียม hotspot สำรองจากมือถือเครื่องที่สอง ตั้ง SSID และรหัสผ่านเหมือนกัน
- ข้อมูล: Telegraf `mqtt_consumer` (`data_format = "json"`, ใส่ `json_string_fields` ให้ field ข้อความ เช่น `g`, `mode`) → InfluxDB 2 → Grafana
- `report.py`: query สถิติรอบล่าสุด → Gemini → เขียนรายงานกลับเข้า InfluxDB → แสดงใน Grafana (ตัดได้)

## 7. ตารางเวลาส่วน B (Vision + control บน MacBook)

**จันทร์ 30 พ.ย.**

| เวลา | งาน |
|---|---|
| 14:00–15:00 | `keyboard_drive.py` (WASD → `car/cmd` 15 Hz) ส่งให้ A ทดสอบ ระหว่างรอ broker ให้ `brew install mosquitto` |
| 15:00–18:00 | venv + `pip install mediapipe opencv-python paho-mqtt`, ดาวน์โหลด `gesture_recognizer.task`, เขียน `vision.py`: webcam → Gesture Recognizer → มุมเอียง + ความสูงมือ → `vision/gesture` พร้อม `seq` และ `t_cap` |
| 18:00–20:30 | `controller.py` ตาม logic หัวข้อ 4 ใช้ stub แทน PIR/BH1750 (คืน `armed = true`) |
| 21:00–24:00 | ขับด้วยมือร่วมกับ A แล้วจูน dead zone และช่วงความเร็ว |

**อังคาร 1 ธ.ค.**

| เวลา | งาน |
|---|---|
| 09:00–11:00 | ย้าย `controller.py` ขึ้น Pi ร่วมกับ C แทน stub ด้วย `station_sensors.py` แล้ว publish `station/env` |
| 11:00–13:00 | `eval_gesture.py` (สุ่มท่า, เก็บผลหลัง debounce) + log latency จาก `car/ack` |
| 16:30–19:00 | นำ evaluation: confusion matrix 5 class × 10 ครั้ง × 2 ระดับแสง, fps, latency จากวิดีโอ slow-mo 5 ครั้ง, คลิป failure cases |
| 19:00–20:00 | ทำกราฟผล evaluation ใส่สไลด์ |
| 20:00 | Feature freeze → ซ้อม 3 รอบ + อัดวิดีโอ backup |

**พุธ 2 ธ.ค. (เดโม่):** B ทำท่ามือหน้ากล้อง, A ดูแลรถและแบตเตอรี่, C พูดนำและคุม dashboard

## 8. Evaluation

เก็บให้เสร็จในวันอังคาร ตั้งเป้าเป็นตัวเลขไว้ก่อนวัด เป้าด้านล่างเป็นค่าเริ่มต้น ปรับได้ตามเกณฑ์ของวิชา

| สิ่งที่วัด | วิธี | เป้า |
|---|---|---|
| fps | ค่าเฉลี่ย 60 วินาที บน MacBook | ≥ 15 fps |
| Accuracy รายท่า | Confusion matrix 5 class × 2 ระดับแสง | ≥ 90% ที่แสงปกติ |
| ทิศเลี้ยว | เอียงซ้าย / ตรง / ขวา ทิศละ 20 ครั้ง เทียบกับเครื่องหมายของ `steer` | ≥ 90% |
| Latency หยุด | วิดีโอ slow-mo 240 fps เห็นมือกับล้อในเฟรมเดียว นับเฟรมจากมือเริ่มกำจนล้อหยุด (1 เฟรม ≈ 4.2 ms) | < 300 ms |
| Latency ออกตัว | วิธีเดียวกัน นับจากแบมือจนล้อเริ่มหมุน (รวม debounce) | < 500 ms |
| Latency แยกช่วง | timestamp ใน payload: capture → inference → publish → ESP32 รับ (RTT/2 จาก `car/ack`) | ตารางรายช่วง |
| Auto-brake | วิ่งเข้ากำแพง 3 ระดับความเร็ว ระดับละ 5 ครั้ง วัดระยะที่หยุด | ไม่ชนเลยสักครั้ง |
| Watchdog | ปิด hotspot ระหว่างรถวิ่ง วัดเวลาจนล้อหยุดจากวิดีโอ | < 500 ms |

### Protocol ของ confusion matrix

1. `eval_gesture.py` สุ่มชื่อท่าขึ้นจอ ผู้ทดสอบทำท่าค้าง 3 วินาที แล้วเก็บผลจาก **2 วินาทีหลัง** (ตัดช่วงเปลี่ยนท่าทิ้ง)
2. ใช้ผลที่ออกจาก controller **หลัง debounce** เป็นคำตอบของแต่ละ trial เพราะนั่นคือสิ่งที่รถทำจริง
3. Class: แบมือ, กำมือ, ชูสองนิ้ว, คว่ำนิ้วโป้ง, ไม่มีมือ
4. แสง 2 ระดับ แบ่งด้วย BH1750: หรี่ไฟ (< 50 lux) และแสงปกติ (> 300 lux)
5. class ละ 10 ครั้งต่อระดับแสง รวม 100 trial ถ้ามีเวลาให้คนที่สองทำซ้ำด้วย
6. พล็อต confusion matrix แยกตามระดับแสง (sklearn) ใส่ในสไลด์

### Failure cases

| กรณี | วิธีทำซ้ำ | สิ่งที่ต้องบันทึก |
|---|---|---|
| แสงน้อย | หรี่ไฟจน BH1750 อ่านได้ < 50 lux | accuracy ที่ลดลง และรถยังหยุดอย่างปลอดภัยไหม |
| มือเร็วเกินไป | ปัดมือผ่านกล้องเร็ว ๆ | ท่าที่ถูกอ่านผิด และ debounce กันได้ไหม |
| มือหลุดขอบเฟรม | เลื่อนมือออกทีละนิด | เฟรมที่ landmark เริ่มเพี้ยน และรถหยุดทันไหม |
| มีมือที่สองในเฟรม | ให้คนอื่นยกมืออยู่ด้านหลัง | ระบบตามมือไหน (ตั้ง `num_hands=1`) |

## 9. ความเสี่ยงและแผนสำรอง

| ความเสี่ยง | รู้ตัวเมื่อ | แผนสำรอง |
|---|---|---|
| อะไหล่ไม่ครบ หรือมอเตอร์ยังไม่มีสาย | จ 30 พ.ย. 14:00 | ซื้อเย็นนี้ ยืมหัวแร้งจากห้องแล็บ หรือใช้ voltage divider แทน HC-SR04P |
| ESP32 reset ตอน servo หรือมอเตอร์ดึงกระแส | จ 30 – อ 1 ธ.ค. | Capacitor 470 µF + ไฟมอเตอร์แยกจากไฟ ESP32 |
| รถวิ่งเบี้ยวเพราะมอเตอร์ไม่เท่ากัน | จ 30 พ.ย. | ใส่ค่า trim คูณ PWM ข้างที่เร็วกว่าใน firmware |
| Hotspot หลุด หรือ IP เปลี่ยน | ทุกวัน | mDNS + hotspot สำรองที่ใช้ SSID และรหัสผ่านเดียวกัน |
| ติดตั้ง InfluxDB/Grafana บน Pi ไม่เสร็จ | จ 30 พ.ย. 20:30 | รัน stack บน MacBook แทน โดย broker ยังอยู่บน Pi |
| ห้องเดโมแสงน้อยหรือย้อนแสง | วันเดโม่ | พกโคมไฟ LED และใช้ BH1750 เช็กค่า lux ก่อนเริ่ม |
| อ่านท่ามือพลาดตอนเดโม่ | วันเดโม่ | สลับไปใช้ `keyboard_drive.py` เพื่อโชว์ฝั่ง IoT ต่อ แล้วเปิดวิดีโอ backup ประกอบ |
| Gemini API ล่มหรือติด quota | วันเดโม่ | เก็บรายงานจากรอบซ้อมไว้เป็นตัวอย่าง |

## 10. วันเดโม่

เตรียมก่อนเริ่มอย่างน้อย 30 นาที (เผื่อ PIR warm-up และต่อ hotspot)

**Checklist**

- ถ่าน 18650 ชาร์จเต็ม + ชุดสำรอง, power bank เต็ม
- Hotspot หลักและสำรองเปิดได้ (SSID/รหัสเดียวกัน)
- Pi บูตแล้ว service ขึ้นครบ (`systemctl status` ของ mosquitto, controller, telegraf)
- Grafana เปิดบนจอโปรเจกเตอร์ time range 15 นาทีล่าสุด auto-refresh 5 วินาที
- MacBook เปิด `vision.py` และ `keyboard_drive.py` รอไว้เป็นทางสำรอง
- วิดีโอ backup เปิดรอไว้ในแท็บ
- โคมไฟ LED, กล่องสำหรับโชว์ auto-brake, เทปติดพื้นกำหนดจุดยืนหน้ากล้อง

**ลำดับการเดโม่** (ให้ทุกเซนเซอร์และทุกท่าได้โชว์อย่างน้อยหนึ่งครั้ง)

1. ปัญหา: คนต้องเข้าพื้นที่อันตราย → รถสำรวจที่สั่งด้วยมือ, SDGs
2. สไลด์ architecture หนึ่งหน้า
3. เดินเข้าหน้ากล้อง → PIR อนุญาตให้ขับ → dashboard แสดงสถานะ armed และค่า lux
4. แบมือขับ, เอียงเลี้ยว, ยกมือเร่ง → กำมือหยุด
5. ขับเข้าหากล่อง → auto-brake หยุดเอง → คว่ำนิ้วโป้งถอยออก
6. ชูสองนิ้ว → servo สแกนรอบตัว → dashboard แสดงระยะทุกมุม
7. เอามือออกจากเฟรม → รถหยุด จากนั้นปิด hotspot ระหว่างวิ่ง → watchdog หยุดรถเอง
8. เปิดรายงานโค้ชจาก Gemini ของรอบนี้บน Grafana
9. ผล evaluation: fps, confusion matrix, latency, failure cases
10. เทียบกับผลิตภัณฑ์เชิงพาณิชย์ แล้วเปิดให้ถาม

## 11. ข้อสังเกตเพิ่มจากผู้เขียน wiki (ไม่ได้อยู่ในแผนเดิม — ควรคุยกับทีม)

- **Clock skew:** vision อยู่บน MacBook แต่ controller ย้ายไปอยู่บน Pi ใน 1 ธ.ค. `t_cap` กับเวลาบนเครื่องอื่นเทียบกันตรง ๆ ไม่ได้ ควรวัดช่วงเวลาบนเครื่องเดียว หรือใช้ RTT/2 จาก `car/ack`
- **ท่าที่ไม่อยู่ในแผน** (`Thumb_Up`, `Pointing_Up`, `ILoveYou`): เสนอให้ controller ตีเป็น `stop`
- **Vision ล่ม / ข้อความเงียบ:** เสนอให้ controller ส่ง `stop` ถ้าไม่ได้รับ `vision/gesture` เกิน ~200 ms
- **Eval 5 class:** controller ส่ง `stop` ทั้งกำมือและไม่มีมือ จึงต้องใช้ gesture label หลัง debounce (import logic debounce ไปใช้ใน `eval_gesture.py`) ไม่ใช่ดูแค่ `mode`
- **หน่วยของ `t_cap`:** ยังไม่ได้ระบุในแผน เสนอ epoch milliseconds — ต้องตกลงกับ A และ C
