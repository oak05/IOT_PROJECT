"""Drive the three-wheel car over MQTT using a focused WASD window."""

import argparse
from threading import Event
import time
import tkinter as tk

if __package__:
    from .gesture_control import STOP
    from .mqtt_control import (broker, broker_arguments, COMMAND_TOPIC, command_packet,
                               CONTROL_PERIOD, epoch_ms, next_tick)
else:
    from gesture_control import STOP
    from mqtt_control import (broker, broker_arguments, COMMAND_TOPIC, command_packet,
                              CONTROL_PERIOD, epoch_ms, next_tick)


MOTIONS = {"w": ("FORWARD", 0.40, 0.0), "s": ("REVERSE", -0.25, 0.0),
           "a": ("LEFT", 0.0, -0.45), "d": ("RIGHT", 0.0, 0.45)}


def keyboard_motion(held):
    if len(held) == 1:
        return MOTIONS[next(iter(held))]
    return STOP


def drive_window(root, publish, link_lost):
    root.title("WASD · MQTT car")
    root.resizable(False, False)
    body = tk.Frame(root, padx=24, pady=20)
    body.pack()
    tk.Label(body, text="W / S   Forward / reverse     A / D   Turn in place").pack()
    tk.Label(body, text="Hold one key. Release it to stop. Esc closes this window.").pack(pady=(4, 10))
    status = tk.StringVar(value="STOP")
    tk.Label(body, textvariable=status, font="TkHeadingFont", pady=8).pack()

    held = set()
    released = {}
    seq = 0
    deadline = time.monotonic()

    def key_name(event):
        character = event.char.lower()
        return character if character in MOTIONS else event.keysym.lower()

    def press(event):
        key = key_name(event)
        if key in MOTIONS:
            if key in released:
                root.after_cancel(released.pop(key))
            held.add(key)

    def release(event):
        key = key_name(event)
        if key in held and key not in released:
            # X11 can emit an adjacent release/press pair on key auto-repeat.
            released[key] = root.after_idle(finish_release, key)

    def finish_release(key):
        released.pop(key, None)
        held.discard(key)

    def clear(event=None):
        for callback in released.values():
            root.after_cancel(callback)
        released.clear()
        held.clear()

    def tick():
        nonlocal seq, deadline
        if link_lost.is_set():
            clear()
            link_lost.clear()
        motion = keyboard_motion(held)
        seq += 1
        result = publish(COMMAND_TOPIC, command_packet(motion, seq, epoch_ms()))
        live = result is not None and result.rc == 0
        status.set(motion[0] if live else "STOP · broker disconnected")
        if not live:
            clear()
        deadline = next_tick(deadline, CONTROL_PERIOD)
        root.after(max(1, round((deadline - time.monotonic()) * 1000)), tick)

    root.bind("<KeyPress>", press)
    root.bind("<KeyRelease>", release)
    root.bind("<FocusOut>", clear)
    root.bind("<Unmap>", clear)
    root.bind("<Escape>", lambda event: root.quit())
    root.protocol("WM_DELETE_WINDOW", root.quit)
    root.after(0, tick)
    try:
        root.mainloop()
    finally:
        publish(COMMAND_TOPIC, command_packet(STOP, seq + 1, epoch_ms()), wait=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    broker_arguments(parser)
    args = parser.parse_args()
    link_lost = Event()
    with broker(args, on_lost=link_lost.set) as publish:
        root = tk.Tk()
        try:
            drive_window(root, publish, link_lost)
        finally:
            root.destroy()


if __name__ == "__main__":
    main()
