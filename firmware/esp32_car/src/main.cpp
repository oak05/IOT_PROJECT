// Gesture Car firmware — ESP32-S3-N16R8 (PlatformIO, Arduino framework)
// Topics:  sub car/cmd    {"seq":1,"mode":"drive|stop|reverse|scan","v":0.6,"steer":-0.3}
//          sub car/horn   {"ms":250}                 → บีบแตร (TMB12A05) ms มิลลิวินาที
//          sub car/calib  {"run":"full|gyro|reset|abort"}
//          sub car/limit  {"scale":0.5}  (retain)     → จำกัดความเร็ว 0–1 จาก rotary encoder บน Pi
//          pub car/ack    {"seq":1}
//          pub car/sensors (5 Hz)  {"dist_cm","v","steer","brake","tilt","pitch","roll","orient","alert",
//                                   "crash","yaw_dps","corr","spd_cms","horn","limit","mode"}
//          pub car/sensors (scan)  {"scan_angle":45,"dist_cm":80.1,"mode":"scan"}
//          pub car/alert  (retain) {"level":0|1|2,"type":"ok|tilt|danger|flipped|crash","orient",...}
//          pub car/status (retain) {"state":"online","brake":0,"cal":1}   Last Will = {"state":"offline"}
//          pub car/calib_result (retain)  ผล calibration (steer + speed)

#include <Arduino.h>
#include <WiFi.h>
#include <ESPmDNS.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <Wire.h>
#include <Preferences.h>

// ---------- config: แก้ตรงนี้ ----------
#include "secrets.h"                                  // WIFI_SSID / WIFI_PASS (ไม่อยู่ใน git)
const char* BROKER_HOST = "pi";                       // pi.local ผ่าน mDNS
IPAddress   BROKER_FALLBACK(172, 20, 10, 3);          // IP ของ Pi บน hotspot
const uint16_t BROKER_PORT = 1883;

#define MOTOR_TEST     0    // 1 = ทดสอบมอเตอร์อย่างเดียว ไม่ใช้ WiFi (ขั้น A4)
#define BUZZER_PASSIVE 0    // TMB12A05 = active buzzer = 0 ; ถ้าเงียบหรือดังแค่ "ติ๊ก" ลองเปลี่ยนเป็น 1

const int   MIN_PWM      = 10;     // duty ต่ำสุดที่ล้อเริ่มหมุน (0–255)
const int   MAX_PWM      = 20;     // duty สูงสุดที่ v = 1.0 (255 = เร็วสุด) ลดลงเพื่อให้รถช้า
const float STEER_GAIN   = 0.05;   // คูณ steer ที่สั่งมาทาง car/cmd (1.0 = เดิม) ยิ่งน้อยยิ่งเลี้ยวช้า
const bool  PIVOT_TURN   = true;   // เลี้ยวอยู่กับที่ (v≈0) หมุนล้อเดียว แทนสองล้อสวนกัน → ช้าลงครึ่งหนึ่ง
const float TRIM_LEFT    = 1.00;   // หลัง calibrate แล้วไม่ต้องจูนเอง (ใช้ steer_offset แทน)
const float TRIM_RIGHT   = 1.00;
const bool  INVERT_LEFT  = false;  // ล้อหมุนกลับทิศ → เปลี่ยนเป็น true แทนการสลับสาย
const bool  INVERT_RIGHT = false;
const float BRAKE_CM     = 20.0;   // auto-brake
const uint32_t CMD_TIMEOUT_MS = 300;  // watchdog
const int   SCAN_MIN = 15, SCAN_MAX = 165, SCAN_STEP = 15;
const uint32_t SCAN_DWELL_MS = 80;

