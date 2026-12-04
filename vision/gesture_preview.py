"""Preview hand-to-command mapping on a mirrored webcam feed."""

import argparse
import math
import time
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Optional

import cv2
import mediapipe as mp
import numpy as np

if __package__:
    from .gesture_control import (AUTO_FORWARD_APPROACH, AUTO_FORWARD_POSE, AUTO_FORWARD_SPEED_DOWN,
                                  AUTO_FORWARD_SPEED_UP, AutoForward, Axis, CONTROL_MODES, HandPose,
                                  HANDS_TOGETHER_POSE, IMMEDIATE_STOP_LABELS, MANEUVER_LABELS, MANEUVER_MIN_SCORE,
                                  PreviewController, STOP, VEHICLES)
else:
    from gesture_control import (AUTO_FORWARD_APPROACH, AUTO_FORWARD_POSE, AUTO_FORWARD_SPEED_DOWN,
                                 AUTO_FORWARD_SPEED_UP, AutoForward, Axis, CONTROL_MODES, HandPose,
                                 HANDS_TOGETHER_POSE, IMMEDIATE_STOP_LABELS, MANEUVER_LABELS, MANEUVER_MIN_SCORE,
                                 PreviewController, STOP, VEHICLES)


MIN_HANDEDNESS_SCORE = 0.80
STRAIGHT_DEGREES = 15.0
FULL_STEER_DEGREES = 55.0
WHEEL_STRAIGHT_DEGREES = 10.0
WHEEL_FULL_STEER_DEGREES = 44.0
# Past full steer the wheel keeps steering fully up to this turn. Beyond it is a stop zone,
# so the steering sign can only flip (at 180°) well inside that zone.
WHEEL_MAX_DEGREES = 120.0
# Past this turn the hands are stacked or crossed, and only thumbs that follow the wheel
# (within 45° of its up) tell which way it turned. Thumbs pointing down must not read as a turn.
WHEEL_FOLLOW_DEGREES = 80.0
WHEEL_FOLLOW_THUMB_LEAN = 0.7
WHEEL_MIN_GRIP_GAP = 0.17
# Above 1 the wheel is finer near straight and reaches full steer at the same angle.
WHEEL_STEER_CURVE = 1.5
# One Euro filter on the wheel angle, in degrees: the cutoff (Hz) at rest, and how much each
# degree per second of turning raises it. Lower the first for less jitter, raise the second for less lag.
WHEEL_FILTER_MIN_CUTOFF = 1.0
WHEEL_FILTER_BETA = 0.05
# The gap between the hands sets the forward speed: spread them to speed up, bring them together
# to slow down. The gap is counted in hand sizes, so sitting nearer the camera changes nothing, and
# compared with the driver's own neutral gap. Within the steady band of neutral the speed stays at
# THROTTLE_MID; the limits are reached at THROTTLE_FULL_SPREAD times the neutral gap.
THROTTLE_MID = 0.40
THROTTLE_LIMITS = (0.20, 0.60)
THROTTLE_STEADY_BAND = 0.12
THROTTLE_FULL_SPREAD = (0.70, 1.45)
# The neutral gap is the one held over the first moments of a grip. It is kept through pauses
# shorter than SPREAD_FORGET_SECONDS, so a tracker dropout does not reset the speed.
SPREAD_SETTLE_SECONDS = 0.8
SPREAD_FORGET_SECONDS = 3.0
# A moving command survives tracker dropouts this short. These poses are deliberate and stop at once.
HOLD_SECONDS = 0.120
# A driving pose that returns this soon after a dropout resumes at once instead of waiting
# out the debounce again. The MQTT controller uses the same gap.
RESUME_SECONDS = 0.500
# A plain thumbs-up measures about 1.18 finger reach and 0.40 thumb clearance, a fist with the thumb
# tucked about -0.44 clearance and an extended finger 1.78 reach. Sit between, not on the thumbs-up.
GRIP_MAX_FINGER_REACH = 1.24
GRIP_MIN_THUMB_CLEARANCE = 0.25
# Zoom-independent throttle runs from 0 to 1. The simulator maps full forward throttle to
# 18.5 m/s in web/simulator.js, while the MQTT controller uses the physical car's own limits.
SIMULATOR_FULL_SPEED_KMH = 18.5 * 3.6
SIMULATOR_AUTO_SPEED_LIMITS = (29 / SIMULATOR_FULL_SPEED_KMH, 50 / SIMULATOR_FULL_SPEED_KMH)
SIMULATOR_AUTO_SPEED_STEP = 3 / SIMULATOR_FULL_SPEED_KMH
WINDOW = "Gesture car | Camera test"
MODEL_PATH = Path(__file__).with_name("gesture_recognizer.task")


