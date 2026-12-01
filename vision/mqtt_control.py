"""MQTT topics and packet helpers for Part B."""

from contextlib import contextmanager
import json
import math
import os
from threading import Event
import time

import paho.mqtt.client as mqtt


GESTURE_TOPIC = "vision/gesture"
COMMAND_TOPIC = "car/cmd"
ACK_TOPIC = "car/ack"
STATUS_TOPIC = "car/status"   # retained; the car also reports maneuver progress in "man"
ENV_TOPIC = "station/env"
CONTROL_PERIOD = 1 / 15
VISION_TIMEOUT = 0.200
WATCHDOG_TIMEOUT = 0.300


def epoch_ms():
    return time.time_ns() // 1_000_000


def number(value, low, high):
    return type(value) in (int, float) and low <= value <= high


def signed(value):
    return min(1.0, max(-1.0, value))


def stamp_valid(payload):
    return all(type(payload.get(key)) is int and payload[key] >= 0 for key in ("seq", "t_cap"))


MANEUVER_NAMES = ("uturn", "square", "eight")


def command_packet(motion, seq, t_cap):
    action, speed, steer = motion
    if action.startswith("MANEUVER:"):
        return {"seq": seq, "t_cap": t_cap, "mode": "maneuver", "name": action.split(":", 1)[1], "v": 0.0, "steer": 0.0}
    mode = "stop" if action == "STOP" else "reverse" if speed < 0 else "drive"
    return {"seq": seq, "t_cap": t_cap, "mode": mode, "v": speed, "steer": steer}


def command_valid(payload):
    if not stamp_valid(payload):
        return False
    speed, steer = payload.get("v"), payload.get("steer")
    if not number(speed, -1, 1) or not number(steer, -1, 1):
        return False
    mode = payload.get("mode")
    if mode in ("stop", "scan"):
        return speed == steer == 0
    if mode == "maneuver":
        return speed == steer == 0 and payload.get("name") in MANEUVER_NAMES
    if mode == "reverse":
        return speed < 0
    return mode == "drive" and speed >= 0


def broker_arguments(parser):
    parser.add_argument("--host", default=os.environ.get("MQTT_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=os.environ.get("MQTT_PORT", "1883"))


@contextmanager
def broker(args, handlers=None, on_lost=None):
    handlers = handlers or {}
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
    ready = Event()

    def on_connect(client, userdata, flags, reason_code, properties):
        if reason_code.is_failure:
            return
        if handlers:
            client.subscribe([(topic, 0) for topic in handlers])
        else:
            ready.set()

    def on_subscribe(client, userdata, mid, reason_codes, properties):
        if all(not reason.is_failure for reason in reason_codes):
            ready.set()

    def on_disconnect(client, userdata, flags, reason_code, properties):
        ready.clear()
        if on_lost:
            on_lost()

    def on_message(client, userdata, message):
        if message.retain:
            return
        try:
            payload = json.loads(message.payload)
        except (ValueError, RecursionError):
            payload = None
        handlers[message.topic](payload if isinstance(payload, dict) else {})

    def publish(topic, payload, *, wait=False):
        if ready.is_set():
            result = client.publish(topic, json.dumps(payload), qos=0, retain=False)
            if wait and result.rc == mqtt.MQTT_ERR_SUCCESS:
                try:
                    result.wait_for_publish(timeout=0.2)
                except RuntimeError:
                    pass
            return result
        return None

    client.on_connect = on_connect
    client.on_subscribe = on_subscribe
    client.on_disconnect = on_disconnect
    client.on_message = on_message
    client.connect_async(args.host, args.port, keepalive=10)
    client.loop_start()
    try:
        if not ready.wait(5):
            raise SystemExit(f"Cannot connect or subscribe to the broker at {args.host}:{args.port}.")
        yield publish
    finally:
        client.disconnect()
        client.loop_stop()


def next_tick(deadline, interval):
    """Keep a fixed cadence without bursting after a missed deadline."""
    deadline += interval
    now = time.monotonic()
    if deadline < now:
        deadline += math.ceil((now - deadline) / interval) * interval
    return deadline
