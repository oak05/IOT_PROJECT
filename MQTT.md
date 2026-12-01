# ข้อมูล MQTT สำหรับรถควบคุมด้วยท่ามือ

MacBook อ่านท่ามือด้วย MediaPipe แล้วส่งผลเป็น JSON ให้ Controller ผ่าน Mosquitto บน Raspberry Pi ตัว Controller แปลงผลเป็นคำสั่งขับให้ ESP32 ส่วน Telegraf รับข้อมูลจากรถและสถานีเพื่อบันทึกและแสดงผลใน Grafana

## Topics ตามเอกสารเริ่มต้น

| Topic | ผู้ส่ง → ผู้รับ | ความถี่ | ฟิลด์ JSON |
|---|---|---|---|
| `vision/gesture` | MacBook (`vision.py`) → Controller | ทุกเฟรม | `seq` เลขเฟรม, `t_cap` เวลาจับภาพ, `g` ชื่อท่ามือ, `roll` มุมเอียงเป็นองศา, `hy` ความสูงมือในภาพช่วง 0–1 |
| `car/cmd` | Controller → ESP32 | 15 ครั้งต่อวินาที | `seq` และ `t_cap` จากเฟรมต้นทาง, `mode` โหมดขับ, `v` ค่าความเร็ว, `steer` ค่าเลี้ยว |
| `car/ack` | ESP32 → Controller | ทุกคำสั่งที่ได้รับ | `seq` ของคำสั่งที่ได้รับ ใช้คำนวณเวลาสื่อสารไป–กลับ (RTT) |
| `car/sensors` | ESP32 → Telegraf | 5 ครั้งต่อวินาที | `dist_cm` ระยะสิ่งกีดขวางเป็นเซนติเมตร, `tilt` ค่าการเอียง, `crash` สถานะการชน, `temp_c` อุณหภูมิเป็นองศาเซลเซียส |
| `car/status` | ESP32 → โปรแกรมที่ติดตามสถานะ | เมื่อสถานะเปลี่ยน | `state` เช่น `online` หรือ `offline`, `brake` สถานะเบรกอัตโนมัติ |
| `station/env` | Controller → Telegraf | 1 ครั้งต่อวินาที | `lux` ค่าความสว่างจาก BH1750, `pir` ตรวจพบการเคลื่อนไหวหรือไม่ (`0` หรือ `1`), `armed` อนุญาตให้ขับ, `low_light` แจ้งแสงน้อย |

เอกสารกำหนด `car/status` เป็น QoS 1 และ `retain` พร้อมตั้ง MQTT Last Will เป็น `offline` ส่วนหัวข้ออื่นใช้ QoS 0 ตั้งให้ `car/cmd` ส่งแบบไม่ `retain` และส่งต่อเนื่องแม้คำสั่งเดิมเพื่อเป็น heartbeat ของรถ ESP32 ต้องหยุดมอเตอร์หากไม่ได้รับ `car/cmd` นานเกิน 300 ms [WIKI.md หัวข้อ 4](WIKI.md#4-สถาปัตยกรรมและ-mqtt) · [SKILL.md](SKILL.md)

## ตัวอย่างคำสั่งที่ ESP32 ใช้ได้

ตัวอย่าง `car/cmd` สำหรับหมุนรถสามล้อไปทางซ้ายอยู่กับที่ `t_cap` ใช้ Unix epoch หน่วยมิลลิวินาที และ `v` กับ `steer` ใช้ค่าช่วง −1 ถึง 1

```json
{"seq":812,"t_cap":1796036040000,"mode":"drive","v":0.0,"steer":-0.45}
```

คำนวณล้อซ้ายด้วย `v + steer` ได้ `-0.45` และล้อขวาด้วย `v - steer` ได้ `+0.45` จำกัดค่าของแต่ละล้อให้อยู่ในช่วง −1 ถึง 1 ล้อหลังหมุนสวนทางกันเมื่อ `v` เป็นศูนย์และ `steer` มีค่า โดย `steer < 0` หมุนซ้าย และ `steer > 0` หมุนขวา [README.md ข้อตกลงสำหรับ A และ C](README.md#ข้อตกลงสำหรับ-a-และ-c)

เมื่อ ESP32 รับคำสั่ง ให้ส่งเลข `seq` กลับบน `car/ack`

```json
{"seq":812}
```

## สถานะการเชื่อมต่อของส่วน B

- **B** ส่ง `vision/gesture` และ `car/cmd` ได้แล้ว ทดสอบการรับ `car/ack` ผ่าน ESP32 จำลองและส่งค่าทดสอบบน `station/env` ด้วย `--test-armed` โค้ดขับปัจจุบันส่ง `stop`, `drive` และ `reverse` ส่วน `scan` อยู่ในเอกสารแผนเริ่มต้น [README.md](README.md#ทดสอบส่วน-b-ผ่าน-mqtt-บน-macbook) · [SKILL.md](SKILL.md)
- **A** ให้ ESP32 รับ `car/cmd` และส่ง `car/ack`, `car/sensors` กับ `car/status` จากรถจริง [WIKI.md](WIKI.md#4-สถาปัตยกรรมและ-mqtt)
- **C** ต่อ PIR และ BH1750 กับ Pi ให้ Controller ส่งค่าที่วัดจริงบน `station/env` แล้วให้ Telegraf รับ `station/env`, `car/sensors` และ `car/status` เพื่อแสดงผล [WIKI.md](WIKI.md) · [README.md](README.md#ข้อตกลงสำหรับ-a-และ-c)
