// Gesture Car firmware — ESP32-S3-N16R8 (PlatformIO, Arduino framework)
// Topics:  sub car/cmd    {"seq":1,"mode":"drive|stop|reverse|scan","v":0.6,"steer":-0.3}
//                         {"seq":1,"mode":"maneuver","name":"uturn|square|eight","v":0,"steer":0}
//                           → รถทำท่าเองด้วย gyro ตราบที่ยังได้ cmd นี้ต่อเนื่อง (heartbeat) ; เปลี่ยน mode = ยกเลิก
//          sub car/horn   {"ms":250}                 → บีบแตร (TMB12A05) ms มิลลิวินาที
//          sub car/calib  {"run":"full|gyro|reset|abort"}
//          sub car/limit  {"scale":0.5}  (retain)     → จำกัดความเร็ว 0–1 จาก rotary encoder บน Pi
//          pub car/ack    {"seq":1}
//          pub car/sensors (5 Hz)  {"dist_cm","v","steer","brake","tilt","pitch","roll","orient","alert",
//                                   "crash","yaw_dps","corr","spd_cms","horn","limit","mode",
//                                   "hdg","mpu_err","accel_bad","spin_trips","stall_stops","tx_skip",
//                                   "rx_gap_ms","wd_trips","loop_max_ms","rssi"}  ← วินิจฉัย/ความปลอดภัย
//          pub car/sensors (scan)  {"scan_angle":45,"dist_cm":80.1,"mode":"scan"}
//          pub car/alert  (retain) {"level":0|1|2,"type":"ok|tilt|danger|flipped|crash","orient",...}
//          pub car/status (retain) {"state":"online","brake":0,"cal":1,"paused":0,"man":"running|done|aborted|blocked|timeout|paused:<name>"}
//                                   Last Will = {"state":"offline"}
//          pub car/calib_result (retain)  ผล calibration (steer + speed)

#include <Arduino.h>
#include <WiFi.h>
#include <ESPmDNS.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <Wire.h>
#include <Preferences.h>
#include <ArduinoOTA.h>

// ---------- config: แก้ตรงนี้ ----------
#include "secrets.h"                                  // WIFI_SSID / WIFI_PASS (ไม่อยู่ใน git)
const char* BROKER_HOST = "pi";                       // pi.local ผ่าน mDNS
IPAddress   BROKER_FALLBACK(172, 20, 10, 3);          // IP ของ Pi บน hotspot
const uint16_t BROKER_PORT = 1883;

#define MOTOR_TEST     0    // 1 = ทดสอบมอเตอร์อย่างเดียว ไม่ใช้ WiFi (ขั้น A4)
#define BUZZER_PASSIVE 0    // TMB12A05 = active buzzer = 0 ; ถ้าเงียบหรือดังแค่ "ติ๊ก" ลองเปลี่ยนเป็น 1

const int   MIN_PWM      = 160;    // ล้อเริ่มหมุนที่ duty ~150–200 (ทดสอบล้อ 1 ธ.ค. หลังถอด jumper ENA/ENB)
const int   MAX_PWM      = 212;    // × TRIM_RIGHT 1.2 = 255 พอดี
const float STEER_GAIN   = 0.6;    // คูณ steer ที่สั่งมา ; ต่ำกว่านี้ล้อไม่ถึงแรงขั้นต่ำ เลี้ยวไม่ได้
const bool  PIVOT_TURN   = true;   // เลี้ยวอยู่กับที่ (v≈0) หมุนล้อเดียว แทนสองล้อสวนกัน → ช้าลงครึ่งหนึ่ง
const float TRIM_LEFT    = 1.00;   // คูณ duty ทั้งหมดของล้อนั้น: รถเบี้ยวขวา (ล้อขวาช้า) → เพิ่ม TRIM_RIGHT
const float TRIM_RIGHT   = 1.10;   // 1.20 ตั้งตอนแบตอ่อน → แบตเต็มล้อขวาแรงเกิน รถเบี้ยวซ้าย; ที่เหลือให้ steer_offset + heading hold
const bool  INVERT_LEFT  = false;  // ล้อหมุนกลับทิศ → เปลี่ยนเป็น true แทนการสลับสาย
const bool  INVERT_RIGHT = false;
const bool  ACTIVE_BRAKE = true;   // หยุด = ช็อตมอเตอร์ (IN1=IN2=HIGH) ล้อหยุดทันทีพร้อมกัน ; false = ปล่อยไหล (coast)
const float BRAKE_CM     = 20.0;   // auto-brake
const uint32_t CMD_TIMEOUT_MS = 600;  // watchdog (300 → 600: iPhone hotspot ค้าง 0.3–0.6 s บ่อย รถกระตุก)
const int   SCAN_MIN = 15, SCAN_MAX = 165, SCAN_STEP = 15;
const uint32_t SCAN_DWELL_MS = 80;

const bool  HEADING_HOLD = true;   // ใช้ gyro ช่วยให้วิ่งตรงตอน steer = 0 (ทำงานหลัง calibrate เท่านั้น)
// heading hold: gain หารด้วย turn_dps_per_steer ที่ calibrate ได้ → loop gain คงที่ไม่ว่าแบตอ่อน/เต็ม
const float HH_KP = 1.5f;          // steer = HH_KP * (deg/s ที่เบี้ยว) / turnPerSteer   (≈0.008 ที่ 180 dps/steer)
const float HH_KI = 4.0f;          // steer = HH_KI * (deg ที่หัวเบน)   / turnPerSteer   (≈0.022)
const float HH_MAX_FRAC = 0.6f;    // ค่าแก้ไม่เกิน 60% ของ |v| → ล้อไม่มีวันหมุนกลับทาง รถไม่หมุนอยู่กับที่
const float SPIN_GUARD_DEG = 45;
// เลี้ยว: gyro คุมอัตราหมุน → |steer| = 1 เลี้ยว MAX_TURN_DPS (ไม่ขึ้นกับแบต/พื้น)
const float MAX_TURN_DPS = 9.0f;   // deg/s ที่ steer เต็ม
const float PIVOT_EFFORT = 0.30f;  // เลี้ยวอยู่กับที่: แรงต่อจังหวะ สองล้อสวนกัน (ล้อเดียวที่ 0.3 ไม่ขยับ) มอเตอร์หมุนช้ากว่า ~40 dps ไม่ได้ → หมุนเป็นจังหวะ
const float PIVOT_DEADBAND = 1.5f; // deg: หัวรถตามทิศเป้าทันแล้ว → หยุดรอ   // วิ่งตรงอยู่แต่หัวเบนเกินนี้ = ผิดปกติ → หยุดรถ 1 s
const uint32_t HORN_MAX_MS = 2000;

// แจ้งเตือนท่าทางรถ (MPU6050)
const float TILT_WARN_DEG   = 25;  // เอียงเกินนี้ = เตือน (ปี๊บสั้น)
const float TILT_CLEAR_DEG  = 20;  // ต่ำกว่านี้ถึงเลิกเตือน (hysteresis)
const float TILT_DANGER_DEG = 50;  // เอียงเกินนี้/คว่ำ/ชน = อันตราย → ล็อกมอเตอร์ + แตรยาว

// ---------- pins (ESP32-S3) ----------
const int PIN_ENA = 5,  PIN_IN1 = 6,  PIN_IN2 = 7;    // มอเตอร์ซ้าย
const int PIN_IN3 = 15, PIN_IN4 = 16, PIN_ENB = 17;   // มอเตอร์ขวา
const int PIN_TRIG = 11, PIN_ECHO = 12;               // ECHO ผ่าน voltage divider
const int PIN_SERVO = 13;
const int PIN_BUZZER = 14;                            // TMB12A05 ขา + (ขายาว), ขา − → GND
const int PIN_SDA = 8, PIN_SCL = 9;                   // MPU6050
uint8_t mpuAddr = 0x68;                               // AD0 ลอย/GND = 0x68, AD0 = 3V3 → 0x69 (หาให้เอง)

// ---------- state ----------
WiFiClient   net;
PubSubClient mqtt(net);

// socket ส่งต่อได้ทันทีไหม (lwIP บอก writable เมื่อบัฟเฟอร์ว่างพอ) — ไม่ว่าง = ข้าม ไม่รอ
// เหตุผล: WiFiClient::write() รอได้ถึง 10 s ตอน WiFi สะดุด (มอเตอร์แปรงถ่านปล่อยคลื่นรบกวนตอนหมุน)
bool netWritable() {
  int fd = net.fd();
  if (fd < 0) return false;
  fd_set ws; FD_ZERO(&ws); FD_SET(fd, &ws);
  struct timeval tv = {0, 0};
  return select(fd + 1, NULL, &ws, NULL, &tv) > 0;
}

Preferences  prefs;

// ---------- PWM ผ่าน LEDC โดยตรง ----------
const int CH_SERVO = 0, CH_LEFT = 2, CH_RIGHT = 4, CH_BUZZER = 6;   // core 2.x: คนละ timer กัน
const int SERVO_RES = 14;                                          // 50 Hz, 14-bit

void pwmSetup(int pin, int ch, int freq, int res) {
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcAttach(pin, freq, res);
#else
  ledcSetup(ch, freq, res);
  ledcAttachPin(pin, ch);
#endif
}

void pwmWrite(int pin, int ch, uint32_t duty) {
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWrite(pin, duty);
#else
  ledcWrite(ch, duty);
#endif
}

void servoWrite(int deg) {
  deg = constrain(deg, 0, 180);
  uint32_t us = map(deg, 0, 180, 500, 2400);
  pwmWrite(PIN_SERVO, CH_SERVO, us * ((1 << SERVO_RES) - 1) / 20000);
}

String   mode = "stop";
float    cmdV = 0, cmdSteer = 0;
float    appliedV = 0;                 // v ที่ส่งเข้ามอเตอร์จริง (หลัง watchdog/brake/limit)
float    speedLimit = 1.0;             // จาก car/limit (rotary encoder บน Pi)
// กดปุ่ม encoder บน Pi = หยุดชั่วคราว (car/limit scale 0 ; ตอนวิ่งต่ำสุด 10%) → ห้ามรถขยับทุกอย่าง:
// ขับ, เลี้ยว/หมุนอยู่กับที่, ท่าอัตโนมัติ, scan, calibrate ที่ต้องขยับ (แตรยังใช้ได้)
inline bool carPaused() { return speedLimit < 0.05f; }
uint32_t lastCmdMs = 0;
bool     braking = false;

float    distBuf[3] = {999, 999, 999};
uint8_t  distIdx = 0;
float    distCm = 999;
uint32_t lastDistMs = 0;

bool     scanActive = false;
int      scanAngle = SCAN_MIN;
uint32_t lastScanMs = 0;