const bool  HEADING_HOLD = true;   // ใช้ gyro ช่วยให้วิ่งตรงตอน steer = 0 (ทำงานหลัง calibrate เท่านั้น)
const float KP_YAW = 0.006f;       // steer ต่อ 1 deg/s ที่เบี้ยว
const float KI_YAW = 0.015f;       // steer ต่อ 1 deg ที่หัวรถเบนไป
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
float    axG = 0, ayG = 0, azG = 1, gzRaw = 0;   // g, deg/s
float    axF = 0, ayF = 0, azF = 1;              // accel กรองแล้ว (low-pass) ใช้หาท่าทางรถ
float    ax0 = 0, ay0 = 0;                       // accel ตอนนิ่ง (ลบแรงโน้มถ่วงจากความเอียง)
float    gzBias = 0;
float    gyroTurn = 0;                           // deg/s, + = หมุนไปทางเดียวกับ steer +
float    heading = 0;                            // deg (integrate)
uint32_t lastGyroUs = 0, lastMpuMs = 0;
float    tiltDeg = 0, pitchDeg = 0, rollDeg = 0;
uint32_t crashUntilMs = 0;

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
float    speedTable[3] = {0, 0, 0};   // cm/s ที่ v = 0.4 / 0.7 / 1.0
int      fwdAxis = 0;                 // 0 = X, 1 = Y ของ MPU ที่ชี้ไปหน้ารถ
float    fwdSign = 1;
volatile bool calibrating = false, calAbort = false;
String   calRequest = "";

// heading hold
bool     holding = false;
float    headingRef = 0, steerCorr = 0;

// horn
bool     hornOn = false;
uint32_t hornUntilMs = 0;

uint32_t lastSensorsMs = 0, lastReconnectMs = 0;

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
    digitalWrite(in1, LOW); digitalWrite(in2, LOW); pwmWrite(en, ch, 0);
    return;
  }
  digitalWrite(in1, s > 0 ? HIGH : LOW);
  digitalWrite(in2, s > 0 ? LOW : HIGH);
  int duty = MIN_PWM + (int)((MAX_PWM - MIN_PWM) * fabs(s) * trim);
  pwmWrite(en, ch, constrain(duty, 0, 255));
}

