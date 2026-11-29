"""Adapter for the frame schema in docs/websocket.md."""

from collections.abc import Mapping
from math import isfinite

from .detector import DetectionResult, DetectorConfig, Gesture67Detector


def _number(value, name):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not isfinite(value):
        raise ValueError(f"{name} must be a finite number")
    return value


def _points(points, *, world=False):
    if not isinstance(points, (list, tuple)) or len(points) != 21:
        raise ValueError("landmarks length != 21")
    for point in points:
        if not isinstance(point, Mapping):
            raise ValueError("each landmark must be an object with x, y, z")
        for axis in ("x", "y", "z"):
            value = _number(point.get(axis), axis)
            if not world and axis != "z" and not 0 <= value <= 1:
                raise ValueError("normalized x and y must be in [0, 1]")


def analyze_gesture(frames, *, config: DetectorConfig | None = None) -> DetectionResult:
    """Classify the latest frame using only the supplied window."""
    if not isinstance(frames, (list, tuple)):
        raise ValueError("frames must be a list or tuple")
    detector = Gesture67Detector(config)
    result = DetectionResult(False, "no_frames")
    for frame in frames:
        if not isinstance(frame, Mapping):
            raise ValueError("each frame must be an object")
        timestamp = _number(frame.get("timestamp_ms"), "timestamp_ms") / 1000
        hands = frame.get("hands")
        if not isinstance(hands, (list, tuple)) or len(hands) > 2:
            raise ValueError("hands must contain 0, 1 or 2 hands")
        landmarks, worlds, labels = [], [], []
        seen_labels = set()
        for hand in hands:
            if not isinstance(hand, Mapping):
                raise ValueError("each hand must be an object")
            label = hand.get("handedness")
            if label not in ("Left", "Right") or label in seen_labels:
                raise ValueError("handedness must be unique Left/Right labels")
            seen_labels.add(label)
            score = _number(hand.get("score"), "score")
            if not 0 <= score <= 1:
                raise ValueError("score must be in [0, 1]")
            _points(hand.get("landmarks"))
            if hand.get("world_landmarks") is not None:
                _points(hand["world_landmarks"], world=True)
            if score >= 0.5:
                labels.append(label)
                landmarks.append(hand["landmarks"])
                if hand.get("world_landmarks") is not None:
                    worlds.append(hand["world_landmarks"])
        result = detector.update(
            landmarks, timestamp,
            world_hands=worlds if len(worlds) == len(landmarks) else None,
            handedness=labels,
        )
    return result


def detect_gesture(frames, *, config: DetectorConfig | None = None) -> dict[str, str]:
    result = analyze_gesture(frames, config=config)
    return {"gesture": "six_seven" if result.detected else "none"}
