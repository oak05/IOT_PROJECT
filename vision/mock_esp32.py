"""Show the ESP32's expected rear-wheel output and acknowledge commands locally."""

import argparse
from threading import Lock
import time

if __package__:
    from .mqtt_control import (ACK_TOPIC, broker, broker_arguments, COMMAND_TOPIC,
                               command_valid, signed, WATCHDOG_TIMEOUT)
else:
    from mqtt_control import (ACK_TOPIC, broker, broker_arguments, COMMAND_TOPIC,
                              command_valid, signed, WATCHDOG_TIMEOUT)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    broker_arguments(parser)
    args = parser.parse_args()
    lock = Lock()
    last_received = None
    displayed = None
    sender = None

    def show(mode, left, right):
        nonlocal displayed
        output = (mode, round(left, 2), round(right, 2))
        if output != displayed:
            displayed = output
            print(f"{mode:>8}  left={left:+.2f}  right={right:+.2f}", flush=True)

    def receive(payload):
        nonlocal last_received
        if not command_valid(payload):
            return
        with lock:
            last_received = time.monotonic()
            mode, v, steer = payload["mode"], payload["v"], payload["steer"]
            show(mode, signed(v + steer), signed(v - steer))
        if sender:
            sender(ACK_TOPIC, {"seq": payload["seq"]})

    with broker(args, {COMMAND_TOPIC: receive}) as publish:
        sender = publish
        print(f"Simulated ESP32 listening on {COMMAND_TOPIC}. Ctrl+C to stop.", flush=True)
        try:
            while True:
                with lock:
                    if last_received is not None and time.monotonic() - last_received >= WATCHDOG_TIMEOUT:
                        last_received = None
                        show("WATCHDOG", 0.0, 0.0)
                time.sleep(0.01)
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
