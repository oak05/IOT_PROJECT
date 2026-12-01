"""Translate hand poses into 15 Hz MQTT commands for the three-wheel car."""

import argparse
from contextlib import contextmanager
from dataclasses import dataclass
from importlib import import_module
from threading import Event, Lock, Thread
import time

if __package__:
    from .gesture_control import AutoForward, HandPose, IMMEDIATE_STOP_LABELS, ManeuverLatch, PreviewController, STOP
    from .mqtt_control import (ACK_TOPIC, broker, broker_arguments, COMMAND_TOPIC, command_packet,
                               CONTROL_PERIOD, ENV_TOPIC, GESTURE_TOPIC, next_tick, number,
                               stamp_valid, STATUS_TOPIC, VISION_TIMEOUT)
else:
    from gesture_control import AutoForward, HandPose, IMMEDIATE_STOP_LABELS, ManeuverLatch, PreviewController, STOP
    from mqtt_control import (ACK_TOPIC, broker, broker_arguments, COMMAND_TOPIC, command_packet,
                              CONTROL_PERIOD, ENV_TOPIC, GESTURE_TOPIC, next_tick, number,
                              stamp_valid, STATUS_TOPIC, VISION_TIMEOUT)


@dataclass(frozen=True)
class Frame:
    seq: int
    t_cap: int
    stream: str
    arrived: float
    motion: tuple

    def fresh(self, now):
        return now - self.arrived < vision_timeout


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


# Frames older than this mean STOP. Defaults to VISION_TIMEOUT; --vision-timeout-ms widens it
# for a jittery Wi-Fi hop between the camera laptop and the Pi.
vision_timeout = VISION_TIMEOUT

# A late frame only restarts the 3-frame debounce after this long a gap. Shorter gaps
# still send STOP while frames are missing (VISION_TIMEOUT); they just resume at once.
DEBOUNCE_RESET_GAP = 0.500


class GestureStream:
    """Apply the shared rules once per consecutive, fresh camera frame.

    hold: seconds a moving command survives one-off non-driving frames (a hand or thumb
    briefly lost by the tracker). Closed_Fist always stops at once. 0 = no hold.
    """

    def __init__(self, hold=0.0, auto_forward=False):
        self.control = PreviewController()
        self.latest = None
        self.hold = hold
        self.last_drive = float("-inf")
        self.auto_forward = AutoForward() if auto_forward else None
        self.maneuver = ManeuverLatch()

    def reset(self):
        self.control.reset()
        self.latest = None
        self.last_drive = float("-inf")
        self.maneuver.finish()
        if self.auto_forward:
            self.auto_forward.reset(require_release=True)

    def receive(self, payload, now, armed=True):
        if not stamp_valid(payload) or not isinstance(payload.get("stream", ""), str):
            self.reset()
            return None

        seq, stream = payload["seq"], payload.get("stream", "")
        previous = self.latest
        if previous and previous.stream == stream:
            if seq <= previous.seq:
                return None
            if now - previous.arrived >= DEBOUNCE_RESET_GAP or seq != previous.seq + 1:
                self.control.reset()
        else:
            self.control.reset()

        pose = parse_pose(payload)
        # Thumb down / pointing up / I-love-you held ~0.4 s: the car runs a U-turn, square or figure 8 by itself.
        maneuver = self.maneuver.update(pose.label, now) if armed else None
        if maneuver:
            self.control.reset()
            self.latest = Frame(seq, payload["t_cap"], stream, now, ("MANEUVER:" + maneuver, 0.0, 0.0))
            return self.latest
        auto = self.auto_forward
        if auto and (not armed or (previous and (previous.stream != stream or not previous.fresh(now)))):
            auto.reset(require_release=True)
        if auto and armed:
            prior_motion = previous.motion if previous and previous.stream == stream and previous.fresh(now) else STOP
            automatic = auto.update(pose, now, prior_motion)
            if automatic is not None:
                self.control.reset()
                self.latest = Frame(seq, payload["t_cap"], stream, now, automatic)
                return self.latest
            if auto.handed_off:
                self.control.confirm("reverse" if pose.direction == "back_of_hand" else "drive")

        driving_pose = pose.hand_angle_deg is not None or pose.direction is not None
        if (not driving_pose and pose.label not in IMMEDIATE_STOP_LABELS and previous and previous.stream == stream
                and previous.motion != STOP and now - self.last_drive <= self.hold):
            motion = previous.motion  # one-off dropout: keep going, keep the debounce state
        else:
            motion = self.control.update(pose)
            if driving_pose and motion != STOP:
                self.last_drive = now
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
    parser.add_argument("--auto-forward", action="store_true", help="Enable the wheel-mode auto-forward hold")
    parser.add_argument("--vision-timeout-ms", type=float, default=VISION_TIMEOUT * 1000,
                        help="Send STOP when no camera frame arrived for this long")
    parser.add_argument("--hold-ms", type=float, default=120,
                        help="Keep moving through tracker dropouts this short (0 = stop on any non-drive frame)")
    args = parser.parse_args()
    if args.test_armed and args.host not in ("127.0.0.1", "localhost", "::1"):
        parser.error("Use --test-armed with a loopback broker.")
    reader = None
    if args.sensor_module:
        try:
            reader = import_module(args.sensor_module).read_sensors
        except (ImportError, AttributeError) as error:
            parser.exit(1, f"Cannot load station sensors: {error}\n")

    global vision_timeout
    vision_timeout = args.vision_timeout_ms / 1000
    stream = GestureStream(hold=args.hold_ms / 1000, auto_forward=args.auto_forward)
    lock = Lock()
    pending = {}

    def on_pose(payload):
        with lock:
            previous = stream.latest
            now = time.monotonic()
            frame = stream.receive(payload, now, armed=snapshot(now)["armed"])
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

    def on_status(payload):
        # The car reports "running:<name>", "done:<name>", "aborted:<name>", "blocked:<name>" or "timeout:<name>".
        result = payload.get("man")
        if not isinstance(result, str) or ":" not in result:
            return
        outcome, name = result.split(":", 1)
        with lock:
            if outcome != "running" and stream.maneuver.active == name:
                stream.maneuver.finish()
                print(f"Maneuver {name}: {outcome}", flush=True)

    def on_lost():
        with lock:
            stream.reset()
            pending.clear()

    handlers = {GESTURE_TOPIC: on_pose, STATUS_TOPIC: on_status}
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
                    # A started maneuver (U-turn, square, figure 8) runs to the end even if camera frames
                    # stall: the car stops on its own when done. Fist or open palm still cancels it at once.
                    if stream.maneuver.active and environment["armed"]:
                        motion = ("MANEUVER:" + stream.maneuver.active, 0.0, 0.0)
                    elif motion[0].startswith("MANEUVER:"):
                        motion = STOP  # the car reported it finished; never restart from a stale frame
                    cmd = command_packet(motion, seq, t_cap)
                    if stream.auto_forward:
                        auto = stream.auto_forward
                        if not fresh or not environment["armed"]:
                            if auto.active or auto.started is not None:
                                auto.reset(require_release=True)
                        cmd.update(auto_forward=auto.active, auto_forward_progress=round(auto.progress, 3),
                                   auto_forward_speed=auto.target_speed if auto.active else None)
                    result = publish(COMMAND_TOPIC, cmd)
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
