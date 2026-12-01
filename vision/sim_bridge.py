"""Connect the web simulator to the team's MQTT broker.

With a broker set, the simulator page plays both ends of the real system:

* vision side: every analysed camera frame is published on ``vision/gesture``
  with the same payload as ``vision.py``, so ``controller.py`` can drive it;
* car side: the simulated car obeys ``car/cmd`` (not the local preview rules),
  replies ``car/ack`` for every command, and reports ``car/sensors`` (5 Hz,
  ``dist_cm`` = clear distance ahead in the simulator) and ``car/status``
  (``brake`` when the simulator auto-brakes) the way the ESP32 does.
"""

import asyncio
import json
import socket
import time
from uuid import uuid4

import paho.mqtt.client as mqtt

from gesture_control import AUTO_FORWARD_CANCEL
from mqtt_control import (ACK_TOPIC, COMMAND_TOPIC, GESTURE_TOPIC, command_valid, epoch_ms)
from vision import hand_metrics

SENSORS_TOPIC = "car/sensors"
STATUS_TOPIC = "car/status"
BRAKE_STATES = {"braking", "pedestrian", "curb"}


class SimBridge:
    def __init__(self, host, port, loop, real_car=False):
        # real_car: the real ESP32 answers car/cmd. Then this bridge only publishes
        # vision/gesture and shows the real car/sensors and car/status on the page;
        # it never publishes simulated car/ack, car/sensors or car/status.
        self.host, self.port, self.loop, self.real_car = host, port, loop, real_car
        self.sockets = {}          # socket -> asyncio.Lock (one writer at a time)
        self.brake = None
        self.car_status = None     # last real car/status (retained, arrives before the page connects)
        self.client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"sim-{uuid4().hex[:8]}")
        if not real_car:
            self.client.will_set(STATUS_TOPIC, json.dumps({"state": "offline", "brake": False}), qos=1, retain=True)
        # Send each small frame at once instead of letting Nagle batch them over Wi-Fi.
        self.client.on_socket_open = lambda client, userdata, sock: sock.setsockopt(
            socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.client.on_connect = self._on_connect
        self.client.on_message = self._on_message
        self.client.connect_async(host, port, keepalive=10)
        self.client.loop_start()

    # ---- MQTT thread -------------------------------------------------------
    def _on_connect(self, client, userdata, flags, reason_code, properties):
        if reason_code.is_failure:
            print(f"MQTT connect failed: {reason_code}", flush=True)
            return
        print(f"MQTT connected to {self.host}:{self.port}", flush=True)
        client.subscribe(COMMAND_TOPIC, qos=0)
        if self.real_car:
            client.subscribe([(SENSORS_TOPIC, 0), (STATUS_TOPIC, 0)])
        self._status()

    def _on_message(self, client, userdata, message):
        if message.retain and message.topic != STATUS_TOPIC:
            return
        try:
            payload = json.loads(message.payload)
        except ValueError:
            return
        if message.topic in (SENSORS_TOPIC, STATUS_TOPIC):
            if message.topic == STATUS_TOPIC and isinstance(payload, dict):
                self.car_status = payload
            if self.real_car and isinstance(payload, dict) and self.sockets:
                self.loop.call_soon_threadsafe(self._forward_car, message.topic, payload)
            return
        if not isinstance(payload, dict) or not command_valid(payload) or not self.sockets:
            return
        if not self.real_car:
            client.publish(ACK_TOPIC, json.dumps({"seq": payload["seq"]}), qos=0)
        self.loop.call_soon_threadsafe(self._forward, payload)

    # ---- asyncio side ------------------------------------------------------
    def _forward(self, payload):
        for socket, lock in list(self.sockets.items()):
            asyncio.ensure_future(self._send(socket, lock, {"cmd": payload}))

    def _forward_car(self, topic, payload):
        for socket, lock in list(self.sockets.items()):
            asyncio.ensure_future(self._send(socket, lock, {"car": payload, "topic": topic}))

    @staticmethod
    async def _send(socket, lock, data):
        if socket.closed:
            return
        async with lock:
            try:
                await socket.send_json(data)
            except ConnectionError:
                pass

    def attach(self, socket):
        lock = asyncio.Lock()
        self.sockets[socket] = lock
        self.brake = False
        self._status()
        if self.real_car and self.car_status:
            asyncio.ensure_future(self._send(socket, lock, {"car": self.car_status, "topic": STATUS_TOPIC}))
        return lock, uuid4().hex

    def detach(self, socket):
        self.sockets.pop(socket, None)
        if not self.sockets:
            self.brake = None
            self._status()

    def _status(self):
        if self.real_car:
            return
        state = "online" if self.sockets else "offline"
        self.client.publish(STATUS_TOPIC, json.dumps({"state": state, "brake": bool(self.brake)}),
                            qos=1, retain=True)

    def publish_gesture(self, stream, seq, t_cap, pose, hands, aspect, captured):
        roll, hy = hand_metrics(hands, aspect, pose)
        self.client.publish(GESTURE_TOPIC, json.dumps({
            "seq": seq, "t_cap": t_cap, "stream": stream,
            "g": "None" if not hands else pose.label, "roll": roll, "hy": hy,
            "direction": pose.direction, "angle": pose.hand_angle_deg, "steer": pose.steer,
            "capture_to_publish_ms": round((time.monotonic() - captured) * 1000, 2),
        }), qos=0)

    def end_stream(self, stream, seq):
        self.cancel_auto_forward(stream, seq + 1)

    def cancel_auto_forward(self, stream, seq):
        self.client.publish(GESTURE_TOPIC, json.dumps({
            "seq": seq, "t_cap": epoch_ms(), "stream": stream, "g": AUTO_FORWARD_CANCEL, "roll": 0.0, "hy": 0.0}))

    def telemetry(self, data):
        if self.real_car:
            return
        dist = data.get("dist_cm")
        if type(dist) in (int, float):
            self.client.publish(SENSORS_TOPIC, json.dumps(
                {"dist_cm": float(round(dist, 1)), "crash": False}), qos=0)
        brake = data.get("state") in BRAKE_STATES
        if brake != self.brake:
            self.brake = brake
            self._status()

    def close(self):
        self.sockets.clear()
        self.brake = None
        self._status()
        time.sleep(0.2)
        self.client.disconnect()
        self.client.loop_stop()