// MPU
bool     mpuOk = false;
uint32_t mpuGoodMs = 0;            // อ่าน MPU สำเร็จครั้งล่าสุด
uint32_t mpuErrN = 0;              // สะสม: อ่านไม่สำเร็จ/ค่าค้าง/ค่าผิด
uint32_t mpuErrBus = 0, mpuErrFrozen = 0, mpuErrZero = 0;
uint8_t  mpuPrev[14];
uint8_t  mpuSameN = 0;             // เฟรมดิบซ้ำเดิมติดกัน = MPU ค้าง/รีเซ็ต
uint32_t spinStopUntil = 0, spinTrips = 0;
volatile uint32_t loopBeatMs = 0;      // loop() เดินล่าสุด (safetyTask ใช้)
volatile uint32_t stallStops = 0;      // สะสม: safetyTask เบรกเพราะ loop ค้าง
volatile uint8_t  loopStage = 0;       // loop() ทำส่วนไหนอยู่ (ดูว่าค้างที่ไหน)
volatile uint16_t stallAt[10] = {0};   // 1 OTA 2 connect 3 mqtt-rx/ack 4 mpu 5 alert 6 dist 7 status 8 drive 9 sensors-pub
bool statusDirty = false;
String cmdManName = "";                // car/cmd mode "maneuver": ท่าที่สั่ง
String manStatus = "";                 // รายงานใน car/status "man"
float    axG = 0, ayG = 0, azG = 1, gzRaw = 0;   // g, deg/s
float    axF = 0, ayF = 0, azF = 1;              // accel กรองแล้ว (low-pass) ใช้หาท่าทางรถ
float    ax0 = 0, ay0 = 0, az0 = 1;              // accel ตอนนิ่งตอนบูต = ทิศ "ขึ้น" ของรถ (ติด MPU ด้านไหนก็ได้)
float    gzBias = 0;
// gyro 3 แกน: หมุนรอบแกนแนวดิ่งจริง = ฉายลงทิศ "ขึ้น" ตอนบูต (ไม่ขึ้นกับมุมติด MPU)
float    gxAxis = 0, gyAxis = 0, gzAxis = 0, gxBias = 0, gyBias = 0, gzAxisBias = 0;
float    gyroTurn = 0;                           // deg/s, + = หมุนไปทางเดียวกับ steer +
float    heading = 0;                            // deg (integrate)
uint32_t lastGyroUs = 0, lastMpuMs = 0;
float    tiltDeg = 0, pitchDeg = 0, rollDeg = 0;
uint32_t crashUntilMs = 0;
uint8_t  crashFrames = 0;               // เฟรมกระแทกติดกัน (1 เฟรมเดี่ยวๆ = สัญญาณรบกวนจากมอเตอร์)
uint32_t dangerSinceMs = 0;             // เริ่มเห็นอาการระดับ 2 เมื่อไหร่ (ต้องค้าง ≥ DANGER_HOLD_MS ถึงล็อก)
const uint32_t DANGER_HOLD_MS = 300;        // รถจอดอยู่
const uint32_t DANGER_HOLD_MOVING_MS = 800; // มอเตอร์หมุน: accel สั่น/เพี้ยนนานกว่า ; คว่ำจริงค้างตลอดอยู่แล้ว

// orientation alert
enum Orient { O_FLAT, O_NOSE_UP, O_NOSE_DOWN, O_TILT_LEFT, O_TILT_RIGHT, O_ON_SIDE, O_FLIPPED, O_UNKNOWN };
const char* ORIENT_NAME[] = {"flat", "nose_up", "nose_down", "tilt_left", "tilt_right", "on_side", "flipped", "unknown"};
Orient   orient = O_UNKNOWN;
int      alertLevel = 0;                         // 0 ปกติ, 1 เตือน, 2 อันตราย (ล็อกมอเตอร์)
const char* alertType = "ok";
bool     alertDirty = true;

// calibration (เก็บใน NVS ไม่หายตอนปิดเครื่อง)
bool     calibrated = false;
float    yawSign = 1;
float    turnPerSteer = 100;     // deg/s ต่อ steer 1.0
float    steerOffset = 0;        // ชดเชยรถเบี้ยว (feed-forward)
const float CAL_V[3] = {0.4f, 0.7f, 1.0f};
const float CAL_MIN_CM = 50, CAL_MAX_CM = 130;   // ระยะผนังที่ใช้ calibrate ได้ (เกิน ~130 cm HC-SR04 อ่านไม่นิ่ง ทดสอบ 1 ธ.ค.)
const float CAL_BACK_V = 0.45f;                  // ความเร็วตอนถอยกลับที่เดิม
float    speedTable[3] = {0, 0, 0};   // cm/s ที่ v = 0.4 / 0.7 / 1.0
int      fwdAxis = 0;                 // 0 = X, 1 = Y ของ MPU ที่ชี้ไปหน้ารถ
float    fwdSign = 1;
volatile bool calibrating = false, calAbort = false;
String   calRequest = "";

// heading hold
bool     holding = false;
bool     refValid = false;
bool     turnActive = false;        // กำลังเลี้ยวแบบคุมอัตราด้วย gyro
float    pivotBoost = 0;            // แรงที่เพิ่มเองเมื่อสั่งหมุนอยู่กับที่แล้วล้อไม่ขยับ (แบตอ่อน/พื้นฝืด)
uint32_t pivotBoostMs = 0;
uint32_t turnPrevUs = 0;          // ทิศอ้างอิงยังใช้ได้ (ยังไม่ได้เลี้ยวตั้งแต่วิ่งตรงครั้งก่อน)
uint32_t lastStraightMs = 0;
float    headingRef = 0, steerCorr = 0;

// horn
bool     hornOn = false;
uint32_t hornUntilMs = 0;

uint32_t lastSensorsMs = 0, lastReconnectMs = 0;

// สถิติเครือข่าย (ส่งไปกับ car/sensors) ใช้ดูว่า WiFi/MQTT ค้างจนรถกระตุกไหม
uint32_t netLastRxMs = 0;      // เวลาได้ car/cmd ล่าสุด
uint32_t netGapMax = 0;        // ช่วงห่าง car/cmd นานสุดในรอบรายงานนี้ (ms)
uint32_t netRxN = 0;           // จำนวน car/cmd ในรอบรายงานนี้
uint32_t netLate = 0;          // สะสม: car/cmd มาช้ากว่า CMD_TIMEOUT_MS
uint32_t netWdTrips = 0;       // สะสม: watchdog หยุดรถระหว่างที่ถูกสั่งให้วิ่ง
bool     netWdTripped = false;
uint32_t loopPrevUs = 0, loopMaxUs = 0;
uint32_t txSkip = 0;               // สะสม: ข้ามการส่ง telemetry/ack เพราะ socket เต็ม (กัน loop ค้าง)   // loop ค้างนานสุดในรอบรายงานนี้

// ---------- horn (TMB12A05) ----------
void hornSet(bool on) {
  if (on == hornOn) return;
  hornOn = on;
#if BUZZER_PASSIVE
  pwmWrite(PIN_BUZZER, CH_BUZZER, on ? 128 : 0);
#else
  digitalWrite(PIN_BUZZER, on ? HIGH : LOW);
#endif
}

void horn(uint32_t ms) {
  ms = min(ms, HORN_MAX_MS);
  uint32_t until = millis() + ms;
  if (!hornOn || (int32_t)(until - hornUntilMs) > 0) hornUntilMs = until;
  hornSet(true);
}

void hornUpdate() {
  if (hornOn && (int32_t)(millis() - hornUntilMs) >= 0) hornSet(false);
}

// ---------- motors ----------
void setMotor(int in1, int in2, int en, int ch, float s, bool invert, float trim) {
  s = constrain(s, -1.0f, 1.0f);
  if (invert) s = -s;
  if (fabs(s) < 0.02f) {
    if (ACTIVE_BRAKE) {          // L298N: EN=HIGH, IN1=IN2 → brake (ไม่ให้ล้อไหลไม่เท่ากันจนหัวรถเบี้ยวตอนจอด)
      digitalWrite(in1, HIGH); digitalWrite(in2, HIGH); pwmWrite(en, ch, 255);
    } else {
      digitalWrite(in1, LOW); digitalWrite(in2, LOW); pwmWrite(en, ch, 0);
    }
    return;
  }
  digitalWrite(in1, s > 0 ? HIGH : LOW);
  digitalWrite(in2, s > 0 ? LOW : HIGH);
  int duty = (int)((MIN_PWM + (MAX_PWM - MIN_PWM) * fabs(s)) * trim);
  pwmWrite(en, ch, constrain(duty, 0, 255));
}

void drive(float v, float steer, bool allowPivot = true) {
  float l = constrain(v + steer, -1.0f, 1.0f);
  float r = constrain(v - steer, -1.0f, 1.0f);
  if (allowPivot && PIVOT_TURN && fabs(v) < 0.05f) {        // เลี้ยวขวา = ล้อซ้ายเดินหน้า ล้อขวาหยุด
    l = steer > 0 ?  steer : 0;
    r = steer < 0 ? -steer : 0;
  }
  setMotor(PIN_IN1, PIN_IN2, PIN_ENA, CH_LEFT,  l, INVERT_LEFT,  TRIM_LEFT);
  setMotor(PIN_IN3, PIN_IN4, PIN_ENB, CH_RIGHT, r, INVERT_RIGHT, TRIM_RIGHT);
}

void stopMotors() { drive(0, 0); }

// ---------- HC-SR04 ----------
float readDistanceOnce() {
  digitalWrite(PIN_TRIG, LOW);  delayMicroseconds(2);
  digitalWrite(PIN_TRIG, HIGH); delayMicroseconds(10);
  digitalWrite(PIN_TRIG, LOW);
  unsigned long us = pulseIn(PIN_ECHO, HIGH, 12000);  // ~2 m
  return us == 0 ? 999.0f : us / 58.0f;
}

float median3(float a, float b, float c) {
  return max(min(a, b), min(max(a, b), c));
}

// กรองค่า HC-SR04 (ทดสอบ 1 ธ.ค.: ตอนมอเตอร์หมุนอ่านได้ 20 cm หลอกๆ ทั้งที่ผนังอยู่ 120 cm → auto-brake ทำงานเอง)
// - ระยะลดลงเกิน 15 cm ใน 1 รอบ (60 ms ≈ 2.5 m/s รถคันนี้วิ่งไม่ได้) ต้องอ่านได้ใกล้เคียงกัน 3 ครั้งติดถึงเชื่อ
// - ไม่มี echo ต้อง 3 ครั้งติดถึงเป็น 999
float    distPend = 0;
uint8_t  distPendN = 0, noEchoN = 0;
const uint8_t NO_ECHO_HOLD = 25;               // ใกล้ผนังแล้ว echo หาย: ถือค่าเดิมไว้ ~1.5 s ก่อนยอมเป็น 999
void acceptDistance(float d) {
  distBuf[distIdx] = d;
  distIdx = (distIdx + 1) % 3;
  distCm = median3(distBuf[0], distBuf[1], distBuf[2]);
}
void updateDistance() {
  float r = readDistanceOnce();
  if (r >= 900) {
    distPendN = 0;
    if (noEchoN < 255) noEchoN++;
    // ใกล้ผนัง/เข้าเอียง HC-SR04 มัก echo หาย → ถ้าเพิ่งเห็นของใกล้ ให้ถือว่ายังอยู่ (ไม่ใช่ทางโล่ง)
    uint8_t need = distCm < 100 ? NO_ECHO_HOLD : 3;
    if (noEchoN >= need) { for (float& b : distBuf) b = 999; distCm = 999; }
    return;
  }
  noEchoN = 0;
  if (r < distCm - 15) {                       // ใกล้ขึ้นแบบกระโดด → รอยืนยัน
    // เทียบกับค่าที่อ่านครั้งก่อน (ไม่ใช่ครั้งแรก) เพราะรถกำลังวิ่งเข้าหา ระยะลด ~4 cm ทุกครั้ง
    if (distPendN && fabs(r - distPend) < 10) distPendN++;
    else distPendN = 1;
    distPend = r;
    if (distPendN < 3) return;
    for (float& b : distBuf) b = r;            // ยืนยันแล้ว: ของอยู่ใกล้จริง
  }
  distPendN = 0;
  acceptDistance(r);
}

