from dataclasses import asdict

from cv.gesture_detector import DetectorConfig, analyze_gesture, detect_gesture

from app.services.vision.base import (
    GESTURE_NONE,
    GESTURE_SIX_SEVEN,
    DetectGesture,
    FrameDict,
    GestureResult,
)
from app.services.vision.stub import detect_gesture as stub_detect_gesture

PALM_UP_MIN_SCORE = 0.68
GESTURE_CONFIG = DetectorConfig(
    window_s=2.5,
    palm_check="up",
    palm_normal_sign=-1,
    track_wrist_tilt=True,
    allow_partial_finish=True,
    palm_smoothing_s=0.30,
    max_palm_gap_s=0.25,
    min_palm_up_score=PALM_UP_MIN_SCORE,
    palm_hold_score=PALM_UP_MIN_SCORE,
    max_gap_s=0.75,
    min_samples=3,
    min_observation_s=0.225,
    min_hand_motion=0.017,
    min_relative_motion=0.047,
    min_x_separation=0.035,
    max_correlation=-0.5,
    phase_threshold=0.015,
    phase_min_frames=2,
    min_switches=1,
    min_switch_interval_s=0.11,
    max_switch_interval_s=1.0,
    min_valid_palm_fraction=0.70,
    min_straight_fingers=0,
    finger_hold_count=0,
)


def default_detect_gesture(frames: list[FrameDict]) -> GestureResult:
    result = detect_gesture(frames, config=GESTURE_CONFIG)
    return {"gesture": GESTURE_SIX_SEVEN if result["gesture"] == GESTURE_SIX_SEVEN else GESTURE_NONE}


def debug_detect_gesture(frames: list[FrameDict]) -> GestureResult:
    result = analyze_gesture(frames, config=GESTURE_CONFIG)
    return {
        "gesture": GESTURE_SIX_SEVEN if result.detected else GESTURE_NONE,
        "diagnostics": {
            **asdict(result),
            "config": asdict(GESTURE_CONFIG),
            "received_hands": [
                {
                    "label": hand["handedness"],
                    "score": hand["score"],
                    "world_points": len(hand.get("world_landmarks", [])),
                }
                for hand in frames[-1]["hands"]
            ]
            if frames
            else [],
            "window_frames": len(frames),
        },
    }


__all__ = [
    "GESTURE_NONE",
    "GESTURE_SIX_SEVEN",
    "DetectGesture",
    "FrameDict",
    "GestureResult",
    "debug_detect_gesture",
    "default_detect_gesture",
    "stub_detect_gesture",
]
