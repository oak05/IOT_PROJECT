import os, time

PIR_PIN = 17
PIR_HOLD_S = 20
BH1750_ADDR = 0x23
FAKE = os.getenv("STATION_FAKE") == "1"    # บังคับใช้ค่าจำลองทั้งหมด
USE_PIR = os.getenv("STATION_PIR") == "1"  # ต่อ PIR จริงแล้วค่อยตั้งเป็น 1
FAKE_LUX = float(os.getenv("STATION_FAKE_LUX", "300"))

_last_motion = 0.0
_pir = None
_bus = None

if not FAKE and USE_PIR:
    try:
        from gpiozero import DigitalInputDevice
        _pir = DigitalInputDevice(PIR_PIN, pull_up=False)
        def _on_motion():
            global _last_motion
            _last_motion = time.time()
        _pir.when_activated = _on_motion
    except Exception as e:
        print(f"[station] PIR ไม่พร้อม ใช้ค่าจำลอง: {e}")
        _pir = None

if not FAKE:
    try:
        from smbus2 import SMBus
        _bus = SMBus(1)
        _bus.write_byte(BH1750_ADDR, 0x10)
        time.sleep(0.2)
    except Exception as e:
        print(f"[station] BH1750 ไม่พร้อม ใช้ค่าจำลอง: {e}")
        _bus = None

PIR_IS_FAKE = _pir is None
LUX_IS_FAKE = _bus is None

def read_pir():
    """1 ถ้ามีการเคลื่อนไหวภายใน 20 วินาทีล่าสุด ไม่มีเซนเซอร์คืน 1 เสมอ"""
    global _last_motion
    if PIR_IS_FAKE:
        return 1
    if _pir.value:
        _last_motion = time.time()
    return 1 if time.time() - _last_motion < PIR_HOLD_S else 0

def read_lux():
    """ค่า lux ไม่มีเซนเซอร์คืนค่าคงที่"""
    if LUX_IS_FAKE:
        return FAKE_LUX
    from smbus2 import i2c_msg
    msg = i2c_msg.read(BH1750_ADDR, 2)
    _bus.i2c_rdwr(msg)
    hi, lo = list(msg)
    return round(((hi << 8) | lo) / 1.2, 1)

def read_sensors():
    """รูปแบบที่ vision.controller --sensor-module ต้องการ"""
    return {"pir": read_pir(), "lux": read_lux()}

if __name__ == "__main__":
    print(f"PIR fake={PIR_IS_FAKE}  LUX fake={LUX_IS_FAKE}")
    while True:
        print(f"pir={read_pir()} lux={read_lux()}")
        time.sleep(1)