// ระยะตอนรถนิ่ง: วัด 7 ครั้ง ทิ้งค่าที่ไม่มี echo แล้วเอา median ; อ่านได้ไม่ถึง 4 ครั้ง = 999
float distStable() {
  float v[7]; int n = 0;
  for (int i = 0; i < 7; i++) {
    float d = readDistanceOnce();
    if (d < 900) v[n++] = d;
    delay(30);
  }
  if (n < 4) return 999;
  for (int i = 1; i < n; i++) for (int j = i; j > 0 && v[j - 1] > v[j]; j--) { float t = v[j]; v[j] = v[j - 1]; v[j - 1] = t; }
  if (v[n / 2 + 1] - v[n / 2 - 1] > 4) return 999;   // ค่ากลางๆ ต่างกันเกิน 4 cm = เสียงสะท้อนจากหลายวัตถุ ใช้ไม่ได้
  return v[n / 2];
}

float distNow() {                      // วัด 3 ครั้งตอนรถนิ่ง
  for (int i = 0; i < 3; i++) { updateDistance(); delay(30); }
  return distCm;
}

// ---------- MPU6050 (raw I2C) ----------
bool mpuWrite(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(mpuAddr);
  Wire.write(reg); Wire.write(val);
  return Wire.endTransmission() == 0;
}

bool i2cPresent(uint8_t addr) {
  Wire.beginTransmission(addr);
  return Wire.endTransmission() == 0;
}

void i2cScan() {
  Serial.print("I2C scan:");
  int n = 0;
  for (uint8_t a = 1; a < 127; a++) {
    if (i2cPresent(a)) { Serial.printf(" 0x%02X", a); n++; }
  }
  Serial.println(n ? "" : " ไม่เจออะไรเลย → เช็กสาย SDA=GPIO8 SCL=GPIO9 VCC=3V3 GND");
}

void calLog(const char* fmt, ...);   // ประกาศล่วงหน้า (ตัวจริงอยู่ส่วน calibration)

bool mpuReadRaw() {
  if (!mpuOk) return false;
  Wire.beginTransmission(mpuAddr);
  Wire.write(0x3B);
  if (Wire.endTransmission(false) != 0) { mpuErrBus++; return false; }
  if (Wire.requestFrom((int)mpuAddr, 14) != 14) { mpuErrBus++; return false; }
  uint8_t b[14];
  for (int i = 0; i < 14; i++) b[i] = Wire.read();
  // MPU โดนไฟกระชาก/รีเซ็ต → ค่าดิบค้างเท่าเดิมทุกเฟรม (ปกติมี noise เปลี่ยนทุกครั้ง)
  if (memcmp(b, mpuPrev, 14) == 0) { if (mpuSameN < 255) mpuSameN++; }
  else mpuSameN = 0;
  memcpy(mpuPrev, b, 14);
  if (mpuSameN >= 10) {
    mpuErrFrozen++;
    if (mpuSameN == 10) {                                 // ปลุก + ตั้งค่าใหม่ (bias เดิมยังใช้ได้)
      mpuWrite(0x6B, 0x01); mpuWrite(0x1A, 0x03); mpuWrite(0x1B, 0x08); mpuWrite(0x1C, 0x10);
    }
    return false;
  }
  int16_t r[7];
  for (int i = 0; i < 7; i++) r[i] = (int16_t)((b[2 * i] << 8) | b[2 * i + 1]);
  axG = r[0] / 4096.0f; ayG = r[1] / 4096.0f; azG = r[2] / 4096.0f;   // ±8g
  gxAxis = r[4] / 65.5f; gyAxis = r[5] / 65.5f; gzAxis = r[6] / 65.5f;   // ±500 dps
  // อัตราหมุนรอบแกนแนวดิ่ง: ถ้า MPU ติดเอียง θ ใช้แค่ gz จะวัดมุมได้ cos θ เท่า (สี่เหลี่ยมไม่ 90°)
  float n0 = sqrtf(ax0 * ax0 + ay0 * ay0 + az0 * az0);
  if (n0 > 0.5f) {
    float sgn = az0 >= 0 ? 1.0f : -1.0f;               // คงเครื่องหมายเดิมของ gz (yawSign calibrate ไว้กับ gz)
    gzRaw = sgn * ((gxAxis - gxBias) * ax0 + (gyAxis - gyBias) * ay0 + (gzAxis - gzAxisBias) * az0) / n0 + gzBias;
  } else {
    gzRaw = gzAxis;
  }
  return true;
}

void calibrateGyroBias() {
  float sz = 0, sgx = 0, sgy = 0, sx = 0, sy = 0, sa = 0, mn = 1e9, mx = -1e9;
  int n = 0;
  for (int i = 0; i < 200; i++) {
    if (mpuReadRaw()) {
      sz += gzAxis; sgx += gxAxis; sgy += gyAxis; sx += axG; sy += ayG; sa += azG; n++;
      mn = min(mn, gzAxis); mx = max(mx, gzAxis);
    }
    delay(5);
  }
  if (!n) return;
  gxBias = sgx / n; gyBias = sgy / n; gzAxisBias = sz / n;
  gzBias = gzAxisBias;                    // gzRaw - gzBias = อัตราหมุนแนวดิ่งที่หัก bias แล้ว
  ax0 = sx / n; ay0 = sy / n; az0 = sa / n;
  axF = ax0; ayF = ay0; azF = az0;
  float n0 = sqrtf(ax0 * ax0 + ay0 * ay0 + az0 * az0);
  if (n0 > 0.5f)
    calLog("MPU up=(%.2f,%.2f,%.2f) mount tilt %.1f deg, gyro bias x%.2f y%.2f z%.2f", ax0 / n0, ay0 / n0, az0 / n0,
           acosf(fabs(az0) / n0) * 180 / PI, gxBias, gyBias, gzAxisBias);
  Serial.printf("gyro bias %.2f dps (แกว่ง %.1f)%s\n", gzBias, mx - mn,
                (mx - mn) > 8 ? "  !! รถขยับระหว่างวัด ลองใหม่" : "");
}

void mpuInit() {
  Wire.begin(PIN_SDA, PIN_SCL);
  Wire.setClock(100000);                 // 400k → 100k: ทนสัญญาณรบกวนจากมอเตอร์ (14 byte ใช้ ~1.6 ms)
  Wire.setTimeOut(5);
  if (!i2cPresent(0x68) && i2cPresent(0x69)) mpuAddr = 0x69;
  mpuOk = mpuWrite(0x6B, 0x01)      // wake up, clock = gyro PLL
       && mpuWrite(0x1A, 0x03)      // DLPF ~44 Hz
       && mpuWrite(0x1B, 0x08)      // gyro ±500 dps
       && mpuWrite(0x1C, 0x10);     // accel ±8g
  Serial.printf("MPU6050 %s (0x%02X)\n", mpuOk ? "OK" : "not found (ข้ามไป)", mpuAddr);
  if (!mpuOk) { i2cScan(); return; }
  delay(100);
  Serial.println("วางรถนิ่งๆ บนพื้นเรียบ 1 วิ (gyro bias + ระดับอ้างอิง)");
  calibrateGyroBias();
}

// ท่าทางรถเทียบกับแรงโน้มถ่วงตอนบูต (รถวางบนพื้นเรียบ) → ติด MPU หงายหรือคว่ำก็ได้
// pitch + = หัวเชิด, roll + = เอียงขวา (ด้านซ้ายยกขึ้น)
void updateOrientation() {
  float gn = sqrtf(axF * axF + ayF * ayF + azF * azF);
  float n0 = sqrtf(ax0 * ax0 + ay0 * ay0 + az0 * az0);
  if (gn < 0.2f || n0 < 0.2f) return;
  float ux = ax0 / n0, uy = ay0 / n0, uz = az0 / n0;                // แกน "ขึ้น"
  float ex = fwdAxis == 0 ? fwdSign : 0, ey = fwdAxis == 1 ? fwdSign : 0;   // แกนหน้ารถ (จาก calibrate)
  float d = ex * ux + ey * uy;
  float fx = ex - d * ux, fy = ey - d * uy, fz = -d * uz;           // ตัดส่วนที่ขนานกับ "ขึ้น" ออก
  float fn = sqrtf(fx * fx + fy * fy + fz * fz);
  if (fn < 1e-3f) return;
  fx /= fn; fy /= fn; fz /= fn;
  float lx = uy * fz - uz * fy, ly = uz * fx - ux * fz, lz = ux * fy - uy * fx;   // ซ้าย = ขึ้น × หน้า
  float gu = (axF * ux + ayF * uy + azF * uz) / gn;
  float gf = (axF * fx + ayF * fy + azF * fz) / gn;
  float gl = (axF * lx + ayF * ly + azF * lz) / gn;
  tiltDeg  = acosf(constrain(gu, -1.0f, 1.0f)) * 180.0f / PI;
  pitchDeg = atan2f(gf, sqrtf(gl * gl + gu * gu)) * 180.0f / PI;
  rollDeg  = atan2f(gl, sqrtf(gf * gf + gu * gu)) * 180.0f / PI;
  bool upsideDown = gu < -0.5f;

  Orient o;
  if (upsideDown)           o = O_FLIPPED;
  else if (tiltDeg > 60)    o = O_ON_SIDE;
  else if (tiltDeg < 15)    o = O_FLAT;
  else if (fabs(pitchDeg) >= fabs(rollDeg)) o = pitchDeg > 0 ? O_NOSE_UP : O_NOSE_DOWN;
  else                      o = rollDeg > 0 ? O_TILT_RIGHT : O_TILT_LEFT;

  bool crash = millis() < crashUntilMs;
  int level;
  const char* type;
  if (o == O_FLIPPED)                    { level = 2; type = "flipped"; }
  else if (crash)                        { level = 2; type = "crash"; }
  else if (tiltDeg >= TILT_DANGER_DEG)   { level = 2; type = "danger"; }
  else if (tiltDeg >= TILT_WARN_DEG || (alertLevel >= 1 && tiltDeg >= TILT_CLEAR_DEG)) { level = 1; type = "tilt"; }
  else                                   { level = 0; type = "ok"; }

  // ระดับ 2 (ล็อกมอเตอร์) ต้องเห็นค้าง ≥ 300 ms: คว่ำ/เอียงจริงค้างนานกว่านั้นเสมอ ส่วนค่าเพี้ยนชั่วขณะไม่ค้าง
  if (level == 2) {
    if (!dangerSinceMs) dangerSinceMs = millis();
    uint32_t hold = fabs(appliedV) > 0.05f || turnActive ? DANGER_HOLD_MOVING_MS : DANGER_HOLD_MS;
    if (alertLevel < 2 && millis() - dangerSinceMs < hold) { level = 1; type = "tilt"; }
  } else {
    dangerSinceMs = 0;
  }

  if (level != alertLevel || strcmp(type, alertType) != 0) {
    if (level > alertLevel) horn(level == 2 ? 800 : 120);  // แจ้งเตือนผู้ใช้ด้วยแตรตอนอาการแย่ลง
    alertLevel = level;
    alertType = type;
    alertDirty = true;
    Serial.printf("ALERT %d %s orient=%s tilt=%.0f pitch=%.0f roll=%.0f\n",
                  level, type, ORIENT_NAME[o], tiltDeg, pitchDeg, rollDeg);
  }
  if (o != orient) { orient = o; alertDirty = true; }
}

