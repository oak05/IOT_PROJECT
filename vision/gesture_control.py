"""Hand pose and debounce rules shared by the simulator and MQTT controller."""

from dataclasses import dataclass
from typing import Optional


STABLE_FRAMES = 3
STOP = ("STOP", 0.0, 0.0)
CONTROL_MODES = {"gesture", "wheel"}
VEHICLES = {"tuktuk", "car"}
Axis = tuple[tuple[float, float], tuple[float, float]]


@dataclass(frozen=True)
class HandPose:
    label: str
    direction: Optional[str] = None
    axis: Optional[Axis] = None
    hand_angle_deg: Optional[float] = None
    steer: float = 0.0
    # Forward speed chosen by the driver, 0 to 1. None keeps the fixed speed, as on the real car.
    throttle: Optional[float] = None
    # Gap between the two hands on the wheel, in hand sizes.
    spread: Optional[float] = None


# Share of its speed a tuk-tuk on a curve keeps at full steer. 0 would stop it to pivot on the spot.
ARC_FULL_STEER_SPEED = 0.40
AUTO_FORWARD_POSE = "Thumbs together"
# Gesture mode: both hands held side by side / palms together. Same hold-to-toggle as the wheel's thumbs.
HANDS_TOGETHER_POSE = "Hands together"
AUTO_FORWARD_POSES = {AUTO_FORWARD_POSE, HANDS_TOGETHER_POSE}
AUTO_FORWARD_APPROACH = "Thumbs approaching"
AUTO_FORWARD_SPEED_UP = "Speed up thumb"
AUTO_FORWARD_SPEED_DOWN = "Slow down thumb"
AUTO_FORWARD_CANCEL = "Auto forward canceled"
IMMEDIATE_STOP_LABELS = {"Closed_Fist", "Palm facing camera", "Gojo pose", AUTO_FORWARD_CANCEL}

# Gestures that start a maneuver the ESP32 runs on its own with the gyro (car/cmd mode "maneuver").
# Labels are MediaPipe's canned gesture names, double-checked against finger shape in gesture_preview.
MANEUVER_LABELS = {"Thumb_Down": "uturn", "Pointing_Up": "square", "ILoveYou": "eight"}
MANEUVER_FRAMES = 8          # consecutive frames (~0.4 s) before a maneuver starts, so a passing pose cannot
MANEUVER_MIN_SCORE = 0.65    # MediaPipe gesture score needed
# Longest a maneuver may run before the controller gives up waiting for the car to report it finished.
MANEUVER_TIMEOUT = {"uturn": 10.0, "square": 30.0, "eight": 35.0}


class ManeuverLatch:
    """Start a maneuver on a held gesture and keep it running after the hand drops.

    It ends when the car reports done/aborted, on a stop pose (fist or open palm), or on timeout.
    The same gesture must be released before it can start again.
    """

    def __init__(self):
        self.active = None
        self.started = 0.0
        self.candidate = None
        self.frames = 0
        self.need_release = False

    def finish(self):
        self.active = None
        self.frames = 0

    def update(self, label, now):
        if self.active:
            if label in IMMEDIATE_STOP_LABELS or now - self.started > MANEUVER_TIMEOUT[self.active]:
                self.finish()
                return None
            return self.active
        name = MANEUVER_LABELS.get(label)
        if not name:
            self.candidate, self.frames, self.need_release = None, 0, False
            return None
        if self.need_release:
            return None
        if name != self.candidate:
            self.candidate, self.frames = name, 0
        self.frames += 1
        if self.frames < MANEUVER_FRAMES:
            return None
        self.active, self.started, self.need_release, self.frames = name, now, True, 0
        return name
AUTO_FORWARD_SPEED = 0.28
AUTO_FORWARD_SPEED_LIMITS = (0.18, 0.48)
AUTO_FORWARD_SPEED_STEP = 0.05
AUTO_FORWARD_SPEED_HOLD = 0.45
AUTO_FORWARD_SPEED_REPEAT = 0.65
AUTO_FORWARD_HOLD = 1.0
AUTO_FORWARD_RELEASE = 0.22
AUTO_FORWARD_FRAME_GAP = 0.24
APPROACH_GRACE = 0.20


