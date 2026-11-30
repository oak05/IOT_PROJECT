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


class PreviewController:
    def __init__(self, vehicle="tuktuk"):
        self.vehicle = vehicle
        self.reset()

    def reset(self):
        self.mode = None
        self.frames = 0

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
        if self.vehicle == "tuktuk" and pose.steer:
            return ("LEFT" if pose.steer < 0 else "RIGHT"), 0.0, pose.steer
        if mode == "reverse":
            return "REVERSE", -0.25, pose.steer
        if pose.steer:
            return ("LEFT" if pose.steer < 0 else "RIGHT"), 0.40, pose.steer
        return "FORWARD", 0.40, 0.0