bool mpuRead() {
  if (!mpuReadRaw()) { mpuErrN++; return false; }        // gyro ค่าเก่าใช้ต่อได้ไม่เกิน 60 ms (gyroValid)
  // ทดสอบ 1 ธ.ค.: ตอนมอเตอร์หมุน accel บางเฟรมอ่านได้ ~0 g ทุกแกน แต่ gyro ในเฟรมเดียวกันปกติ
  // → accel เสีย: ไม่อัปเดตท่าทาง/ชน แต่ยังใช้ gyro (ไม่งั้น heading นับมุมขาด รถเบี้ยว)
  float g = sqrtf(axG * axG + ayG * ayG + azG * azG);
  bool accelOk = g > 0.3f && g < 4.0f;
  if (!accelOk) mpuErrZero++;
  if (fabs(gzRaw) > 450.0f) { mpuErrN++; return false; }  // gyro เพี้ยน (รถคันนี้หมุนไม่ถึง 150 dps)
  // ทดสอบ 2 ธ.ค.: ระหว่างหมุนเร็ว (กลับรถ/โค้ง) accel อ่าน roll ค้าง ~60° ทั้งที่รถอยู่บนพื้น → เคยล็อกมอเตอร์กลางท่า
  // หมุนบนพื้นราบไม่ทำให้รถเอียง → ช่วงหมุนเร็วใช้ท่าทางล่าสุดก่อนหมุน ไม่อัปเดตจาก accel
  bool spinningFast = fabs(gzRaw - gzBias) > 25.0f;    // โค้งเลข 8 หมุน 50–100 dps ก็ต้องนับ
  if (accelOk && !spinningFast) {
    // ทดสอบ 2 ธ.ค.: ตอนหมุนเร็ว accel มีเฟรมกระชากเดี่ยวๆ → เคยนับเป็นชน ล็อกมอเตอร์กลางท่า
    crashFrames = fabs(g - 1.0f) > 1.5f ? (crashFrames < 255 ? crashFrames + 1 : 255) : 0;
    if (crashFrames >= 3) crashUntilMs = millis() + 1000;
    const float a = 0.05f;                               // low-pass ~200 ms (0.15 ไวไป แรงสั่นตอนหมุนทำให้ tilt เพี้ยน 60°)
    axF += a * (axG - axF); ayF += a * (ayG - ayF); azF += a * (azG - azF);
  }
  if (spinningFast) crashFrames = 0;
  gyroTurn = yawSign * (gzRaw - gzBias);
  uint32_t nowUs = micros();
  float dt = lastGyroUs ? (nowUs - lastGyroUs) / 1e6f : 0;
  lastGyroUs = nowUs;
  if (dt > 0.1f) dt = 0;
  heading += gyroTurn * dt;
  mpuGoodMs = millis();
  return true;
}

// ---------- NVS ----------
void loadCalibration() {
  if (!prefs.begin("cal", true)) return;     // ยังไม่เคย calibrate
  calibrated   = prefs.getBool("ok", false);
  yawSign      = prefs.getFloat("ys", 1);
  turnPerSteer = prefs.getFloat("tps", 100);
  steerOffset  = prefs.getFloat("off", 0);
  prefs.getBytes("spd", speedTable, sizeof(speedTable));
  fwdAxis      = prefs.getInt("fax", 0);
  fwdSign      = prefs.getFloat("fsg", 1);
  prefs.end();
  Serial.printf("calibration: %s  offset=%.3f  spd=%.0f/%.0f/%.0f cm/s\n",
                calibrated ? "loaded" : "none", steerOffset, speedTable[0], speedTable[1], speedTable[2]);
}

void saveCalibration() {
  prefs.begin("cal", false);
  prefs.putBool("ok", calibrated);
  prefs.putFloat("ys", yawSign);
  prefs.putFloat("tps", turnPerSteer);
  prefs.putFloat("off", steerOffset);
  prefs.putBytes("spd", speedTable, sizeof(speedTable));
  prefs.putInt("fax", fwdAxis);
  prefs.putFloat("fsg", fwdSign);
  prefs.end();
}

float speedEstimate(float v) {           // cm/s จากตาราง calibrate
  float a = fabs(v);
  if (!calibrated || a < 0.05f) return 0;
  float s;
  if (a <= CAL_V[0]) s = speedTable[0] * a / CAL_V[0];
  else if (a <= CAL_V[1]) s = speedTable[0] + (a - CAL_V[0]) / (CAL_V[1] - CAL_V[0]) * (speedTable[1] - speedTable[0]);
  else s = speedTable[1] + (a - CAL_V[1]) / (CAL_V[2] - CAL_V[1]) * (speedTable[2] - speedTable[1]);
  return v < 0 ? -s : s;
}

// ---------- MQTT ----------
void publishStatus() {
  if (!netWritable()) { statusDirty = true; return; }   // ส่งทีหลัง (ไม่รอ)
  statusDirty = false;
  char buf[192];
  snprintf(buf, sizeof(buf), "{\"state\":\"online\",\"brake\":%d,\"cal\":%d,\"paused\":%d,\"mode\":\"%s\",\"man\":\"%s\"}",
           braking, calibrated, carPaused() ? 1 : 0, mode.c_str(), manStatus.c_str());
  mqtt.publish("car/status", buf, true);
}

void publishAlert() {
  if (!netWritable()) return;                          // alertDirty ยังค้าง → ส่งรอบหน้า
  char buf[160];
  snprintf(buf, sizeof(buf),
    "{\"level\":%d,\"type\":\"%s\",\"orient\":\"%s\",\"tilt\":%.1f,\"pitch\":%.1f,\"roll\":%.1f}",
    alertLevel, alertType, ORIENT_NAME[orient], tiltDeg, pitchDeg, rollDeg);
  if (mqtt.publish("car/alert", buf, true)) alertDirty = false;
}

void startScan() {
  scanActive = true;
  scanAngle = SCAN_MIN;
  servoWrite(scanAngle);
  lastScanMs = millis();
  stopMotors();
}

void onMessage(char* topic, byte* payload, unsigned int len) {
  JsonDocument doc;
  bool bad = deserializeJson(doc, payload, len) != DeserializationError::Ok;

  if (!strcmp(topic, "car/horn")) {                 // payload ว่างหรือไม่ใช่ JSON ก็บีบแตร 300 ms
    horn(bad ? 300 : (uint32_t)(doc["ms"] | 300));
    return;
  }
  if (bad) return;

  if (!strcmp(topic, "car/limit")) {
    bool wasPaused = carPaused();
    speedLimit = constrain(doc["scale"] | 1.0f, 0.0f, 1.0f);
    Serial.printf("speed limit %.0f%%\n", speedLimit * 100);
    if (carPaused() != wasPaused) {
      statusDirty = true;                            // แจ้ง car/status "paused"
      if (carPaused()) {
        if (calibrating) calAbort = true;            // calibrate ที่กำลังหมุนล้อ → หยุด
        if (scanActive) { scanActive = false; servoWrite(90); }
      }
    }
    return;
  }

  if (!strcmp(topic, "car/calib")) {
    String run = doc["run"] | "full";
    if (run == "abort") { calAbort = true; return; }
    if (!calibrating) calRequest = run;             // ไปทำใน loop() (ห้ามทำใน callback)
    return;
  }

  // car/cmd
  String newMode = doc["mode"] | "stop";
  if (calibrating) {                                // ระหว่าง calibrate: สั่งขับ = ยกเลิก, stop เฉยๆ = ไม่สน
    if (newMode != "stop") calAbort = true;
    return;
  }
  cmdV     = doc["v"] | 0.0f;
  cmdSteer = doc["steer"] | 0.0f;
  cmdManName = (const char*)(doc["name"] | "");
  lastCmdMs = millis();

  uint32_t gap = lastCmdMs - netLastRxMs;
  if (netLastRxMs && gap < 5000) {                  // ไม่นับช่วงที่ไม่มีใครขับ
    if (gap > netGapMax) netGapMax = gap;
    if (gap > CMD_TIMEOUT_MS) netLate++;
  }
  netLastRxMs = lastCmdMs;
  netRxN++;
  netWdTripped = false;

  if (newMode == "scan" && mode != "scan" && !carPaused()) startScan();
  if (newMode != "scan" && scanActive && newMode != "stop") {
    scanActive = false;
    servoWrite(90);
  }
  mode = newMode;

  if (doc["seq"].is<long>()) {
    char ack[48];
    snprintf(ack, sizeof(ack), "{\"seq\":%ld}", (long)doc["seq"].as<long>());
    if (netWritable()) mqtt.publish("car/ack", ack); else txSkip++;
  }
}

IPAddress brokerIp;                                  // จำไว้หลังหาเจอครั้งแรก ต่อใหม่ได้เร็ว
// หา Pi: mDNS "pi.local" ใช้ได้ทุก hotspot (iPhone 172.20.10.x / Android 192.168.x / 10.x)
// ไม่รับ IP ของ Docker (172.17/172.18) ; ถ้า mDNS ไม่เจอ ใช้ BROKER_FALLBACK เฉพาะตอนอยู่บน iPhone hotspot
bool dockerIp(IPAddress ip) { return ip[0] == 172 && (ip[1] == 17 || ip[1] == 18); }
bool resolveBroker() {
  if (brokerIp != IPAddress(0, 0, 0, 0)) { mqtt.setServer(brokerIp, BROKER_PORT); return true; }
  IPAddress ip = MDNS.queryHost(BROKER_HOST, 2000);
  if (ip != IPAddress(0, 0, 0, 0) && !dockerIp(ip)) {
    Serial.printf("broker via mDNS: %s\n", ip.toString().c_str());
    brokerIp = ip;
    mqtt.setServer(ip, BROKER_PORT);
    return true;
  }
  IPAddress me = WiFi.localIP();
  if (me[0] == BROKER_FALLBACK[0] && me[1] == BROKER_FALLBACK[1] && me[2] == BROKER_FALLBACK[2]) {
    Serial.printf("mDNS failed, fallback %s\n", BROKER_FALLBACK.toString().c_str());
    mqtt.setServer(BROKER_FALLBACK, BROKER_PORT);
    return true;
  }
  Serial.println("mDNS failed, no broker on this network yet");
  return false;
}

