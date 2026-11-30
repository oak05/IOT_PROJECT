"""Measure debounced commands and effective frame rate on the live MQTT stream."""

import argparse
from collections import Counter
import csv
from datetime import datetime
from pathlib import Path
import random
from statistics import median
import sys
from threading import Lock
import time

if not __package__:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from vision.controller import GestureStream
from vision.mqtt_control import broker, broker_arguments, GESTURE_TOPIC, number


PROMPTS = {
    "FORWARD": "จับพวงมาลัยระดับเดียวกัน แล้วยกนิ้วโป้งทั้งสองข้าง",
    "REVERSE": "แบหลังมือสองข้างให้กล้องเห็นเล็บ มือทั้งสองอยู่ระดับเดียวกัน",
    "LEFT": "จับพวงมาลัยแล้วยกนิ้วโป้งทั้งคู่ ลดมือข้างซ้ายตามภาพกระจก",
    "RIGHT": "จับพวงมาลัยแล้วยกนิ้วโป้งทั้งคู่ ลดมือข้างขวาตามภาพกระจก",
    "STOP": "กำมือทั้งสองข้าง เก็บนิ้วโป้ง",
}
NO_DATA = "NO_DATA"
NO_MAJORITY = "NO_MAJORITY"
LABELS = [*PROMPTS, NO_DATA, NO_MAJORITY]


def write_results(directory, lighting, lux, trials):
    import matplotlib

    matplotlib.use("Agg")
    from matplotlib import pyplot as plt
    from sklearn.metrics import confusion_matrix

    directory.mkdir(parents=True, exist_ok=False)
    with (directory / "trials.csv").open("w", newline="", encoding="utf-8") as file:
        writer = csv.writer(file)
        writer.writerow(["lighting", "lux", "expected", "observed", "frames", "fps",
                         "capture_to_inference_median_ms", "capture_to_publish_median_ms"])
        writer.writerows((lighting, lux, *trial) for trial in trials)

    actual = [trial[0] for trial in trials]
    predicted = [trial[1] for trial in trials]
    matrix = confusion_matrix(actual, predicted, labels=LABELS)[:len(PROMPTS), :]
    with (directory / "confusion.csv").open("w", newline="", encoding="utf-8") as file:
        writer = csv.writer(file)
        writer.writerow(["expected / observed", *LABELS])
        writer.writerows([label, *row] for label, row in zip(PROMPTS, matrix))

    fig, ax = plt.subplots(figsize=(8, 5), layout="constrained")
    ax.imshow(matrix, cmap="Blues", aspect="auto")
    ax.set(xticks=range(len(LABELS)), xticklabels=LABELS, yticks=range(len(PROMPTS)),
           yticklabels=PROMPTS, xlabel="Observed command", ylabel="Expected command",
           title=f"Wheel gestures · {lighting}" + (f" · {lux:g} lux" if lux is not None else ""))
    for row, counts in enumerate(matrix):
        for col, count in enumerate(counts):
            ax.text(col, row, str(count), ha="center", va="center",
                    color="white" if count > matrix.max() / 2 else "black")
    fig.savefig(directory / "confusion.png", dpi=160)
    plt.close(fig)

    for i, label in enumerate(PROMPTS):
        print(f"{label:>7}  {matrix[i, i]}/{matrix[i].sum()} correct")
    print(f"Results saved to {directory}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    broker_arguments(parser)
    parser.add_argument("--lighting", choices=("normal", "dim"))
    parser.add_argument("--lux", type=float, help="Measured BH1750 reading")
    parser.add_argument("--trials", type=int, default=10, help="Trials per command (default 10)")
    parser.add_argument("--seed", type=int)
    parser.add_argument("--output", type=Path, help="New directory for trial CSV, matrix CSV and PNG")
    parser.add_argument("--fps-only", action="store_true", help="Measure 60 seconds of incoming frames")
    args = parser.parse_args()
    if args.trials < 1:
        parser.error("--trials must be at least 1.")
    if not args.fps_only and args.lighting is None:
        parser.error("Choose --lighting normal or dim for trials.")
    if args.lux is not None:
        measured = number(args.lux, 0, 1_000_000)
        if (not measured or args.lighting == "dim" and args.lux >= 50
                or args.lighting == "normal" and args.lux <= 300):
            parser.error("Use a nonnegative lux reading, below 50 for dim or above 300 for normal.")
    output = args.output or Path("eval/results") / f"{args.lighting}-{datetime.now():%Y%m%d-%H%M%S-%f}"
    if not args.fps_only and output.exists():
        parser.error(f"Output directory already exists: {output}")

    samples = []
    lock = Lock()
    stream = GestureStream()
    window = (0, 0)

    def receive(payload):
        now = time.monotonic()
        with lock:
            frame = stream.receive(payload, now)
            if frame is not None and window[0] <= now < window[1] and "inference_ms" in payload:
                timings = [payload.get(key) for key in ("inference_ms", "capture_to_publish_ms")]
                samples.append((frame.motion[0], *[value if number(value, 0, 10_000) else None
                                                   for value in timings]))

    def on_lost():
        with lock:
            stream.reset()

    def collect(seconds, warmup=0):
        nonlocal window
        with lock:
            samples.clear()
            now = time.monotonic()
            window = (now + warmup, now + seconds)
        time.sleep(seconds)
        with lock:
            window = (0, 0)
            return list(samples)

    def timing_median(index, data):
        values = [sample[index] for sample in data if sample[index] is not None]
        return round(median(values), 2) if values else None

    with broker(args, {GESTURE_TOPIC: receive}, on_lost):
        if args.fps_only:
            print("Measuring the incoming vision stream for 60 seconds…", flush=True)
            samples = collect(60)
            print(f"Received {len(samples)} frames ({len(samples) / 60:.1f} FPS).")
            return

        order = list(PROMPTS) * args.trials
        random.Random(args.seed).shuffle(order)
        trials = []
        input("เปิด vision.py ในโหมด wheel แล้วกด Enter เพื่อเริ่มทดสอบ ")
        for index, expected in enumerate(order, 1):
            print(f"[{index}/{len(order)}] {expected}  {PROMPTS[expected]}", flush=True)
            data = collect(3, warmup=1)
            counts = Counter(sample[0] for sample in data).most_common(1)
            observed = NO_DATA
            if counts:
                winner, count = counts[0]
                observed = winner if count > len(data) / 2 else NO_MAJORITY
            trials.append((expected, observed, len(data), len(data) / 2,
                           timing_median(1, data), timing_median(2, data)))
            print(f"  {observed} · {len(data) / 2:.1f} FPS", flush=True)
    write_results(output, args.lighting, args.lux, trials)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        raise SystemExit(130)
