"""Translate hand poses into 15 Hz MQTT commands for the three-wheel car."""

import argparse
from contextlib import contextmanager
from dataclasses import dataclass
from importlib import import_module
from threading import Event, Lock, Thread
import time

if __package__:
    from .gesture_control import HandPose, PreviewController, STOP
    from .mqtt_control import (ACK_TOPIC, broker, broker_arguments, COMMAND_TOPIC, command_packet,
                               CONTROL_PERIOD, ENV_TOPIC, GESTURE_TOPIC, next_tick, number,
                               stamp_valid, VISION_TIMEOUT)
else:
    from gesture_control import HandPose, PreviewController, STOP
    from mqtt_control import (ACK_TOPIC, broker, broker_arguments, COMMAND_TOPIC, command_packet,
                              CONTROL_PERIOD, ENV_TOPIC, GESTURE_TOPIC, next_tick, number,
                              stamp_valid, VISION_TIMEOUT)


@dataclass(frozen=True)
class Frame:
    seq: int
    t_cap: int
    stream: str
    arrived: float
    motion: tuple

    def fresh(self, now):
        return now - self.arrived < VISION_TIMEOUT


def parse_pose(payload):
    label = payload.get("g")
    angle, steer = payload.get("angle"), payload.get("steer")
    if isinstance(label, str):
        back = label in ("Back of hand", "Both backs of hands")
        direction = "back_of_hand" if back else None
        if (back or label in ("Two fingers", "Wheel grip")) and number(steer, -1, 1):
            if number(angle, -180, 180) or (back and angle is None and steer == 0):
                return HandPose(label, direction, hand_angle_deg=angle, steer=steer)
        return HandPose(label)
    return HandPose("Unrecognized")


class GestureStream:
    """Apply the shared rules once per consecutive, fresh camera frame."""

    def __init__(self):
        self.control = PreviewController()
        self.latest = None

    def reset(self):
        self.control.reset()
        self.latest = None

    def receive(self, payload, now):
        if not stamp_valid(payload) or not isinstance(payload.get("stream", ""), str):
            self.reset()
            return None

        seq, stream = payload["seq"], payload.get("stream", "")
        previous = self.latest
        if previous and previous.stream == stream:
            if seq <= previous.seq:
                return None
            if not previous.fresh(now) or seq != previous.seq + 1:
                self.control.reset()
        else:
            self.control.reset()

        motion = self.control.update(parse_pose(payload))
        self.latest = Frame(seq, payload["t_cap"], stream, now, motion)
        return self.latest


@dataclass(frozen=True)
class StationReading:
    lux: float
    pir: int
    measured: float
    last_motion: float


@contextmanager
def station(reader, test_armed):
    """Poll slow hardware in a separate thread so it cannot delay car commands."""
    reading = None
    stop = Event()

    def poll():
        nonlocal reading
        last_motion = float("-inf")
        initial = True
        while not stop.is_set():
            try:
                sample = reader()
                pir, lux = sample["pir"], sample["lux"]
                if pir not in (0, 1) or not number(lux, 0, 1_000_000):
                    raise ValueError("invalid PIR or lux")
                now = time.monotonic()
                if pir:
                    last_motion = now
                reading = StationReading(lux, int(pir), now, last_motion)
            except Exception as error:
                if reading is not None or initial:
                    print(f"Station sensors unavailable: {error}", flush=True)
                reading = None
            initial = False
            stop.wait(0.2)

    def snapshot(now):
        sample = reading
        if test_armed:
            return {"armed": True, "pir": 1, "lux": 300.0, "low_light": False, "simulated": True}
        if sample is None or now - sample.measured >= 2:
            return {"armed": False, "pir": 0, "lux": None, "low_light": None}
        return {"armed": now - sample.last_motion <= 20, "pir": sample.pir,
                "lux": sample.lux, "low_light": sample.lux < 50}

    if reader:
        thread = Thread(target=poll, daemon=True)
        thread.start()
    try:
        yield snapshot
    finally:
        stop.set()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    broker_arguments(parser)
    gate = parser.add_mutually_exclusive_group()
    gate.add_argument("--test-armed", action="store_true", help="Use a simulated PIR on a test broker")
    gate.add_argument("--sensor-module", help="Import path of a module with read_sensors()")
    parser.add_argument("--log-rtt", action="store_true", help="Log one round trip per vision sequence")
    args = parser.parse_args()
    if args.test_armed and args.host not in ("127.0.0.1", "localhost", "::1"):
        parser.error("Use --test-armed with a loopback broker.")
    reader = None
    if args.sensor_module:
        try:
            reader = import_module(args.sensor_module).read_sensors
        except (ImportError, AttributeError) as error:
            parser.exit(1, f"Cannot load station sensors: {error}\n")

    stream = GestureStream()
    lock = Lock()
    pending = {}

    def on_pose(payload):
        with lock:
            previous = stream.latest
            frame = stream.receive(payload, time.monotonic())
            if frame and previous and frame.stream != previous.stream:
                pending.clear()

    def on_ack(payload):
        seq = payload.get("seq")
        if type(seq) is not int:
            return
        now = time.monotonic()
        with lock:
            sent = pending.pop(seq, None)
        if sent is not None and now - sent < 1:
            print(f"ACK seq={seq} RTT={(now - sent) * 1000:.2f} ms", flush=True)

    def on_lost():
        with lock:
            stream.reset()
            pending.clear()

    handlers = {GESTURE_TOPIC: on_pose}
    if args.log_rtt:
        handlers[ACK_TOPIC] = on_ack
    with station(reader, args.test_armed) as snapshot, broker(args, handlers, on_lost) as publish:
        print(f"Publishing {COMMAND_TOPIC} at 15 Hz. Ctrl+C to stop.", flush=True)
        if not reader and not args.test_armed:
            print("PIR source disabled. Commands remain STOP.", flush=True)
        deadline = time.monotonic()
        next_environment = deadline
        last_measured = None
        try:
            while True:
                now = time.monotonic()
                environment = snapshot(now)
                with lock:
                    frame = stream.latest
                    seq, t_cap = (frame.seq, frame.t_cap) if frame else (0, 0)
                    fresh = frame is not None and frame.fresh(now)
                    motion = frame.motion if fresh and environment["armed"] else STOP
                    result = publish(COMMAND_TOPIC, command_packet(motion, seq, t_cap))
                    if args.log_rtt and fresh and result and result.rc == 0:
                        identity = (frame.stream, seq)
                        if identity != last_measured:
                            for expired in [key for key, sent in pending.items() if now - sent >= 1]:
                                pending.pop(expired)
                            pending[seq] = now
                            last_measured = identity
                if now >= next_environment:
                    publish(ENV_TOPIC, environment)
                    next_environment = next_tick(next_environment, 1)
                deadline = next_tick(deadline, CONTROL_PERIOD)
                time.sleep(max(0, deadline - time.monotonic()))
        except KeyboardInterrupt:
            pass
        finally:
            publish(COMMAND_TOPIC, command_packet(STOP, 0, 0), wait=True)


if __name__ == "__main__":
    main()