bool wasConnected = false;
IPAddress lastLocalIp;
uint8_t mqttFails = 0;
void ensureConnected() {
  if (mqtt.connected()) { wasConnected = true; return; }
  if (wasConnected) {
    wasConnected = false;
    Serial.printf("MQTT lost state=%d wifi=%d rssi=%d dBm\n", mqtt.state(), WiFi.status(), WiFi.RSSI());
  }
  stopMotors();
  if (millis() - lastReconnectMs < 2000) return;
  lastReconnectMs = millis();
  if (WiFi.status() != WL_CONNECTED) { Serial.println("WiFi down"); return; }
  // เปลี่ยน hotspot (IP ตัวเองเปลี่ยน) หรือต่อไม่ติดหลายครั้ง → IP ของ Pi ที่จำไว้อาจเก่า หาใหม่
  if (WiFi.localIP() != lastLocalIp || mqttFails >= 3) {
    lastLocalIp = WiFi.localIP();
    brokerIp = IPAddress(0, 0, 0, 0);
    mqttFails = 0;
  }
  if (!resolveBroker()) return;
  if (mqtt.connect("esp32-car", "car/status", 1, true, "{\"state\":\"offline\"}")) {
    Serial.printf("MQTT connected (rssi %d dBm)\n", WiFi.RSSI());
    mqttFails = 0;
    mqtt.subscribe("car/cmd");
    mqtt.subscribe("car/horn");
    mqtt.subscribe("car/calib");
    mqtt.subscribe("car/limit");
    publishStatus();
    alertDirty = true;
  } else {
    Serial.printf("MQTT failed rc=%d (rssi %d dBm)\n", mqtt.state(), WiFi.RSSI());
    mqttFails++;
  }
}

void publishSensors() {
  if (!netWritable()) { txSkip++; return; }
  char buf[640];
  int crash = millis() < crashUntilMs ? 1 : 0;
  snprintf(buf, sizeof(buf),
    "{\"dist_cm\":%.1f,\"v\":%.2f,\"steer\":%.2f,\"brake\":%d,\"tilt\":%.1f,\"pitch\":%.1f,\"roll\":%.1f,"
    "\"orient\":\"%s\",\"alert\":%d,\"crash\":%d,\"yaw_dps\":%.1f,\"corr\":%.2f,\"spd_cms\":%.1f,"
    "\"horn\":%d,\"limit\":%.2f,\"mode\":\"%s\",\"hdg\":%.1f,"
    "\"mpu_err\":%lu,\"accel_bad\":%lu,\"spin_trips\":%lu,\"stall_stops\":%lu,\"tx_skip\":%lu,"
    "\"stall_at\":\"%u/%u/%u/%u/%u/%u/%u/%u/%u/%u\",\"rx_gap_ms\":%lu,\"wd_trips\":%lu,\"loop_max_ms\":%.1f,\"rssi\":%d}",
    distCm, cmdV, cmdSteer, braking, tiltDeg, pitchDeg, rollDeg,
    ORIENT_NAME[orient], alertLevel, crash, gyroTurn, steerCorr, speedEstimate(appliedV),
    hornOn, speedLimit, mode.c_str(), heading,
    (unsigned long)mpuErrN, (unsigned long)mpuErrZero, (unsigned long)spinTrips, (unsigned long)stallStops, (unsigned long)txSkip,
    stallAt[0], stallAt[1], stallAt[2], stallAt[3], stallAt[4], stallAt[5], stallAt[6], stallAt[7], stallAt[8], stallAt[9],
    (unsigned long)netGapMax, (unsigned long)netWdTrips, loopMaxUs / 1000.0f, (int)WiFi.RSSI());
  mqtt.publish("car/sensors", buf);
  netGapMax = 0; netRxN = 0; loopMaxUs = 0;
}

void publishScanPoint(int angle, float d) {
  char buf[96];
  snprintf(buf, sizeof(buf), "{\"scan_angle\":%d,\"dist_cm\":%.1f,\"mode\":\"scan\"}", angle, d);
  mqtt.publish("car/sensors", buf);
}

// ---------- calibration: steer (gyro) + speed (HC-SR04 + accel) ----------
struct CalStats {
  float sumTurn = 0; int n = 0;               // gyro (raw sign)
  float intX = 0, intY = 0;                   // ∫accel dt (g·s)
  float lx = 0, ly = 0; int ln = 0;           // accel เฉลี่ยช่วงออกตัว 250 ms
};

// log ขั้นตอน calibrate ทั้ง Serial และ MQTT car/log (ดูได้โดยไม่ต้องเสียบสาย)
void calLog(const char* fmt, ...) {
  char buf[160];
  va_list ap; va_start(ap, fmt); vsnprintf(buf, sizeof(buf), fmt, ap); va_end(ap);
  Serial.println(buf);
  if (mqtt.connected() && netWritable()) { mqtt.publish("car/log", buf); mqtt.loop(); }
}

// มุมหันของรถระหว่าง calibrate (องศา ทิศตาม gyro ดิบ) ใช้หมุนกลับให้หันหน้าเข้าผนังเหมือนเดิม
float    calYaw = 0;
uint32_t calYawUs = 0;
void calYawReset() { calYaw = 0; calYawUs = micros(); }
void calYawUpdate() {                       // เรียกหลัง mpuRead() สำเร็จ
  uint32_t nu = micros();
  float dt = (nu - calYawUs) / 1e6f;
  calYawUs = nu;
  if (dt > 0 && dt < 0.1f) calYaw += (gzRaw - gzBias) * dt;
}

// รอ ms โดยยังอ่าน MPU/MQTT ; forward = true จะหยุดเองถ้าเหลือระยะ < 30 cm
bool calWait(uint32_t ms, CalStats* st, bool forward) {
  uint32_t t0 = millis(), lastD = 0, lastUs = micros();
  int closeHits = 0;
  while (millis() - t0 < ms) {
    mqtt.loop();
    hornUpdate();
    if (!mqtt.connected()) calAbort = true;
    if (calAbort) { stopMotors(); return false; }
    bool fresh = mpuRead();
    if (fresh) calYawUpdate();
    if (fresh && st) {
      uint32_t nu = micros();
      float dt = (nu - lastUs) / 1e6f;
      lastUs = nu;
      float fx = axG - ax0, fy = ayG - ay0;
      st->sumTurn += gzRaw - gzBias; st->n++;
      st->intX += fx * dt; st->intY += fy * dt;
      if (millis() - t0 < 250) { st->lx += fx; st->ly += fy; st->ln++; }
    }
    if (forward && millis() - lastD >= 60) {
      lastD = millis();
      float d = readDistanceOnce();            // ตอนมอเตอร์หมุน HC-SR04 อ่านพลาดบ่อย → ต้องใกล้จริง 3 ครั้งติดถึงหยุด
      closeHits = d < 25 ? closeHits + 1 : 0;
      if (closeHits >= 3) return true;
    }
    delay(5);
  }
  return true;
}

// ถอยหลังช้าๆ จนระยะถึงผนัง >= target (หรือหมดเวลา) แล้วหยุด
bool calReverseTo(float target, uint32_t timeoutMs) {
  uint32_t t0 = millis(), lastD = 0;
  drive(-CAL_BACK_V, 0);
  while (millis() - t0 < timeoutMs) {
    mqtt.loop();
    hornUpdate();
    if (!mqtt.connected()) calAbort = true;
    if (calAbort) { stopMotors(); return false; }
    if (mpuRead()) calYawUpdate();
    if (millis() - lastD >= 60) {
      lastD = millis();
      float d = readDistanceOnce();
      if (d < 900 && d >= target - 2) break;
    }
    delay(5);
  }
  stopMotors();
  return true;
}

// หมุนอยู่กับที่จน calYaw ≈ target ; steer + ทำให้ gyro ดิบหมุนทาง yawSign
bool calFaceTo(float target) {
  for (int pass = 0; pass < 5; pass++) {
    float err = calYaw - target;
    if (fabs(err) < 4.0f) return true;
    float dir = (err > 0 ? -1.0f : 1.0f) * yawSign;
    drive(0, dir * (fabs(err) > 20 ? 0.45f : 0.3f), false);
    uint32_t t0 = millis();
    while (millis() - t0 < 1500) {
      mqtt.loop();
      hornUpdate();
      if (!mqtt.connected()) calAbort = true;
      if (calAbort) { stopMotors(); return false; }
      if (mpuRead()) calYawUpdate();
      if ((calYaw - target) * (err > 0 ? 1 : -1) <= 3.0f) break;   // หยุดก่อนถึง 3° เผื่อรถไหลต่อ
      delay(5);
    }
    stopMotors();
    if (!calWait(250, nullptr, false)) return false;               // รอนิ่ง แล้วเช็คใหม่ เผื่อหมุนเลย
  }
  calLog("CAL face: %.1f deg off target %.1f", calYaw - target, target);
  return true;
}

bool calFaceBack() { return calFaceTo(0); }

// หาผนัง: วัดที่มุมเดิมก่อน ถ้าไม่เห็นค่อยส่าย ±6/12/18° ; เจอแล้วตั้งมุมนั้นเป็น 0 ใหม่
float calFindWall() {
  const float offs[] = {0, 6, -6, 12, -12, 18, -18};
  for (float off : offs) {
    if (off != 0 && !calFaceTo(off)) return 999;
    float d = distStable();
    calLog("CAL find wall: yaw %.1f -> %.1f cm", calYaw, d);
    if (d >= CAL_MIN_CM && d <= CAL_MAX_CM) { calYaw -= off; return d; }
  }
  calFaceTo(0);
  return 999;
}

void publishCalResult(bool ok, const char* err, float driftDps, float acc10, float spdAcc10) {
  char buf[420];
  snprintf(buf, sizeof(buf),
    "{\"ok\":%d,\"err\":\"%s\",\"yaw_sign\":%.0f,\"turn_dps_per_steer\":%.1f,\"drift_dps\":%.1f,"
    "\"steer_offset\":%.3f,\"spd_v04\":%.1f,\"spd_v07\":%.1f,\"spd_v10\":%.1f,"
    "\"acc_v10_g\":%.3f,\"spd_acc_v10\":%.1f,\"fwd_axis\":\"%s%s\",\"gyro_bias\":%.2f}",
    ok, err, yawSign, turnPerSteer, driftDps, steerOffset,
    speedTable[0], speedTable[1], speedTable[2], acc10, spdAcc10,
    fwdSign > 0 ? "+" : "-", fwdAxis == 0 ? "x" : "y", gzBias);
  Serial.println(buf);
  if (mqtt.connected()) mqtt.publish("car/calib_result", buf, true);
}