@dataclass(frozen=True)
class GestureReading:
    command: str
    speed: float
    steer: float
    label: str
    direction: Optional[str]
    matched_frames: int
    axis: Optional[Axis]
    hand_angle_deg: Optional[float]
    # Every tracked hand as 21 (x, y) points, so the UI can show a hand that formed no accepted pose.
    hands: tuple = ()
    # Hand gap over the driver's neutral gap while the wheel is gripped: above 1 speeds up, below slows.
    spread_ratio: Optional[float] = None
    auto_forward: bool = False
    auto_forward_progress: float = 0.0
    auto_forward_speed: Optional[float] = None


def finger_shape(hand, base):
    joints = hand[base:base + 4]
    length = np.linalg.norm(np.diff(joints, axis=0), axis=1).sum()
    wrist_to_base = np.linalg.norm(joints[0] - hand[0])
    straightness = np.linalg.norm(joints[-1] - joints[0]) / max(length, 1e-6)
    reach = np.linalg.norm(joints[-1] - hand[0]) / max(wrist_to_base, 1e-6)
    return straightness, reach


def finger_vectors(hand):
    return hand[[8, 12]] - hand[[5, 9]]


def point_array(landmarks):
    return np.array([(point.x, point.y, point.z) for point in landmarks])


def point_direction(vectors):
    direction = vectors.mean(axis=0)
    return direction / max(np.linalg.norm(direction), 1e-6)


def steered_pose(label, axis, angle, straight, full_steer, direction=None, curve=1.0):
    if angle is None:
        return HandPose(label, direction, axis)
    proportional = (abs(angle) - straight) / (full_steer - straight)
    steer = math.copysign(min(proportional, 1.0) ** curve, angle) if proportional > 0 else 0.0
    if direction is None:
        direction = "left" if steer < 0 else "right" if steer > 0 else "up"
    return HandPose(label, direction, axis, angle, steer)


def read_hand_angle(image, world):
    world_vectors = finger_vectors(world)
    world_lengths = np.linalg.norm(world_vectors, axis=1)
    if min(world_lengths) < 1e-6:
        return None
    if np.dot(*world_vectors) / np.prod(world_lengths) < 0.72:
        return None

    x, y, z = point_direction(finger_vectors(image))
    if abs(z) > 0.60:
        return None
    angle = math.degrees(math.atan2(x, -y))
    return angle if abs(angle) <= 100 else None


def is_open_hand(world, fingers):
    if not all(straightness >= 0.78 and reach >= 1.30 for straightness, reach in fingers):
        return False
    thumb_straightness, _ = finger_shape(world, 1)
    palm_width = np.linalg.norm(world[5] - world[17])
    thumb_gap = np.linalg.norm(world[4] - world[5])
    return thumb_straightness >= 0.80 and thumb_gap >= 0.35 * palm_width


def facing_component(points):
    normal = np.cross(points[5] - points[0], points[17] - points[0])
    return normal[2] / max(np.linalg.norm(normal), 1e-6)


