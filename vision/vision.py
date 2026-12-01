"""Publish webcam hand poses on vision/gesture, defaulting to wheel mode."""

import argparse
import math
from pathlib import Path
import time
from uuid import uuid4

import cv2

if __package__:
    from .gesture_control import AUTO_FORWARD_CANCEL
    from .gesture_preview import annotate_hand, CONTROL_MODES, GestureTracker, MODEL_PATH
    from .mqtt_control import broker, broker_arguments, epoch_ms, GESTURE_TOPIC
else:
    from gesture_control import AUTO_FORWARD_CANCEL
    from gesture_preview import annotate_hand, CONTROL_MODES, GestureTracker, MODEL_PATH
    from mqtt_control import broker, broker_arguments, epoch_ms, GESTURE_TOPIC


def hand_metrics(hands, aspect, pose):
    if not hands:
        return 0.0, 0.0
    hy = 1 - sum(hand[9].y for hand in hands) / len(hands)
    if len(hands) == 1:
        wrist, palm = hands[0][0], hands[0][9]
        roll = math.degrees(math.atan2((palm.x - wrist.x) * aspect, wrist.y - palm.y))
    else:
        roll = pose.hand_angle_deg or 0.0
    return round(roll, 2), round(min(1.0, max(0.0, hy)), 3)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    broker_arguments(parser)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--camera", type=int, default=0)
    source.add_argument("--video", type=Path, help="Replay a local recording at its original frame rate")
    parser.add_argument("--mode", choices=sorted(CONTROL_MODES), default="wheel")
    parser.add_argument("--model", type=Path, default=MODEL_PATH)
    parser.add_argument("--preview", action="store_true", help="Show detection and FPS in an OpenCV window")
    args = parser.parse_args()
    if not args.model.is_file():
        parser.exit(1, f"Gesture model not found: {args.model}\n")

    with broker(args) as publish, GestureTracker(args.model, args.mode) as tracker:
        capture = cv2.VideoCapture(str(args.video) if args.video else args.camera)
        try:
            if not capture.isOpened():
                parser.exit(1, "Cannot open source. Check the video path or camera permission.\n")
            if not args.video:
                capture.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
                capture.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
            source_fps = capture.get(cv2.CAP_PROP_FPS) if args.video else 0
            if args.video and not (0 < source_fps <= 240):
                source_fps = 30

            stream = uuid4().hex
            seq = 0
            started = time.monotonic()
            print(f"Publishing {args.mode} poses on {GESTURE_TOPIC}. Ctrl+C to stop.", flush=True)
            try:
                while True:
                    ok, frame = capture.read()
                    if not ok:
                        if args.video:
                            break
                        parser.exit(1, "Camera stopped returning frames.\n")
                    if source_fps:
                        time.sleep(max(0, started + seq / source_fps - time.monotonic()))
                    t_cap = epoch_ms()
                    captured = time.monotonic()
                    frame = cv2.flip(frame, 1)
                    pose, hands, aspect = tracker.observe(frame)
                    inference_ms = (time.monotonic() - captured) * 1000
                    roll, hy = hand_metrics(hands, aspect, pose)
                    seq += 1
                    publish(GESTURE_TOPIC, {
                        "seq": seq, "t_cap": t_cap, "stream": stream,
                        "g": "None" if not hands else pose.label, "roll": roll, "hy": hy,
                        "direction": pose.direction, "angle": pose.hand_angle_deg, "steer": pose.steer,
                        "inference_ms": round(inference_ms, 2),
                        "capture_to_publish_ms": round((time.monotonic() - captured) * 1000, 2),
                    })
                    if args.preview:
                        annotate_hand(frame, pose.axis)
                        fps = seq / max(time.monotonic() - started, 0.001)
                        status = f"{pose.label} | roll {roll:+.0f} | hy {hy:.2f} | {fps:.1f} FPS"
                        cv2.putText(frame, status, (12, 28), cv2.FONT_HERSHEY_SIMPLEX,
                                    0.55, (100, 235, 255), 2, cv2.LINE_AA)
                        cv2.imshow("MQTT hand tracking", frame)
                        if (cv2.waitKey(1) & 0xFF) in (27, ord("q")):
                            break
                        if cv2.getWindowProperty("MQTT hand tracking", cv2.WND_PROP_VISIBLE) < 1:
                            break
            except KeyboardInterrupt:
                pass
            finally:
                publish(GESTURE_TOPIC, {"seq": seq + 1, "stream": stream, "t_cap": epoch_ms(),
                                        "g": AUTO_FORWARD_CANCEL, "roll": 0.0, "hy": 0.0}, wait=True)
        finally:
            capture.release()
            if args.preview:
                cv2.destroyAllWindows()


if __name__ == "__main__":
    main()