void runCalibration() {
  bool ok = true;
  const char* err = "";
  float driftDps = 0;
  float lx[3] = {0}, ly[3] = {0}, ix[3] = {0}, iy[3] = {0};

  if (!mpuOk) { publishCalResult(false, "mpu not found", 0, 0, 0); return; }
  calibrating = true; calAbort = false;
  scanActive = false; servoWrite(90); stopMotors();
  Serial.println("CAL start: หันหน้ารถเข้าผนัง 60-190 cm, ด้านหลังว่าง 60 cm");
  horn(80);
  ok = calWait(800, nullptr, false);
  if (ok) calibrateGyroBias();
  calYawReset();

  // 1) หมุนอยู่กับที่: หาทิศของ gyro + deg/s ต่อ steer
  if (ok) {
    CalStats st;
    drive(0, 0.5f, false); ok = calWait(600, &st, false); stopMotors();   // สองล้อสวนกัน = โมเดลเดียวกับตอนวิ่ง
    float spin = st.n ? st.sumTurn / st.n : 0;
    if (ok) ok = calWait(300, nullptr, false);
    if (ok && fabs(spin) < 10) { ok = false; err = "spin too small (wheels? MPU? MIN/MAX_PWM?)"; }
    if (ok) { yawSign = spin > 0 ? 1 : -1; turnPerSteer = fabs(spin) / 0.5f; }
    calLog("CAL spin: %.1f dps at steer 0.5 -> yawSign %.0f, %.1f dps/steer", spin, yawSign, turnPerSteer);
    if (ok) { drive(0, -0.5f, false); ok = calWait(600, nullptr, false); stopMotors(); }
    if (ok) ok = calWait(400, nullptr, false);
    if (ok) calLog("CAL after spins: yaw %.1f deg, facing back", calYaw);
    if (ok) ok = calFaceBack();                               // ล้อสองข้างแรงไม่เท่ากัน → หมุนกลับไม่ตรงเดิม
  }

  // 2) วิ่งตรง 3 ความเร็ว: gyro วัดว่าเบี้ยวกี่ deg/s (ต้องได้เสมอ) + HC-SR04 วัด cm/s (ถ้าเห็นผนังและค่านิ่ง)
  //    ทดสอบ 1 ธ.ค.: HC-SR04 อ่านพลาดตอนมอเตอร์หมุน จึงไม่ให้ค่าระยะทำให้ calibrate ทั้งหมดไม่ผ่าน
  float driftSum = 0; int driftN = 0, spdOk = 0;
  for (int i = 0; i < 3 && ok; i++) {
    float d0 = calFindWall();
    bool haveWall = d0 >= CAL_MIN_CM && d0 <= CAL_MAX_CM;
    CalStats st;
    uint32_t t0 = millis();
    drive(CAL_V[i], 0);
    ok = calWait(600, &st, haveWall);
    uint32_t dt = millis() - t0;
    stopMotors();
    if (!ok) break;
    driftSum += st.sumTurn; driftN += st.n;
    lx[i] = st.ln ? st.lx / st.ln : 0; ly[i] = st.ln ? st.ly / st.ln : 0;
    ix[i] = st.intX; iy[i] = st.intY;
    ok = calWait(300, nullptr, false);                        // รอรถนิ่งก่อนวัด
    float d1 = (ok && haveWall) ? distStable() : 999;
    float moved = d0 - d1, spd = dt ? moved / (dt / 1000.0f) : 0;
    bool good = haveWall && d1 < 900 && moved >= 1 && spd < 150;
    speedTable[i] = good ? spd : 0;
    if (good) spdOk++;
    calLog("CAL v=%.1f d0=%.1f d1=%.1f dt=%lu -> %s %.1f cm/s, turn %.1f dps", CAL_V[i], d0, d1,
           (unsigned long)dt, good ? "speed" : "speed ?", spd, st.n ? st.sumTurn / st.n : 0);
    if (ok) ok = calReverseTo(haveWall ? d0 : 999, haveWall ? 2500 : (uint32_t)(dt * CAL_V[i] / CAL_BACK_V));
    if (ok) ok = calFaceBack();                               // วิ่งเบี้ยวมา → หันกลับเข้าผนัง
    if (ok) ok = calWait(400, nullptr, false);
  }
  if (ok && driftN == 0) { ok = false; err = "no gyro data while driving"; }
  if (ok && spdOk < 3) err = "ok, speed partly unknown (HC-SR04 noisy while motors run)";

  float acc10 = 0, spdAcc10 = 0;
  if (ok) {
    driftDps = driftN ? yawSign * driftSum / driftN : 0;           // + = เบี้ยวไปทาง steer +
    steerOffset = constrain(-driftDps / turnPerSteer, -0.3f, 0.3f);
    float sx = ix[0] + ix[1] + ix[2], sy = iy[0] + iy[1] + iy[2];  // รวม 3 รอบ ลด noise
    fwdAxis = fabs(sx) >= fabs(sy) ? 0 : 1;                        // แกนที่ความเร็วสะสมมากสุด = หน้ารถ
    float s = fwdAxis == 0 ? sx : sy;
    fwdSign = s >= 0 ? 1 : -1;
    calLog("CAL fwd axis: sum x=%.3f y=%.3f g*s -> %s%s", sx, sy, fwdSign > 0 ? "+" : "-", fwdAxis == 0 ? "x" : "y");
    acc10    = (fwdAxis == 0 ? lx[2] : ly[2]) * fwdSign;
    spdAcc10 = (fwdAxis == 0 ? ix[2] : iy[2]) * fwdSign * 981.0f;  // g·s → cm/s
    calibrated = true;
    saveCalibration();
  } else if (calAbort && !*err) {
    err = "aborted";
  }

  stopMotors();
  calibrating = false; calAbort = false;
  mode = "stop"; lastCmdMs = millis(); holding = false; refValid = false;
  publishCalResult(ok, err, driftDps, acc10, spdAcc10);
  if (mqtt.connected()) publishStatus();
  horn(ok ? 80 : 700);
}

// ทดสอบล้อทีละข้างด้วย duty ตรงๆ (ไม่ผ่าน MIN/MAX/TRIM): หมุนล้อเดียว อีกล้อเบรก แล้วดู gyro ว่ารถหมุนกี่ dps
// ใช้หา duty ที่ล้อเริ่มหมุน (ตั้ง MIN_PWM) และอัตราส่วนแรงซ้าย/ขวา (ตั้ง TRIM)
void wheelDuty(int side, int duty) {        // side 0 = ซ้าย, 1 = ขวา ; เดินหน้า
  int in1 = side == 0 ? PIN_IN1 : PIN_IN3, in2 = side == 0 ? PIN_IN2 : PIN_IN4;
  int en = side == 0 ? PIN_ENA : PIN_ENB, ch = side == 0 ? CH_LEFT : CH_RIGHT;
  bool inv = side == 0 ? INVERT_LEFT : INVERT_RIGHT;
  digitalWrite(in1, inv ? LOW : HIGH); digitalWrite(in2, inv ? HIGH : LOW);
  pwmWrite(en, ch, duty);
}

void runWheelTest() {
  if (!mpuOk) { calLog("WHEEL: mpu not found"); return; }
  calibrating = true; calAbort = false;
  scanActive = false; servoWrite(90); stopMotors();
  horn(80);
  calWait(600, nullptr, false);
  const int D[4] = {100, 150, 200, 255};
  for (int i = 0; i < 4 && !calAbort; i++) {
    float rate[2] = {0, 0};
    for (int side = 0; side < 2 && !calAbort; side++) {
      CalStats st;
      stopMotors();
      wheelDuty(side, D[i]);
      calWait(150, nullptr, false);                               // ข้ามช่วงออกตัว
      if (!calWait(600, &st, false)) break;
      stopMotors();
      rate[side] = st.n ? fabs(st.sumTurn / st.n) : 0;
      calLog("WHEEL %s duty=%d -> %.1f dps", side == 0 ? "left " : "right", D[i], rate[side]);
      calWait(400, nullptr, false);
    }
    if (rate[1] > 0.5f) calLog("WHEEL duty=%d left/right = %.2f", D[i], rate[0] / rate[1]);
  }
  stopMotors();
  calibrating = false; calAbort = false;
  mode = "stop"; lastCmdMs = millis(); holding = false; refValid = false;
  horn(80);
}

void handleCalRequest() {
  String r = calRequest;
  calRequest = "";
  if (carPaused() && r != "gyro" && r != "reset") {      // ต้องหมุนล้อ → ไม่ทำตอนหยุดชั่วคราว
    publishCalResult(false, "paused (encoder button)", 0, 0, 0);
    return;
  }
  if (r == "wheels") {
    runWheelTest();
  } else if (r == "gyro") {
    stopMotors();
    calibrateGyroBias();
    publishCalResult(true, "gyro only", 0, 0, 0);
  } else if (r == "reset") {
    calibrated = false; yawSign = 1; steerOffset = 0; fwdAxis = 0; fwdSign = 1;
    for (float& s : speedTable) s = 0;
    prefs.begin("cal", false); prefs.clear(); prefs.end();
    publishCalResult(true, "reset", 0, 0, 0);
    publishStatus();
  } else {
    runCalibration();
  }
}

// ---------- setup / loop ----------
void setupHardware() {
  pinMode(PIN_IN1, OUTPUT); pinMode(PIN_IN2, OUTPUT);
  pinMode(PIN_IN3, OUTPUT); pinMode(PIN_IN4, OUTPUT);
  pinMode(PIN_TRIG, OUTPUT); pinMode(PIN_ECHO, INPUT);
  Serial.println("  a pins ok");
  pwmSetup(PIN_ENA, CH_LEFT, 1000, 8);
  pwmSetup(PIN_ENB, CH_RIGHT, 1000, 8);
  Serial.println("  b motor pwm ok");
  pwmSetup(PIN_SERVO, CH_SERVO, 50, SERVO_RES);
  servoWrite(90);
  Serial.println("  c servo ok");
#if BUZZER_PASSIVE
  pwmSetup(PIN_BUZZER, CH_BUZZER, 2700, 8);
  pwmWrite(PIN_BUZZER, CH_BUZZER, 0);
#else
  pinMode(PIN_BUZZER, OUTPUT);
  digitalWrite(PIN_BUZZER, LOW);
#endif
  hornSet(true); delay(60); hornSet(false);          // ปี๊บสั้นตอนบูต
  Serial.println("  d buzzer ok");
  stopMotors();
}

void motorTestLoop() {
  Serial.println("forward");  drive(0.6, 0);    delay(1000);
  Serial.println("stop");     stopMotors();     delay(500);
  Serial.println("back");     drive(-0.6, 0);   delay(1000);
  Serial.println("stop");     stopMotors();     delay(500);
  Serial.println("spin left");  drive(0, -0.6); delay(800);
  Serial.println("spin right"); drive(0, 0.6);  delay(800);
  stopMotors(); delay(3000);
}

// ---- Maneuvers: กลับรถ 180° / สี่เหลี่ยม / เลข 8 ------------------------------------------------
// รถทำเองด้วย gyro (มุมแม่นกว่าสั่งทีละจังหวะผ่าน WiFi) ตราบที่ยังได้ car/cmd mode "maneuver" ต่อเนื่อง
// เบรกอัตโนมัติ, ล็อกเมื่อเอียง, gyro หาย, cmd หาย > 3 s หรือ mode เปลี่ยน → หยุดทันที
enum SegType : uint8_t { SEG_TURN, SEG_STRAIGHT, SEG_ARC };
struct Seg { SegType t; float a; };      // TURN: องศา (+ = ทาง steer +), STRAIGHT: ms, ARC: องศาบนโค้ง
const Seg MAN_UTURN[]  = {{SEG_TURN, -180}};
const Seg MAN_SQUARE[] = {{SEG_STRAIGHT, 1500}, {SEG_TURN, 90}, {SEG_STRAIGHT, 1500}, {SEG_TURN, 90},
                          {SEG_STRAIGHT, 1500}, {SEG_TURN, 90}, {SEG_STRAIGHT, 1500}, {SEG_TURN, 90}};