void drive(float v, float steer) {
  float l = constrain(v + steer, -1.0f, 1.0f);
  float r = constrain(v - steer, -1.0f, 1.0f);
  if (PIVOT_TURN && fabs(v) < 0.05f) {        // เลี้ยวขวา = ล้อซ้ายเดินหน้า ล้อขวาหยุด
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

void updateDistance() {
  distBuf[distIdx] = readDistanceOnce();
  distIdx = (distIdx + 1) % 3;
  distCm = median3(distBuf[0], distBuf[1], distBuf[2]);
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

bool mpuReadRaw() {
  if (!mpuOk) return false;
  Wire.beginTransmission(mpuAddr);
  Wire.write(0x3B);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom((int)mpuAddr, 14) != 14) return false;
  int16_t r[7];
  for (int i = 0; i < 7; i++) {
    uint8_t hi = Wire.read();
    uint8_t lo = Wire.read();
    r[i] = (int16_t)((hi << 8) | lo);
  }
  axG = r[0] / 4096.0f; ayG = r[1] / 4096.0f; azG = r[2] / 4096.0f;   // ±8g
  gzRaw = r[6] / 65.5f;                                               // ±500 dps
  return true;
}

void calibrateGyroBias() {
  float sz = 0, sx = 0, sy = 0, mn = 1e9, mx = -1e9;
  int n = 0;
  for (int i = 0; i < 200; i++) {
    if (mpuReadRaw()) {
      sz += gzRaw; sx += axG; sy += ayG; n++;
      mn = min(mn, gzRaw); mx = max(mx, gzRaw);
    }
    delay(5);
  }
  if (!n) return;
  gzBias = sz / n; ax0 = sx / n; ay0 = sy / n;
  axF = ax0; ayF = ay0; azF = azG;
  Serial.printf("gyro bias %.2f dps (แกว่ง %.1f)%s\n", gzBias, mx - mn,
                (mx - mn) > 8 ? "  !! รถขยับระหว่างวัด ลองใหม่" : "");
}

void mpuInit() {
  Wire.begin(PIN_SDA, PIN_SCL);
  Wire.setClock(400000);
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

// ท่าทางรถจาก accel ที่กรองแล้ว: pitch + = หัวเชิด, roll + = เอียงขวา (ด้านซ้ายยกขึ้น)
void updateOrientation() {
  float ax = axF - ax0, ay = ayF - ay0, az = azF;          // เทียบกับระดับตอนบูต
  tiltDeg = atan2f(sqrtf(ax * ax + ay * ay), az) * 180.0f / PI;
  float fwd  = fwdAxis == 0 ? fwdSign * ax : fwdSign * ay;
  float left = fwdAxis == 0 ? fwdSign * ay : -fwdSign * ax; // Z ชี้ขึ้น: X หน้า → Y ซ้าย
  pitchDeg = atan2f(fwd,  sqrtf(left * left + az * az)) * 180.0f / PI;
  rollDeg  = atan2f(left, sqrtf(fwd * fwd + az * az)) * 180.0f / PI;

  Orient o;
  if (azF < -0.5f)          o = O_FLIPPED;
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
  if (!mpuReadRaw()) return false;
  float g = sqrtf(axG * axG + ayG * ayG + azG * azG);
  if (fabs(g - 1.0f) > 1.5f) crashUntilMs = millis() + 1000;
  const float a = 0.15f;                                 // low-pass ไม่ให้แรงสั่นตอนวิ่งทำให้เตือนมั่ว
  axF += a * (axG - axF); ayF += a * (ayG - ayF); azF += a * (azG - azF);
  gyroTurn = yawSign * (gzRaw - gzBias);
  uint32_t nowUs = micros();
  float dt = lastGyroUs ? (nowUs - lastGyroUs) / 1e6f : 0;
  lastGyroUs = nowUs;
  if (dt > 0.1f) dt = 0;
  heading += gyroTurn * dt;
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
  char buf[112];
  snprintf(buf, sizeof(buf), "{\"state\":\"online\",\"brake\":%d,\"cal\":%d,\"mode\":\"%s\"}",
           braking, calibrated, mode.c_str());
  mqtt.publish("car/status", buf, true);
}

void publishAlert() {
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
    speedLimit = constrain(doc["scale"] | 1.0f, 0.0f, 1.0f);
    Serial.printf("speed limit %.0f%%\n", speedLimit * 100);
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
  lastCmdMs = millis();

  if (newMode == "scan" && mode != "scan") startScan();
  if (newMode != "scan" && scanActive && newMode != "stop") {
    scanActive = false;
    servoWrite(90);
  }
  mode = newMode;

  if (doc["seq"].is<long>()) {
    char ack[48];
    snprintf(ack, sizeof(ack), "{\"seq\":%ld}", (long)doc["seq"].as<long>());
    mqtt.publish("car/ack", ack);
  }
}

void resolveBroker() {
  IPAddress ip = MDNS.queryHost(BROKER_HOST, 2000);
  if (ip != IPAddress(0, 0, 0, 0) && ip[0] == 172 && ip[1] == 20) {   // กัน IP ของ Docker (172.17/172.18)
    Serial.printf("broker via mDNS: %s\n", ip.toString().c_str());
    mqtt.setServer(ip, BROKER_PORT);
  } else {
    Serial.printf("mDNS failed, fallback %s\n", BROKER_FALLBACK.toString().c_str());
    mqtt.setServer(BROKER_FALLBACK, BROKER_PORT);
  }
}

void ensureConnected() {
  if (mqtt.connected()) return;
  stopMotors();
  if (millis() - lastReconnectMs < 2000) return;
  lastReconnectMs = millis();
  if (WiFi.status() != WL_CONNECTED) { Serial.println("WiFi down"); return; }
  resolveBroker();
  if (mqtt.connect("esp32-car", "car/status", 1, true, "{\"state\":\"offline\"}")) {
    Serial.println("MQTT connected");
    mqtt.subscribe("car/cmd");
    mqtt.subscribe("car/horn");
    mqtt.subscribe("car/calib");
    mqtt.subscribe("car/limit");
    publishStatus();
    alertDirty = true;
  } else {
    Serial.printf("MQTT failed rc=%d\n", mqtt.state());
  }
}

void publishSensors() {
  char buf[400];
  int crash = millis() < crashUntilMs ? 1 : 0;
  snprintf(buf, sizeof(buf),
    "{\"dist_cm\":%.1f,\"v\":%.2f,\"steer\":%.2f,\"brake\":%d,\"tilt\":%.1f,\"pitch\":%.1f,\"roll\":%.1f,"
    "\"orient\":\"%s\",\"alert\":%d,\"crash\":%d,\"yaw_dps\":%.1f,\"corr\":%.2f,\"spd_cms\":%.1f,"
    "\"horn\":%d,\"limit\":%.2f,\"mode\":\"%s\"}",
    distCm, cmdV, cmdSteer, braking, tiltDeg, pitchDeg, rollDeg,
    ORIENT_NAME[orient], alertLevel, crash, gyroTurn, steerCorr, speedEstimate(appliedV),
    hornOn, speedLimit, mode.c_str());
  mqtt.publish("car/sensors", buf);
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

// รอ ms โดยยังอ่าน MPU/MQTT ; forward = true จะหยุดเองถ้าเหลือระยะ < 30 cm
bool calWait(uint32_t ms, CalStats* st, bool forward) {
  uint32_t t0 = millis(), lastD = 0, lastUs = micros();
  while (millis() - t0 < ms) {
    mqtt.loop();
    hornUpdate();
    if (!mqtt.connected()) calAbort = true;
    if (calAbort) { stopMotors(); return false; }
    if (mpuRead() && st) {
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
      updateDistance();
      if (distCm < 30) return true;           // ใกล้ผนังแล้ว จบช่วงนี้ก่อนเวลา
    }
    delay(5);
  }
  return true;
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

  // 1) หมุนอยู่กับที่: หาทิศของ gyro + deg/s ต่อ steer
  if (ok) {
    CalStats st;
    drive(0, 0.5f); ok = calWait(600, &st, false); stopMotors();
    float spin = st.n ? st.sumTurn / st.n : 0;
    if (ok) ok = calWait(300, nullptr, false);
    if (ok && fabs(spin) < 10) { ok = false; err = "spin too small (wheels? MPU? MIN/MAX_PWM?)"; }
    if (ok) { yawSign = spin > 0 ? 1 : -1; turnPerSteer = fabs(spin) / 0.5f; }
    if (ok) { drive(0, -0.5f); ok = calWait(600, nullptr, false); stopMotors(); }
    if (ok) ok = calWait(400, nullptr, false);
  }

  // 2) วิ่งตรง 3 ความเร็ว: วัด cm/s จากระยะผนัง + วัดว่าเบี้ยวกี่ deg/s
  float driftSum = 0; int driftN = 0;
  for (int i = 0; i < 3 && ok; i++) {
    float d0 = distNow();
    if (d0 < 60 || d0 > 190) { ok = false; err = "need wall 60-190cm ahead"; break; }
    CalStats st;
    uint32_t t0 = millis();
    drive(CAL_V[i], 0);
    ok = calWait(600, &st, true);
    uint32_t dt = millis() - t0;
    float d1 = distCm;
    stopMotors();
    if (!ok) break;
    speedTable[i] = max(0.0f, d0 - d1) / (dt / 1000.0f);
    lx[i] = st.ln ? st.lx / st.ln : 0; ly[i] = st.ln ? st.ly / st.ln : 0;
    ix[i] = st.intX; iy[i] = st.intY;
    driftSum += st.sumTurn; driftN += st.n;
    ok = calWait(400, nullptr, false);
    if (ok) { drive(-CAL_V[i], 0); ok = calWait(dt, nullptr, false); stopMotors(); }   // ถอยกลับที่เดิม
    if (ok) ok = calWait(500, nullptr, false);
  }
  if (ok && speedTable[2] < 1) { ok = false; err = "distance did not change (HC-SR04? MIN/MAX_PWM?)"; }

  float acc10 = 0, spdAcc10 = 0;
  if (ok) {
    driftDps = driftN ? yawSign * driftSum / driftN : 0;           // + = เบี้ยวไปทาง steer +
    steerOffset = constrain(-driftDps / turnPerSteer, -0.3f, 0.3f);
    fwdAxis = fabs(ix[2]) >= fabs(iy[2]) ? 0 : 1;                  // แกนที่เร่งมากสุดตอนออกตัว = หน้ารถ
    float s = fwdAxis == 0 ? ix[2] : iy[2];
    fwdSign = s >= 0 ? 1 : -1;
    acc10    = (fwdAxis == 0 ? lx[2] : ly[2]) * fwdSign;
    spdAcc10 = (fwdAxis == 0 ? ix[2] : iy[2]) * fwdSign * 981.0f;  // g·s → cm/s
    calibrated = true;
    saveCalibration();
  } else if (calAbort && !*err) {
    err = "aborted";
  }

  stopMotors();
  calibrating = false; calAbort = false;
  mode = "stop"; lastCmdMs = millis(); holding = false;
  publishCalResult(ok, err, driftDps, acc10, spdAcc10);
  if (mqtt.connected()) publishStatus();
  horn(ok ? 80 : 700);
}

void handleCalRequest() {
  String r = calRequest;
  calRequest = "";
  if (r == "gyro") {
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
  mqtt.setBufferSize(512);
  mqtt.setKeepAlive(5);
  mqtt.setCallback(onMessage);
  lastCmdMs = millis();
}

void loop() {
#if MOTOR_TEST
  motorTestLoop();
  return;
#endif
  ensureConnected();
  mqtt.loop();
  hornUpdate();
  if (calRequest.length()) { handleCalRequest(); return; }
  uint32_t now = millis();

  if (now - lastMpuMs >= 10) {                       // 100 Hz สำหรับ heading hold + ท่าทางรถ
    lastMpuMs = now;
    if (mpuRead()) updateOrientation();
  }
  if (alertDirty && mpuOk && mqtt.connected()) publishAlert();

  if (!scanActive && now - lastDistMs >= 60) {
    lastDistMs = now;
    updateDistance();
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
  if (now - lastCmdMs > CMD_TIMEOUT_MS || mode == "stop") { v = 0; steer = 0; steering = false; }
  if (mode == "reverse" && v > 0) v = -v;
  v *= speedLimit;                                    // rotary encoder บน Pi

  // รถเอียงหนัก/คว่ำ/ชน → ล็อกมอเตอร์จนกว่าจะกลับมาปกติ
  if (alertLevel >= 2) { v = 0; steer = 0; steering = false; }

  // auto-brake (เดินหน้าเท่านั้น) + แตรสั้นตอนเริ่มเบรก
  bool shouldBrake = (v > 0 && distCm < BRAKE_CM);
  if (shouldBrake) v = 0;
  if (shouldBrake != braking) {
    braking = shouldBrake;
    if (braking) horn(150);
    if (mqtt.connected()) publishStatus();
  }

  // heading hold: steer = 0 → ใช้ gyro ดึงให้วิ่งตรง
  bool straight = HEADING_HOLD && calibrated && mpuOk && !steering && fabs(v) > 0.1f;
  if (straight) {
    if (!holding) { holding = true; headingRef = heading; }
    float err = heading - headingRef;                 // + = หัวรถเบนไปทาง steer +
    steerCorr = constrain(-(KP_YAW * gyroTurn + KI_YAW * err), -0.3f, 0.3f);
  } else {
    holding = false;
    steerCorr = 0;
  }
  float steerOut = steer + steerCorr + (calibrated && fabs(v) > 0.05f ? steerOffset : 0);

  appliedV = v;
  drive(v, steerOut);

  if (mqtt.connected() && now - lastSensorsMs >= 200) {   // 5 Hz
    lastSensorsMs = now;
    publishSensors();
  }
}
