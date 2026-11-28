"""Recognition from external coordinates; no camera or scoring dependencies."""

from .detector import DetectionResult, DetectorConfig, Gesture67Detector
from .api import analyze_gesture, detect_gesture

__all__ = ["DetectionResult", "DetectorConfig", "Gesture67Detector", "analyze_gesture", "detect_gesture"]