const Seg MAN_EIGHT[]  = {{SEG_ARC, 360}, {SEG_ARC, -360}};
const float    MAN_V          = 0.35f;   // ความเร็วช่วงวิ่งตรง/โค้ง
const float    MAN_ARC_DPS    = 70.0f;   // เลข 8: อัตราหมุนบนโค้ง → รัศมี ~25–30 cm
const float    MAN_TURN_FAST  = 0.45f;   // หมุนอยู่กับที่ "ความเร็วปกติ" (สองล้อสวนกัน)
const float    MAN_TURN_SLOW  = 0.30f;   // ใกล้ถึงมุมแล้วลดแรง กันเลย
const float    MAN_TURN_TOL   = 2.0f;    // deg (เดิม 5 → มุมสี่เหลี่ยมเพี้ยนได้ ±5° ต่อมุม)
const float    MAN_STOP_LEAD_S = 0.12f;  // เบรกก่อนถึงมุม = อัตราหมุนตอนนั้น × 0.12 s (วัดได้: 120 dps เลย ~15°)
const float    MAN_BRAKE_CM   = 30.0f;   // ระหว่างทำท่า (วิ่งช้า โค้งกวาดผ่านผนังบ่อย) เบรกที่ 30 cm
const uint32_t MAN_SEG_TIMEOUT_MS = 8000, MAN_TIMEOUT_MS = 45000, MAN_PAUSE_MAX_MS = 3000;

const Seg* manSegs = nullptr;
uint8_t  manN = 0, manIdx = 0;
String   manName = "";
bool     manActive = false, manSession = false;
float    manSegRef = 0, manArcRef = 0;
uint32_t manStartMs = 0, manSegMs = 0, manSettleMs = 0, manPausedAt = 0, manPrevUs = 0;

void maneuverEnd(const char* outcome) {
  manActive = false;
  manStatus = String(outcome) + ":" + manName;
  statusDirty = true;
  calLog("MAN %s", manStatus.c_str());
}

bool maneuverStart(const String& name, uint32_t now) {
  if (name == "uturn")       { manSegs = MAN_UTURN;  manN = sizeof(MAN_UTURN) / sizeof(Seg); }
  else if (name == "square") { manSegs = MAN_SQUARE; manN = sizeof(MAN_SQUARE) / sizeof(Seg); }
  else if (name == "eight")  { manSegs = MAN_EIGHT;  manN = sizeof(MAN_EIGHT) / sizeof(Seg); }
  else return false;
  manName = name; manIdx = 0; manActive = true; manSession = true;
  manSegRef = heading; manArcRef = 0;
  manStartMs = manSegMs = now; manSettleMs = 0; manPausedAt = 0; manPrevUs = 0;
  manStatus = "running:" + name;
  statusDirty = true;
  calLog("MAN start %s", name.c_str());
  return true;
}

void maneuverNext(float newRef, uint32_t now) {
  manIdx++; manSegRef = newRef; manArcRef = 0; manSegMs = now; manSettleMs = 0;
}

// คืน v / steer / สองล้อสวนกัน สำหรับรอบนี้ ; false = จบหรือยกเลิกแล้ว (หยุด)
bool maneuverStep(uint32_t now, bool gyroOk, float& v, float& st, bool& both) {
  v = 0; st = 0; both = false;
  if (!manActive) return false;
  if (!gyroOk)                               { maneuverEnd("aborted"); return false; }
  if (now - manStartMs > MAN_TIMEOUT_MS)     { maneuverEnd("timeout"); return false; }
  if (manIdx >= manN)                        { maneuverEnd("done");    return false; }
  if (now - manSegMs > MAN_SEG_TIMEOUT_MS)   { maneuverEnd("timeout"); return false; }
  const Seg& sg = manSegs[manIdx];
  float tps = constrain(turnPerSteer, 60.0f, 400.0f);
  uint32_t nowUs = micros();
  float dt = manPrevUs ? (nowUs - manPrevUs) / 1e6f : 0;
  manPrevUs = nowUs;
  if (dt > 0.1f) dt = 0;

  if (sg.t == SEG_TURN) {                    // หมุนอยู่กับที่ไปมุมเป้า เบรกล่วงหน้า แล้วนิ่ง 200 ms
    float target = manSegRef + sg.a;
    float err = heading - target;             // + = เลยไปทาง steer +
    bool toward = (err < 0 && gyroTurn > 0) || (err > 0 && gyroTurn < 0);
    float remaining = fabs(err) - (toward ? fabs(gyroTurn) * MAN_STOP_LEAD_S : 0);
    // หมุนวนแก้ไม่จบนาน > 3 s แต่ใกล้แล้ว (±5°) → รับ (กันแกว่งไปมาไม่สิ้นสุด)
    float tol = now - manSegMs > 3000 ? 5.0f : MAN_TURN_TOL;
    if (remaining > tol) {
      manSettleMs = 0;
      if (fabs(gyroTurn) < 5.0f) {                     // ยังไม่หมุน (แบตอ่อน) → เพิ่มแรงทีละนิด
        if (now - pivotBoostMs >= 150) { pivotBoost = min(pivotBoost + 0.05f, 0.30f); pivotBoostMs = now; }
      } else {
        pivotBoostMs = now;
      }
      float eff = (fabs(err) > 30 ? MAN_TURN_FAST : MAN_TURN_SLOW) + pivotBoost;
      st = err < 0 ? eff : -eff;
      both = true;
    } else if (fabs(err) <= tol && fabs(gyroTurn) < 8) {
      if (!manSettleMs) manSettleMs = now;
      if (now - manSettleMs >= 200) maneuverNext(target, now);
    } else {
      manSettleMs = 0;                        // เบรกรอให้หยุดหมุนก่อน แล้วค่อยดูว่าต้องแก้อีกไหม
    }
  } else if (sg.t == SEG_STRAIGHT) {         // วิ่งตรงตามทิศของด้าน (heading hold)
    v = MAN_V;
    float err = heading - manSegRef;
    float lim = HH_MAX_FRAC * v;
    st = constrain(-(HH_KP * gyroTurn + HH_KI * err) / tps, -lim, lim);
    if (now - manSegMs >= (uint32_t)sg.a) maneuverNext(manSegRef, now);
  } else {                                    // SEG_ARC: วิ่งโค้งด้วยอัตราหมุนคงที่จนครบมุม
    v = MAN_V;
    float rate = sg.a > 0 ? MAN_ARC_DPS : -MAN_ARC_DPS;
    manArcRef += rate * dt;
    if (fabs(manArcRef) > fabs(sg.a)) manArcRef = sg.a;
    float err = constrain(heading - (manSegRef + manArcRef), -15.0f, 15.0f);
    st = constrain((rate - HH_KP * (gyroTurn - rate) - HH_KI * err) / tps, -v, v);
    if ((heading - manSegRef) * (sg.a > 0 ? 1 : -1) >= fabs(sg.a) - 4) maneuverNext(manSegRef + sg.a, now);
  }
  v *= speedLimit;                            // rotary encoder บน Pi
  if (speedLimit < 0.05f) { v = 0; st = 0; }  // กดปุ่ม encoder = หยุดชั่วคราว
  return true;
}

// ---- Safety task: แยกจาก loop() ------------------------------------------------------------
// WiFiClient::write() ของ ESP32 core ค้างได้ถึง 10 s ตอน hotspot ค้าง (ทดสอบ 1 ธ.ค.: loop ค้าง 0.9 s และ 9.7 s
// ระหว่างรถวิ่ง → มอเตอร์หมุนตามคำสั่งเดิม ไม่มี watchdog/เบรก → ชนผนัง, หมุน 180°)
// task นี้ไม่แตะ network: ถ้า loop() ไม่เดินเกิน 150 ms → เบรกมอเตอร์ทันที
void safetyTask(void*) {
  bool stalled = false;
  for (;;) {
    uint32_t beat = loopBeatMs;
    if (beat && !calibrating && millis() - beat > 150) {
      if (!stalled) { stalled = true; stallStops++; uint8_t st = loopStage; if (st < 10) stallAt[st]++; }
      digitalWrite(PIN_IN1, HIGH); digitalWrite(PIN_IN2, HIGH); pwmWrite(PIN_ENA, CH_LEFT, 255);
      digitalWrite(PIN_IN3, HIGH); digitalWrite(PIN_IN4, HIGH); pwmWrite(PIN_ENB, CH_RIGHT, 255);
    } else {
      stalled = false;
    }
    vTaskDelay(pdMS_TO_TICKS(20));
  }
}

void setup() {
  Serial.begin(115200);
  delay(1000);
  Serial.println("1 boot");
  setupHardware();
  Serial.println("2 hardware ok");
  mpuInit();
  loadCalibration();
  Serial.println("3 mpu done");
#if MOTOR_TEST
  Serial.println("MOTOR_TEST mode");
  return;
#endif
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);   // modem sleep ทำให้ MQTT หลุดบ่อยบน hotspot
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("WiFi");
  while (WiFi.status() != WL_CONNECTED && millis() < 15000) { delay(300); Serial.print("."); }
  Serial.printf("\nIP: %s\n", WiFi.localIP().toString().c_str());
  MDNS.begin("gesture-car");
  // อัปเดต firmware ผ่าน WiFi: pio run -e ota -t upload  (รหัส iotcar)
  ArduinoOTA.setHostname("gesture-car");
  ArduinoOTA.setPassword("iotcar");
  ArduinoOTA.setMdnsEnabled(false);
  ArduinoOTA.onStart([]() { stopMotors(); });
  ArduinoOTA.begin();
  xTaskCreatePinnedToCore(safetyTask, "safety", 3072, nullptr, configMAX_PRIORITIES - 2, nullptr, 1);
  mqtt.setBufferSize(1024);
  mqtt.setKeepAlive(15);     // hotspot ของ iPhone หน่วง ping ตอนไม่มี traffic → 5 s หลุดบ่อย (ความปลอดภัยใช้ watchdog 300 ms แทน)
  mqtt.setSocketTimeout(3);   // connect ไม่ติดก็ไม่ค้าง loop 15 s
  mqtt.setCallback(onMessage);
  lastCmdMs = millis();
}