def open_hand_pose(image, world, handedness, scale):
    if not handedness:
        return HandPose("Open hand")
    hand = handedness[0]
    if hand.category_name not in {"Left", "Right"} or hand.score < MIN_HANDEDNESS_SCORE:
        return HandPose("Open hand")

    facing = facing_component(image * scale)
    if abs(facing) < 0.68 or abs(facing_component(world)) < 0.55:
        return HandPose("Open hand")
    # The projected wrist/index/pinky winding reverses across hand sides.
    # Use image coordinates for its sign and world landmarks to reject side views.
    back_visible = (facing > 0) == (hand.category_name == "Right")
    if not back_visible:
        return HandPose("Palm facing camera")
    base, tip = (tuple(map(float, point[:2])) for point in image[[5, 17]])
    return HandPose("Back of hand", "back_of_hand", (base, tip))


def two_fingers_extended(fingers):
    pointing, folded = fingers[:2], fingers[2:]
    if not all(straightness >= 0.84 and reach >= 1.25 for straightness, reach in pointing):
        return False
    shorter = min(reach for _, reach in pointing)
    return all(reach <= max(1.18, 0.82 * shorter) or straightness <= 0.80
               for straightness, reach in folded)


# Palm centres closer than this many palm lengths count as "hands together".
HANDS_TOGETHER_RATIO = 1.3


def hands_together(result, scale):
    """Two hands side by side or palms pressed together in front of the camera."""
    hands = [point_array(hand) * scale for hand in result.hand_landmarks[:2]]
    centres = [hand[[0, 5, 9, 13, 17], :2].mean(axis=0) for hand in hands]
    palm = np.mean([np.linalg.norm(hand[9, :2] - hand[0, :2]) for hand in hands])
    return palm > 1e-6 and np.linalg.norm(centres[0] - centres[1]) < HANDS_TOGETHER_RATIO * palm


def maneuver_pose(result, image, world, scale, fingers):
    """MediaPipe's canned Thumb_Down / Pointing_Up / ILoveYou, kept only when the finger shape agrees.

    The recognizer alone sometimes calls a fist Thumb_Down; a fist must stop the car, never start a U-turn.
    """
    if not result.gestures or not result.gestures[0]:
        return None
    top = result.gestures[0][0]
    if top.category_name not in MANEUVER_LABELS or top.score < MANEUVER_MIN_SCORE:
        return None
    extended = [straightness >= 0.84 and reach >= 1.25 for straightness, reach in fingers]  # index..pinky
    folded = [reach <= 1.18 for _, reach in fingers]
    if top.category_name == "Thumb_Down":
        shape = (all(folded) and thumb_direction(image, scale)[1] >= 0.6
                 and thumb_extended(image, world, scale, np.array([0.0, 1.0])))
    elif top.category_name == "Pointing_Up":
        shape = extended[0] and all(folded[1:])
    else:  # ILoveYou: index and pinky up, middle and ring down
        shape = extended[0] and extended[3] and folded[1] and folded[2]
    return HandPose(top.category_name) if shape else None


def detect_pose(result, scale):
    if not result.hand_landmarks:
        return HandPose("No hand")
    if len(result.hand_landmarks) > 1:
        # Held ~1 s toggles auto-forward in the controller (run it with --auto-forward).
        return HandPose(HANDS_TOGETHER_POSE if hands_together(result, scale) else "Multiple hands")
    if not result.hand_world_landmarks:
        return HandPose("Unrecognized")

    image = point_array(result.hand_landmarks[0])
    world = point_array(result.hand_world_landmarks[0])
    fingers = [finger_shape(world, base) for base in (5, 9, 13, 17)]
    if is_open_hand(world, fingers):
        handedness = result.handedness[0] if result.handedness else []
        pose = open_hand_pose(image, world, handedness, scale)
        if pose.direction != "back_of_hand":
            return pose
        fingertips = image[[8, 12], :2].mean(axis=0)
        wrist = image[0, :2]
        dx, dy = (fingertips - wrist) * scale[:2]
        angle = math.degrees(math.atan2(dx, -dy))
        return steered_pose(pose.label, (tuple(map(float, wrist)), tuple(map(float, fingertips))),
                            angle if abs(angle) <= 95 else None,
                            STRAIGHT_DEGREES, FULL_STEER_DEGREES, "back_of_hand")
    maneuver = maneuver_pose(result, image, world, scale, fingers)
    if maneuver:
        return maneuver
    if all(reach <= 1.12 for _, reach in fingers):
        return HandPose("Closed_Fist")
    if not two_fingers_extended(fingers):
        return HandPose("Unrecognized")

    angle = read_hand_angle(image * scale, world)
    base = tuple(map(float, image[[5, 9], :2].mean(axis=0)))
    tip = tuple(map(float, image[[8, 12], :2].mean(axis=0)))
    return steered_pose("Two fingers", (base, tip), angle, STRAIGHT_DEGREES, FULL_STEER_DEGREES)


