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