void loop() {
#if MOTOR_TEST
  motorTestLoop();
  return;
#endif
  loopBeatMs = millis();
  uint32_t nowUs = micros();
  if (loopPrevUs && nowUs - loopPrevUs > loopMaxUs) loopMaxUs = nowUs - loopPrevUs;
  loopPrevUs = nowUs;
  loopStage = 1; ArduinoOTA.handle();
  loopStage = 2; ensureConnected();
  loopStage = 3; mqtt.loop();
  // network ค้างแล้วกลับมา: คำสั่งเก่าค้างในคิวเป็นชุด → อ่านให้หมดก่อน ใช้คำสั่งล่าสุด (ไม่ไล่ทำของเก่าทีละอัน)
  for (int i = 0; i < 40 && net.available() > 0; i++) mqtt.loop();
  loopStage = 0;
  if (statusDirty && mqtt.connected()) publishStatus();
  hornUpdate();
  if (calRequest.length()) { handleCalRequest(); return; }
  uint32_t now = millis();

  if (now - lastMpuMs >= 10) {                       // 100 Hz สำหรับ heading hold + ท่าทางรถ
    lastMpuMs = now;
    loopStage = 4; if (mpuRead()) updateOrientation();
  }
  loopStage = 5; if (alertDirty && mpuOk && mqtt.connected()) publishAlert();

  if (!scanActive && now - lastDistMs >= 60) {
    lastDistMs = now;
    loopStage = 6; updateDistance();
  }

  // โหมด scan
  if (scanActive) {
    stopMotors();
    if (now - lastScanMs >= SCAN_DWELL_MS) {
      float d = readDistanceOnce();
      if (mqtt.connected()) publishScanPoint(scanAngle, d);
      scanAngle += SCAN_STEP;
      if (scanAngle > SCAN_MAX) { scanActive = false; servoWrite(90); }
      else servoWrite(scanAngle);
      lastScanMs = now;
    }
    return;
  }

  // watchdog
  float v = cmdV, steer = cmdSteer * STEER_GAIN;
  bool steering = fabs(cmdSteer) >= 0.05f;           // ดูจากค่าที่สั่งมา ไม่ใช่ค่าหลังคูณ gain
  if (now - lastCmdMs > CMD_TIMEOUT_MS && mode != "stop" && fabs(cmdV) > 0.05f && !netWdTripped) {
    netWdTripped = true;                              // ถูกสั่งให้วิ่งแต่คำสั่งถัดไปมาไม่ทัน
    netWdTrips++;
  }
  if (now - lastCmdMs > CMD_TIMEOUT_MS || mode == "stop") { v = 0; steer = 0; steering = false; }
  if (mode == "reverse" && v > 0) v = -v;
  v *= speedLimit;                                    // rotary encoder บน Pi
  if (carPaused()) { v = 0; steer = 0; steering = false; }   // หยุดชั่วคราว: เลี้ยว/หมุนอยู่กับที่ก็ไม่ได้

  // รถเอียงหนัก/คว่ำ/ชน → ล็อกมอเตอร์จนกว่าจะกลับมาปกติ
  if (alertLevel >= 2) { v = 0; steer = 0; steering = false; }

  // gyro ต้องสดเท่านั้น ไม่งั้นปิด heading hold (วิ่งแบบ trim อย่างเดียว)
  // ลบแบบมีเครื่องหมาย: mpuRead() ในรอบนี้ตั้ง mpuGoodMs หลัง now ได้ 1–2 ms → unsigned จะ underflow เป็น "ไม่สด"
  bool gyroValid = mpuOk && (int32_t)(now - mpuGoodMs) < 60;

  // ท่าอัตโนมัติ (car/cmd mode "maneuver")
  bool inMan = false, manBoth = false;
  float manSteer = 0;
  if (mode == "maneuver" && (alertLevel >= 2 || carPaused())) {
    // ล็อกเพราะเอียง/หยุดชั่วคราว: จบท่า ไม่เริ่มใหม่จนกว่า controller เปลี่ยน mode (สั่งท่าใหม่)
    if (manActive) maneuverEnd(carPaused() ? "paused" : "aborted");
    else if (!manSession) { manName = cmdManName; maneuverEnd(carPaused() ? "paused" : "aborted"); }  // แจ้ง controller ให้เลิกรอ
    manSession = true;
  } else if (mode == "maneuver") {
    if (!manSession) maneuverStart(cmdManName, now);   // ครั้งเดียวต่อช่วงที่สั่ง maneuver ต่อเนื่อง
    if (manActive) {
      if ((int32_t)(now - lastCmdMs) > (int32_t)CMD_TIMEOUT_MS) {   // heartbeat หาย: หยุดรอ ไม่ทิ้งท่า
        if (!manPausedAt) manPausedAt = now;
        if (now - manPausedAt > MAN_PAUSE_MAX_MS) maneuverEnd("aborted");
        manPrevUs = 0;
      } else {
        if (manPausedAt) { manSegMs += now - manPausedAt; manStartMs += now - manPausedAt; manPausedAt = 0; }
        inMan = maneuverStep(now, gyroValid, v, manSteer, manBoth);
        steering = false;
      }
    }
  } else {
    if (manActive) maneuverEnd("aborted");
    manSession = false;
  }

  // auto-brake (เดินหน้าเท่านั้น) + แตรสั้นตอนเริ่มเบรก
  // ระยะเบรกตามความเร็ว: 30+80v → v=0.3: 54, v=0.5: 70, v=1: 110 cm (ขับจริงด้วย TUI v สูงถึง 1.0 ยังชน) ; เบรกแล้วต้องห่างเกินอีก 8 cm ถึงปล่อย (กันกระตุก)
  float brakeCm = (inMan ? MAN_BRAKE_CM : BRAKE_CM + 10.0f + 80.0f * fabs(v)) + (braking ? 8.0f : 0.0f);
  bool shouldBrake = (v > 0 && distCm < brakeCm);
  if (shouldBrake) v = 0;
  if (shouldBrake && inMan) { maneuverEnd("blocked"); inMan = false; manSteer = 0; manBoth = false; }
  if (shouldBrake != braking) {
    braking = shouldBrake;
    if (braking) horn(150);
    loopStage = 7; if (mqtt.connected()) publishStatus();
  }

  // heading hold: steer = 0 → ใช้ gyro ดึงให้วิ่งตรง
  bool straight = !inMan && HEADING_HOLD && calibrated && gyroValid && !steering && fabs(v) > 0.1f;
  bool turning  = !inMan && HEADING_HOLD && calibrated && gyroValid && steering;
  bool spinBoth = false;                              // เลี้ยวอยู่กับที่แบบคุมอัตรา: สองล้อสวนกัน (แรงพอที่ effort ต่ำ)
  if (!turning) turnActive = false;
  if (straight) {
    // เดินหน้า/ถอย/หยุด สลับกันโดยไม่เลี้ยว → ใช้ทิศเดิม รถกลับมาแนวเดิม ไม่เบี้ยวสะสมทีละรอบ
    if (!holding) {
      holding = true;
      if (!refValid || now - lastStraightMs > 5000) headingRef = heading;
      refValid = true;
    }
    lastStraightMs = now;
    float err = heading - headingRef;                 // + = หัวรถเบนไปทาง steer +
    float tps = constrain(turnPerSteer, 60.0f, 400.0f);
    float lim = HH_MAX_FRAC * fabs(v);
    steerCorr = constrain(-(HH_KP * gyroTurn + HH_KI * err) / tps, -lim, lim);
    if (fabs(err) > SPIN_GUARD_DEG) {                 // ไม่ควรเกิด: หยุดก่อน แล้วเริ่มทิศใหม่
      spinStopUntil = now + 1000;
      spinTrips++;
      calLog("SPIN GUARD: heading off %.0f deg while driving straight (v=%.2f) -> stop", err, v);
      refValid = false; holding = false; steerCorr = 0;
    }
  } else if (turning) {
    // เลี้ยวด้วยอัตราคงที่: เลื่อนทิศเป้าหมายไปทีละนิด (rate deg/s) แล้วให้ gyro ดึงหัวรถตาม
    holding = false;
    refValid = false;                                  // เลิกเลี้ยวแล้ววิ่งตรงจากทิศใหม่
    uint32_t nowUs = micros();
    if (!turnActive) { turnActive = true; headingRef = heading; turnPrevUs = nowUs; }
    float dt = (nowUs - turnPrevUs) / 1e6f;
    turnPrevUs = nowUs;
    if (dt > 0.1f) dt = 0;
    float rate = constrain(cmdSteer, -1.0f, 1.0f) * MAX_TURN_DPS;
    headingRef += rate * dt;
    float err = heading - headingRef;                 // − = หัวรถยังตามไม่ทัน (เลี้ยวขวา)
    float lead = fabs(v) > 0.1f ? 10.0f : 3.0f;       // ล้อตามไม่ทัน → ไม่สะสมเป้าหนีไปไกล
    if (err >  lead) { headingRef = heading - lead; err =  lead; }
    if (err < -lead) { headingRef = heading + lead; err = -lead; }
    float tps = constrain(turnPerSteer, 60.0f, 400.0f);
    steer = 0;                                        // ไม่ใช้ steer ดิบ ใช้ค่าที่คุมแล้วแทน
    if (fabs(v) > 0.1f) {
      float lim = HH_MAX_FRAC * fabs(v);
      steerCorr = constrain((rate - HH_KP * (gyroTurn - rate) - HH_KI * err) / tps, -lim, lim);
    } else {
      // เลี้ยวอยู่กับที่: หมุนเป็นจังหวะเมื่อหัวรถตามเป้าไม่ทันเกิน deadband
      // แบตอ่อนลง 0.30 อาจไม่พอให้ล้อหมุน (ทดสอบ 2 ธ.ค. 01:00) → ล้อยังไม่ขยับ เพิ่มแรงทีละ 0.05 ทุก 150 ms
      if (fabs(err) > PIVOT_DEADBAND) {
        if (fabs(gyroTurn) < 5.0f) {
          if (now - pivotBoostMs >= 150) { pivotBoost = min(pivotBoost + 0.05f, 0.30f); pivotBoostMs = now; }
        } else {
          pivotBoostMs = now;                          // หมุนแล้ว: คงแรงเดิมไว้ (ไม่ลด กันกระตุก)
        }
        float eff = PIVOT_EFFORT + pivotBoost;
        steerCorr = err < 0 ? eff : -eff;
      } else {
        steerCorr = 0;
        if (pivotBoost > 0 && now - pivotBoostMs >= 1000) pivotBoost = max(0.0f, pivotBoost - 0.05f);  // ค่อยๆ คืน
      }
      spinBoth = true;
    }
  } else {
    holding = false;
    steerCorr = 0;
    if (steering || alertLevel >= 2 || !gyroValid) refValid = false;   // เลี้ยวเอง/รถเอียง/gyro หาย → ทิศใหม่
  }
  if (inMan) { holding = false; refValid = false; steer = 0; steerCorr = manSteer; spinBoth = manBoth; }
  if (now < spinStopUntil) { v = 0; steer = 0; steerCorr = 0; }
  // รถเบี้ยวเพราะล้อไม่เท่ากัน: ถอยหลังจะเบี้ยวกลับทิศ → offset ต้องกลับเครื่องหมายด้วย
  float ff = (calibrated && fabs(v) > 0.05f) ? (v > 0 ? steerOffset : -steerOffset) : 0;
  float steerOut = steer + steerCorr + ff;

  appliedV = v;
  loopStage = 8; drive(v, steerOut, !spinBoth);

  if (mqtt.connected() && now - lastSensorsMs >= 200) {   // 5 Hz
    lastSensorsMs = now;
    loopStage = 9; publishSensors();
  }
  loopStage = 0;
}