def wheel_pose(label, axis, angle, direction=None):
    return steered_pose(label, axis, angle, WHEEL_STRAIGHT_DEGREES, WHEEL_FULL_STEER_DEGREES,
                        direction, WHEEL_STEER_CURVE)


def wheel_throttle(ratio):
    """Forward speed for hands held `ratio` times as far apart as the driver's neutral grip."""
    low, high = THROTTLE_LIMITS
    narrow, wide = THROTTLE_FULL_SPREAD
    if ratio > 1 + THROTTLE_STEADY_BAND:
        share = (ratio - 1 - THROTTLE_STEADY_BAND) / (wide - 1 - THROTTLE_STEADY_BAND)
        return min(high, THROTTLE_MID + (high - THROTTLE_MID) * share)
    if ratio < 1 - THROTTLE_STEADY_BAND:
        share = (1 - THROTTLE_STEADY_BAND - ratio) / (1 - THROTTLE_STEADY_BAND - narrow)
        return max(low, THROTTLE_MID - (THROTTLE_MID - low) * share)
    return THROTTLE_MID


def palm_size(points):
    """Distance round the palm. Unlike the hand's full extent, it does not change with the fingers."""
    ring = points[[0, 5, 9, 13, 17, 0], :2]
    return float(np.linalg.norm(np.diff(ring, axis=0), axis=1).sum())


class OneEuroFilter:
    """Low-pass filter whose cutoff rises with speed: steady when still, quick when moving.

    Casiez, Roussel and Vogel, CHI 2012.
    """

    def __init__(self, min_cutoff, beta, rate_cutoff=1.0):
        self.min_cutoff, self.beta, self.rate_cutoff = min_cutoff, beta, rate_cutoff
        self.reset()

    def reset(self):
        self.raw = None

    @staticmethod
    def blend(cutoff, interval):
        return 1 / (1 + 1 / (2 * math.pi * cutoff * interval))

    def __call__(self, value, now):
        if self.raw is None or now <= self.time:
            self.raw, self.value, self.rate, self.time = value, value, 0.0, now
            return value
        interval = now - self.time
        self.rate += self.blend(self.rate_cutoff, interval) * ((value - self.raw) / interval - self.rate)
        cutoff = self.min_cutoff + self.beta * abs(self.rate)
        self.value += self.blend(cutoff, interval) * (value - self.value)
        self.raw, self.time = value, now
        return self.value


def thumb_direction(image, scale):
    thumb = ((image * scale)[4] - (image * scale)[2])[:2]
    return thumb / max(np.linalg.norm(thumb), 1e-6)


def thumb_extended(image, world, scale, wheel_up):
    fingers = [finger_shape(world, base) for base in (5, 9, 13, 17)]
    if not all(reach <= GRIP_MAX_FINGER_REACH for _, reach in fingers) or finger_shape(world, 1)[0] < 0.85:
        return False

    points = (image * scale)[:, :2]
    thumb = points[4] - points[2]
    length = np.linalg.norm(thumb)
    palm_length = np.linalg.norm(points[9] - points[0])
    if length < 0.5 * palm_length or min(length, palm_length) < 1e-6:
        return False

    direction = thumb / length
    # A tucked thumb can look raised in a close-up. Require it to project past the knuckles.
    clearance = points[4] @ direction - np.max(points[5:] @ direction)
    # Wrists turn with the wheel, so a thumb counts as raised along the wheel's up as well as the image's.
    raised = max(-direction[1], float(direction @ wheel_up))
    return raised > 0.29 and clearance >= GRIP_MIN_THUMB_CLEARANCE * palm_length