class AutoForward:
    """Latch straight driving on a deliberate hold, with a separate release before the next hold."""

    def __init__(self, speed_limits=AUTO_FORWARD_SPEED_LIMITS, speed_step=AUTO_FORWARD_SPEED_STEP):
        self.speed_limits = speed_limits
        self.speed_step = speed_step
        self.reset()

    def reset(self, require_release=False):
        self.active = False
        self.progress = 0.0
        self.latched = require_release
        self.started = None
        self.released = None
        self.last_match = self.last_frame = float("-inf")
        self.last_approach = float("-inf")
        self.entry_speed = 0.0
        self.target_speed = self.limit_speed(AUTO_FORWARD_SPEED)
        self.engaged_at = 0.0
        self.speed_pose = None
        self.speed_repeat_at = 0.0
        self.override = None
        self.override_frames = 0
        self.handed_off = False

    def forward(self, now):
        mix = min(1.0, (now - self.engaged_at) / 0.65)
        mix = mix * mix * (3 - 2 * mix)
        return "FORWARD", self.entry_speed + (self.target_speed - self.entry_speed) * mix, 0.0

    def limit_speed(self, speed):
        low, high = self.speed_limits
        return min(high, max(low, speed))

    def adjust_speed(self, label, now):
        pose = label if label in (AUTO_FORWARD_SPEED_UP, AUTO_FORWARD_SPEED_DOWN) else None
        if pose != self.speed_pose:
            self.speed_pose = pose
            self.speed_repeat_at = now + AUTO_FORWARD_SPEED_HOLD
        if pose and now >= self.speed_repeat_at:
            step = self.speed_step if pose == AUTO_FORWARD_SPEED_UP else -self.speed_step
            target = self.limit_speed(self.target_speed + step)
            if target != self.target_speed:
                self.entry_speed = self.forward(now)[1]
                self.target_speed = target
                self.engaged_at = now
            self.speed_repeat_at = now + AUTO_FORWARD_SPEED_REPEAT

    def manual_override(self, pose):
        if pose.direction == "back_of_hand":
            change = "reverse"
        elif pose.hand_angle_deg is not None and abs(pose.steer) >= 0.18:
            change = "left" if pose.steer < 0 else "right"
        else:
            change = None
        self.override_frames = self.override_frames + 1 if change and change == self.override else 1
        self.override = change
        return self.override_frames >= STABLE_FRAMES

    def update(self, pose, now, previous=STOP):
        self.handed_off = False
        if now - self.last_frame > AUTO_FORWARD_FRAME_GAP and self.last_frame != float("-inf"):
            self.reset(require_release=self.active or self.latched or self.started is not None or bool(self.entry_speed))
            previous = STOP
        self.last_frame = now

        if pose.label in IMMEDIATE_STOP_LABELS:
            if self.active or self.started is not None or self.entry_speed:
                self.reset(require_release=True)
            return STOP

        if pose.label not in AUTO_FORWARD_POSES:
            if self.released is None:
                self.released = now
            if now - self.released >= AUTO_FORWARD_RELEASE:
                self.latched = False
            # Brief landmark dropouts are common when the fingertips touch.
            if pose.hand_angle_deg is not None or now - self.last_match > 0.12:
                self.started = None
                self.progress = 0.0
            if self.active and self.manual_override(pose):
                self.reset(require_release=True)
                self.handed_off = True
                return None
            if self.active:
                self.adjust_speed(pose.label, now)
                return self.forward(now)
            if pose.label == AUTO_FORWARD_APPROACH and not self.latched:
                self.last_approach = now
                if previous[1] > 0:
                    self.entry_speed = previous[1]
                    return "FORWARD", self.entry_speed, 0.0
            if self.entry_speed and pose.hand_angle_deg is None and pose.direction is None:
                if self.started is not None or now - self.last_approach <= APPROACH_GRACE:
                    return "FORWARD", self.entry_speed, 0.0
            if self.entry_speed and pose.label == "Wheel grip" and now - self.last_approach <= APPROACH_GRACE:
                self.handed_off = True
            self.entry_speed = 0.0
            return None

        self.last_match = self.last_approach = now
        self.released = self.override = None
        self.override_frames = 0
        self.speed_pose = None
        if not self.latched:
            if self.started is None:
                self.started = now
                if not self.active:
                    self.entry_speed = max(0.0, previous[1])
            self.progress = min(1.0, (now - self.started) / AUTO_FORWARD_HOLD)
            if self.progress >= 1.0:
                self.active = not self.active
                self.latched = True
                self.started = None
                self.progress = 0.0
                self.engaged_at = now
                if self.active:
                    self.target_speed = self.limit_speed(self.entry_speed or AUTO_FORWARD_SPEED)
                else:
                    self.entry_speed = 0.0
        if self.active:
            return self.forward(now)
        if self.started is not None and self.entry_speed:
            return "FORWARD", self.entry_speed, 0.0
        return STOP


class PreviewController:
    """arc: a steering tuk-tuk keeps moving along a curve, slower the harder it steers.

    Off by default, so the MQTT controller still stops the real car to pivot.
    """

    def __init__(self, vehicle="tuktuk", arc=False):
        self.vehicle = vehicle
        self.arc = arc
        self.reset()

    def reset(self):
        self.mode = None
        self.frames = 0

    def confirm(self, mode):
        """Treat this mode as already debounced, for a pose that returns right after a dropout."""
        self.mode, self.frames = mode, STABLE_FRAMES

    def update(self, pose):
        if pose.direction == "back_of_hand":
            mode = "reverse"
        elif pose.hand_angle_deg is not None:
            mode = "drive"
        else:
            mode = None

        if mode != self.mode or mode is None:
            self.reset()
            self.mode = mode
        if mode is None:
            return STOP
        self.frames = min(self.frames + 1, STABLE_FRAMES)
        if self.frames < STABLE_FRAMES:
            return STOP
        forward = 0.40 if pose.throttle is None else pose.throttle
        if self.vehicle == "tuktuk" and pose.steer:
            # Slow down for tighter curves, but keep rolling at full steer instead of stopping to pivot.
            slowed = 1 - (1 - ARC_FULL_STEER_SPEED) * pose.steer ** 2
            speed = (-0.25 if mode == "reverse" else forward) * slowed if self.arc else 0.0
            return ("LEFT" if pose.steer < 0 else "RIGHT"), speed, pose.steer
        if mode == "reverse":
            return "REVERSE", -0.25, pose.steer
        if pose.steer:
            return ("LEFT" if pose.steer < 0 else "RIGHT"), forward, pose.steer
        return "FORWARD", forward, 0.0
