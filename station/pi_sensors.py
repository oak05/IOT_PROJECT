#!/usr/bin/env python3
"""pi_sensors.py — sensors บน Raspberry Pi (gateway) → MQTT

สวิตช์โมดูล      (GPIO17, pin 11)          → กดค้าง = บีบแตรบนรถ (car/horn ซ้ำทุก 0.15 s)
Rotary encoder   CLK GPIO22 (pin 15)       → หมุน = ปรับความเร็วสูงสุดของรถ 10–100% (car/limit, retain)
                 DT  GPIO23 (pin 16)
                 SW  GPIO24 (pin 18)       → กด = หยุดรถชั่วคราว (limit 0) / กดอีกครั้งกลับมาวิ่ง
BH1750 (ถ้ามี)   I2C 0x23                  → lux

pub: pi/env (ทุก 1 s), car/limit (retain), car/horn (ระหว่างกดสวิตช์)
รัน:  ~/venv/bin/python ~/pi_sensors.py
"""
import json
import time

import paho.mqtt.client as mqtt

BROKER = "localhost"
PIN_BTN = 17
PIN_ENC_CLK, PIN_ENC_DT, PIN_ENC_SW = 22, 23, 24
HORN_MS, HORN_REPEAT_S = 250, 0.15
LIMIT_STEPS = 10            # 1 คลิก = 10%
LIMIT_DEFAULT = 10          # เริ่มที่ 100% (ค่าความช้าจริงคุมด้วย MIN/MAX_PWM ใน firmware)
ENC_REVERSED = False        # หมุนตามเข็มแล้วช้าลง → เปลี่ยนเป็น True (หรือสลับสาย CLK/DT)

cli = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="pi-sensors")
cli.connect(BROKER, 1883, 30)
cli.loop_start()

# ---------- BH1750 (ไม่บังคับ) ----------
try:
    from smbus2 import SMBus
    bus = SMBus(1)
except Exception:
    bus = None


def read_lux():
    if bus is None:
        return None
    try:
        d = bus.read_i2c_block_data(0x23, 0x10, 2)
        return round(((d[0] << 8) | d[1]) / 1.2, 1)
    except Exception:
        return None


# ---------- rotary encoder → car/limit ----------
level = LIMIT_DEFAULT
paused = False


def limit_scale():
    return 0.0 if paused else level / LIMIT_STEPS


def publish_limit():
    scale = limit_scale()
    cli.publish("car/limit", json.dumps({"scale": scale}), qos=1, retain=True)
    print(f"limit = {scale:.0%}" + ("  (paused)" if paused else ""))


def turn(delta):
    global level
    if ENC_REVERSED:
        delta = -delta
    new = max(1, min(LIMIT_STEPS, level + delta))
    if new != level:
        level = new
        publish_limit()


def toggle_pause():
    global paused
    paused = not paused
    publish_limit()


btn = enc = enc_sw = None
btn_idle = 0
try:
    from gpiozero import Button, DigitalInputDevice, RotaryEncoder
    try:
        # ใช้ pull-up ภายใน แล้วจำค่าตอนไม่กดไว้ → ใช้ได้ทั้งโมดูลที่กดแล้วเป็น LOW หรือ HIGH
        btn = DigitalInputDevice(PIN_BTN, pull_up=True)
        time.sleep(0.05)
        btn_idle = btn.value
        print("switch ready (idle =", btn_idle, ")")
    except Exception as e:
        print("switch not available:", e)
    try:
        enc = RotaryEncoder(PIN_ENC_CLK, PIN_ENC_DT, max_steps=0)
        enc.when_rotated_clockwise = lambda: turn(+1)
        enc.when_rotated_counter_clockwise = lambda: turn(-1)
        enc_sw = Button(PIN_ENC_SW, pull_up=True, bounce_time=0.05)
        enc_sw.when_pressed = toggle_pause
        print("rotary encoder ready")
    except Exception as e:
        print("rotary encoder not available:", e)
except ImportError as e:
    print("gpiozero not installed:", e)

publish_limit()

# ---------- main loop ----------
presses, was_pressed, pressed = 0, False, False
last_env = last_horn = 0.0

while True:
    now = time.time()

    if btn is not None:
        pressed = btn.value != btn_idle
        if pressed and not was_pressed:
            presses += 1
            print("horn!")
        if pressed and now - last_horn >= HORN_REPEAT_S:
            cli.publish("car/horn", json.dumps({"ms": HORN_MS}))
            last_horn = now
        was_pressed = pressed

    if now - last_env >= 1.0:
        last_env = now
        msg = {"limit": limit_scale(), "enc_level": level, "paused": int(paused),
               "btn": int(pressed), "btn_presses": presses}
        lux = read_lux()
        if lux is not None:
            msg["lux"] = lux
        cli.publish("pi/env", json.dumps(msg))

    time.sleep(0.03)