def is_gojo_pose(result, scale):
    if not result.hand_world_landmarks:
        return False
    world = point_array(result.hand_world_landmarks[0])
    if not two_fingers_extended([finger_shape(world, base) for base in (5, 9, 13, 17)]):
        return False

    hand = point_array(result.hand_landmarks[0]) * scale
    angle = read_hand_angle(hand, world)
    if angle is None or abs(angle) > 24:
        return False

    projected = finger_vectors(hand)[:, :2]
    lengths = np.linalg.norm(projected, axis=1)
    if min(lengths) < 1e-6 or np.dot(*projected) / np.prod(lengths) < 0.91:
        return False
    # The reference fingers overlap from the camera's view. Reject a wide V sign.
    tip_gap = np.linalg.norm(hand[8, :2] - hand[12, :2])
    return tip_gap <= 0.30 * lengths.mean()


def thumb_pair_pose(images, worlds, scale):
    first, second = [image * scale for image in images]
    size = (palm_size(first) + palm_size(second)) / 2
    if size <= 1e-6:
        return None
    # Use image-plane distances relative to the palms. Touching thumbs have two distinct wrists,
    # and the tips and the joints just below them are both close to their opposite number.
    tip_gap = np.linalg.norm(first[4, :2] - second[4, :2]) / size
    joint_gap = np.linalg.norm(first[3, :2] - second[3, :2]) / size
    if (tip_gap > .48 or joint_gap > .56 or abs(first[4, 1] - second[4, 1]) > .18 * size
            or np.linalg.norm(first[0, :2] - second[0, :2]) < .22 * size):
        return None
    up = np.array([0.0, -1.0])
    vertical = min(thumb_direction(image, scale) @ up for image in images)
    if vertical < .72 or not all(thumb_extended(image, world, scale, up) for image, world in zip(images, worlds)):
        return None
    return AUTO_FORWARD_POSE if tip_gap <= .13 and joint_gap <= .20 and vertical >= .84 else AUTO_FORWARD_APPROACH


def single_thumb_pose(image, world, scale):
    vertical = thumb_direction(image, scale)[1]
    # A downturned thumb can angle slightly inward while still pointing down.
    if not (vertical >= .82 or vertical <= -.86):
        return None
    expected = np.array([0.0, math.copysign(1.0, vertical)])
    if not thumb_extended(image, world, scale, expected):
        return None
    return AUTO_FORWARD_SPEED_UP if vertical < 0 else AUTO_FORWARD_SPEED_DOWN


def is_wheel_fist(image, world, scale):
    if not all(finger_shape(world, base)[1] <= 1.12 for base in (5, 9, 13, 17)):
        return False
    points = (image * scale)[:, :2]
    direction = thumb_direction(image, scale)
    clearance = points[4] @ direction - np.max(points[5:] @ direction)
    return clearance < GRIP_MIN_THUMB_CLEARANCE * np.linalg.norm(points[9] - points[0])


def detect_wheel_pose(result, scale):
    hands = result.hand_landmarks
    if not hands:
        return HandPose("No hand")
    if len(hands) == 1:
        if is_gojo_pose(result, scale):
            return HandPose("Gojo pose")
        if result.hand_world_landmarks:
            image = point_array(hands[0])
            world = point_array(result.hand_world_landmarks[0])
            thumb = single_thumb_pose(image, world, scale)
            if thumb:
                return HandPose(thumb)
            if is_wheel_fist(image, world, scale):
                return HandPose("Closed_Fist")
        return HandPose("One hand")
    if len(result.hand_world_landmarks) < 2:
        return HandPose("Wheel waiting")

    images = [point_array(hand) for hand in hands]
    worlds = [point_array(hand) for hand in result.hand_world_landmarks]
    pair = thumb_pair_pose(images, worlds, scale)
    if pair:
        return HandPose(pair)
    if all(is_wheel_fist(image, world, scale) for image, world in zip(images, worlds)):
        return HandPose("Closed_Fist")
    grips = sorted(image[[0, 9], :2].mean(axis=0).tolist() for image in images)
    left, right = grips
    across = np.array([(right[0] - left[0]) * scale[0], right[1] - left[1]])
    # Measure the gap along the wheel: a turned wheel brings the hands together horizontally.
    gap = np.linalg.norm(across)
    if gap < WHEEL_MIN_GRIP_GAP * scale[0]:
        return HandPose("Wheel too close")
    wheel_up = np.array([across[1], -across[0]]) / gap
    # Sorting by X swaps the hands once the wheel passes 90°. The thumbs point along the
    # wheel's up, so thumbs leaning the other way mean the hands have crossed over.
    lean = float(np.mean([thumb_direction(image, scale) for image in images], axis=0) @ wheel_up)
    if lean < 0:
        across, wheel_up = -across, -wheel_up
    angle = math.degrees(math.atan2(across[1], across[0]))
    if abs(angle) > WHEEL_MAX_DEGREES:
        return HandPose("Wheel waiting")
    if abs(angle) > WHEEL_FOLLOW_DEGREES and abs(lean) < WHEEL_FOLLOW_THUMB_LEAN:
        return HandPose("Wheel waiting")

    if all(thumb_extended(image, world, scale, wheel_up) for image, world in zip(images, worlds)):
        hand_size = float(np.mean([palm_size(image * scale) for image in images]))
        spread = float(gap / hand_size) if hand_size > 1e-6 else None
        return replace(wheel_pose("Wheel grip", (tuple(left), tuple(right)), angle), spread=spread)

    if len(result.handedness) == 2 and all(
        is_open_hand(world, [finger_shape(world, base) for base in (5, 9, 13, 17)])
        and open_hand_pose(image, world, handedness, scale).direction == "back_of_hand"
        for image, world, handedness in zip(images, worlds, result.handedness)
    ):
        return wheel_pose("Both backs of hands", (tuple(left), tuple(right)), angle, "back_of_hand")
    return HandPose("Wheel waiting")


class GestureTracker:
    def __init__(self, model_path, mode="gesture", vehicle="tuktuk"):
        options = mp.tasks.vision.GestureRecognizerOptions(
            base_options=mp.tasks.BaseOptions(model_asset_path=str(model_path)),
            # Follow hands from frame to frame. Detecting each frame afresh loses fists and
            # turned hands most of the time; a hand found once is far easier to keep.
            running_mode=mp.tasks.vision.RunningMode.VIDEO,
            num_hands=2,
            # Adjacent palms partially occlude one another in the thumbs-together pose.
            min_hand_detection_confidence=0.40 if mode == "wheel" else 0.50,
        )
        self.recognizer = mp.tasks.vision.GestureRecognizer.create_from_options(options)
        # Only the simulator and camera preview read commands from here; try curved driving there.
        self.controller = PreviewController(vehicle, arc=True)
        self.wheel = mode == "wheel"
        self.auto_forward = AutoForward(SIMULATOR_AUTO_SPEED_LIMITS, SIMULATOR_AUTO_SPEED_STEP) if self.wheel else None
        self.detect = detect_wheel_pose if self.wheel else detect_pose
        self.timestamp_ms = 0
        self.smoothed = None
        self.angle_filter = OneEuroFilter(WHEEL_FILTER_MIN_CUTOFF, WHEEL_FILTER_BETA)
        self.spread_filter = OneEuroFilter(1.0, 0.0)
        self.neutral_spread = None
        self.neutral_samples = []
        self.neutral_since = self.last_grip = float("-inf")
        # Current hand gap over the neutral gap while the wheel is gripped, for the UI.
        self.spread_ratio = None
        self.held = STOP
        self.last_drive = float("-inf")
        self.resume_mode = None

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        self.recognizer.close()

    def observe(self, mirrored_frame):
        rgb = cv2.cvtColor(mirrored_frame, cv2.COLOR_BGR2RGB)
        image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
        # Video mode needs strictly increasing timestamps.
        self.timestamp_ms = max(self.timestamp_ms + 1, time.monotonic_ns() // 1_000_000)
        result = self.recognizer.recognize_for_video(image, self.timestamp_ms)
        height, width = mirrored_frame.shape[:2]
        # Image-space Z uses roughly the scale of X. Convert all axes to image-height units.
        scale = (width / height, 1, width / height)
        pose = self.detect(result, scale)
        return (self.smooth(pose) if self.wheel else pose), result.hand_landmarks, scale[0]

    def smooth(self, pose):
        """Damp jitter in the wheel angle and hand gap while the same pose is held."""
        if pose.hand_angle_deg is None or pose.label != self.smoothed:
            self.angle_filter.reset()
            self.spread_filter.reset()
        self.smoothed = pose.label if pose.hand_angle_deg is not None else None
        self.spread_ratio = None
        if self.smoothed is None:
            return pose
        now = self.timestamp_ms / 1000
        angle = self.angle_filter(pose.hand_angle_deg, now)
        if pose.direction == "back_of_hand":
            return wheel_pose(pose.label, pose.axis, angle, "back_of_hand")
        if pose.spread is None:
            return wheel_pose(pose.label, pose.axis, angle)
        self.spread_ratio = self.against_neutral(self.spread_filter(pose.spread, now), now)
        return replace(wheel_pose(pose.label, pose.axis, angle), throttle=wheel_throttle(self.spread_ratio))

    def against_neutral(self, spread, now):
        """The hand gap as a multiple of the gap this driver settled on when taking the wheel."""
        if self.neutral_spread is None or now - self.last_grip > SPREAD_FORGET_SECONDS:
            self.neutral_samples, self.neutral_since = [], now
        self.last_grip = now
        if now - self.neutral_since <= SPREAD_SETTLE_SECONDS:
            self.neutral_samples.append(spread)
            self.neutral_spread = float(np.median(self.neutral_samples))
        return spread / self.neutral_spread

    def command(self, pose, now):
        """Debounced motion that rides through one-off tracker dropouts.

        The MQTT controller applies its own hold, so vision.py publishes poses from observe().
        """
        if self.auto_forward is not None:
            motion = self.auto_forward.update(pose, now, self.held)
            if motion is not None:
                self.controller.reset()
                self.resume_mode = None
                self.held = motion
                return motion
            if self.auto_forward.handed_off:
                self.controller.confirm("reverse" if pose.direction == "back_of_hand" else "drive")

        driving = pose.hand_angle_deg is not None or pose.direction == "back_of_hand"
        if (not driving and pose.label not in IMMEDIATE_STOP_LABELS and self.held != STOP
                and now - self.last_drive <= HOLD_SECONDS):
            return self.held  # keep going and keep the debounce state
        if pose.label in IMMEDIATE_STOP_LABELS:
            self.resume_mode = None
        elif driving and self.resume_mode and now - self.last_drive <= RESUME_SECONDS:
            self.controller.confirm(self.resume_mode)  # update() still resets if the mode changed
            self.resume_mode = None  # one attempt, or a changed mode could never finish its debounce
        self.held = self.controller.update(pose)
        if driving and self.held != STOP:
            self.last_drive = now
            self.resume_mode = self.controller.mode
        return self.held

    def cancel_auto_forward(self):
        if self.auto_forward is not None:
            self.auto_forward.reset(require_release=True)
            self.controller.reset()
            self.resume_mode = None
            self.held = STOP

    def read(self, mirrored_frame):
        pose, hands, _ = self.observe(mirrored_frame)
        return self.reading(pose, hands)

    def reading(self, pose, hands):
        """What the UI shows for a pose from observe(). The web server also publishes that pose over MQTT."""
        command, speed, steer = self.command(pose, time.monotonic())
        points = tuple(tuple((round(point.x, 3), round(point.y, 3)) for point in hand) for hand in hands)
        return GestureReading(command, speed, steer, pose.label, pose.direction,
                              self.controller.frames, pose.axis, pose.hand_angle_deg, points,
                              None if self.spread_ratio is None else round(self.spread_ratio, 3),
                              bool(self.auto_forward and self.auto_forward.active),
                              self.auto_forward.progress if self.auto_forward else 0.0,
                              self.auto_forward.target_speed if self.auto_forward and self.auto_forward.active else None)


def annotate_hand(frame, axis):
    if axis is None:
        return
    base, tip = axis
    height, width = frame.shape[:2]
    start = (round(base[0] * width), round(base[1] * height))
    end = (round(tip[0] * width), round(tip[1] * height))
    cv2.arrowedLine(frame, start, end, (100, 235, 255), 3, cv2.LINE_AA, tipLength=0.25)


def draw_status(frame, reading, fps):
    height, width = frame.shape[:2]
    cv2.rectangle(frame, (0, 0), (width, 90), (26, 27, 30), cv2.FILLED)
    cv2.rectangle(frame, (0, height - 30), (width, height), (26, 27, 30), cv2.FILLED)
    text_color = (237, 242, 247)
    command_color = (115, 140, 255) if reading.command == "STOP" else (165, 238, 115)
    font = cv2.FONT_HERSHEY_SIMPLEX
    cv2.putText(frame, reading.command, (15, 46), font, 1.35, command_color, 3, cv2.LINE_AA)
    cv2.putText(frame, f"speed {reading.speed:+.2f}   steer {reading.steer:+.2f}", (15, 75), font,
                0.58, text_color, 1, cv2.LINE_AA)
    angle = f"{reading.hand_angle_deg:+.0f} deg" if reading.hand_angle_deg is not None else "-"
    detail = f"{reading.label} | hand {angle} | {fps:.1f} FPS"
    cv2.putText(frame, detail, (12, height - 9), font, 0.50, text_color, 1, cv2.LINE_AA)
    cv2.putText(frame, "Q: quit", (width - 85, height - 9), font, 0.50, text_color, 1,
                cv2.LINE_AA)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--camera", type=int, default=0, help="OpenCV camera index (default 0)")
    parser.add_argument("--model", type=Path, default=MODEL_PATH, help="Path to the .task model")
    parser.add_argument("--mode", choices=sorted(CONTROL_MODES), default="gesture")
    parser.add_argument("--vehicle", choices=sorted(VEHICLES), default="tuktuk")
    args = parser.parse_args()

    if not args.model.is_file():
        parser.exit(1, f"Gesture model not found: {args.model}\n")

    cap = cv2.VideoCapture(args.camera)
    try:
        if not cap.isOpened():
            parser.exit(1, "Cannot open the camera. Check macOS Camera permission and camera index.\n")
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)

        frames = 0
        with GestureTracker(args.model, args.mode, args.vehicle) as tracker:
            cv2.namedWindow(WINDOW, cv2.WINDOW_NORMAL)
            cv2.resizeWindow(WINDOW, 640, 480)
            started = time.monotonic()
            while True:
                ok, frame = cap.read()
                if not ok:
                    parser.exit(1, "Camera stopped returning frames.\n")

                frame = cv2.flip(frame, 1)
                reading = tracker.read(frame)
                annotate_hand(frame, reading.axis)

                frames += 1
                fps = frames / max(time.monotonic() - started, 0.001)
                draw_status(frame, reading, fps)
                cv2.imshow(WINDOW, frame)
                if frames == 1:
                    print("Camera preview is running. Press Q or Esc in the preview to close.", flush=True)
                if (cv2.waitKey(1) & 0xFF) in (ord("q"), 27):
                    break
                if cv2.getWindowProperty(WINDOW, cv2.WND_PROP_VISIBLE) < 1:
                    break
    finally:
        cap.release()
        cv2.destroyAllWindows()


if __name__ == "__main__":
    main()
