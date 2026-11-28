from math import pi, sin

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.services.vision import debug_detect_gesture
from scripts.ws_client import make_message
from tests.fakes import FakeClock, InMemoryGameRepository


@pytest.mark.parametrize(
    ("pose", "world", "tilt_toward_camera", "expected_score"),
    [
        ("up", True, 0, 1),
        ("up", True, 0.95, 1),
        ("up", True, 1.2, 0),
        ("front", True, 0, 0),
        ("down", True, 0, 0),
        ("up", False, 0, 0),
    ],
)
def test_gesture_pose_through_websocket(pose, world, tilt_toward_camera, expected_score):
    repository = InMemoryGameRepository()
    player = repository.add_player("CV test")
    session = repository.add_session(player.id)
    app = create_app(Settings(_env_file=None, cooldown_ms=1500), repository=repository, clock=FakeClock())

    with TestClient(app) as client, client.websocket_connect(f"/ws/sessions/{session.id}") as ws:
        assert ws.receive_json()["type"] == "session_ready"
        for i in range(25):
            offset = 0.024 * sin(2 * pi * 1.6 * i / 15)
            frame = make_message(round(i * 1000 / 15), 0.5 + offset, 0.5 - offset, pose)
            for hand in frame["hands"]:
                if not world:
                    del hand["world_landmarks"]
                elif pose == "up":
                    for point in hand["world_landmarks"]:
                        point["y"] = tilt_toward_camera * point["z"]
                        if hand["handedness"] == "Left":
                            point["x"], point["z"] = -point["z"], point["x"]
                # Keep palm centers still and simulate tilting fingertips in opposite directions.
                for j, point in enumerate(hand["landmarks"]):
                    delta = offset if hand["handedness"] == "Right" else -offset
                    point["y"] += delta if j in (8, 12, 16, 20) else -delta
            ws.send_json(frame)
        # Serial frame handling lets this reply delimit all the preceding CV results.
        ws.send_text("end of test")
        events = []
        while (event := ws.receive_json()).get("code") != "invalid_payload":
            events.append(event["type"])
        assert events == ["gesture_detected"] * expected_score


def test_local_debug_reports_rejection_and_world_points():
    repository = InMemoryGameRepository()
    player = repository.add_player("Debug test")
    session = repository.add_session(player.id)
    app = create_app(Settings(_env_file=None), repository=repository, detect_gesture=debug_detect_gesture)

    with TestClient(app) as client, client.websocket_connect(f"/ws/sessions/{session.id}") as ws:
        assert ws.receive_json()["type"] == "session_ready"
        ws.send_json(make_message(100, 0.5, 0.5, "front"))
        ws.send_json({**make_message(200, 0.5, 0.5, "front"), "debug": True})
        event = ws.receive_json()
        assert event["type"] == "gesture_debug"
        assert event["timestamp_ms"] == 200
        diagnostics = event["diagnostics"]
        assert diagnostics["reason"] == "palms_not_up"
        assert diagnostics["palm_up_scores"] == [0.0, 0.0]
        assert diagnostics["config"]["min_palm_up_score"] == 0.68
        assert diagnostics["config"]["min_samples"] == 3
        assert diagnostics["config"]["window_s"] == 2.5
        assert diagnostics["window_frames"] == 2
        assert [hand["world_points"] for hand in diagnostics["received_hands"]] == [21, 21]


@pytest.mark.parametrize(
    ("missing_frames", "expected_reason", "samples_after_resume"),
    [
        (10, "temporary_hand_loss", 9),
        (14, "need_two_hands", 1),
    ],
)
@pytest.mark.parametrize("remaining_hands", [0, 1])
def test_tracking_loss_through_websocket(missing_frames, expected_reason, samples_after_resume, remaining_hands):
    repository = InMemoryGameRepository()
    player = repository.add_player("Tracking recovery")
    session = repository.add_session(player.id)
    app = create_app(
        Settings(_env_file=None),
        repository=repository,
        detect_gesture=debug_detect_gesture,
        clock=FakeClock(),
    )
    resume_at = 8 + missing_frames

    with TestClient(app) as client, client.websocket_connect(f"/ws/sessions/{session.id}") as ws:
        assert ws.receive_json()["type"] == "session_ready"
        for i in range(resume_at + 1):
            frame = make_message(i * 60, 0.5, 0.5)
            if 8 <= i < resume_at:
                frame["hands"] = frame["hands"][:remaining_hands]
            if i in (resume_at - 1, resume_at):
                frame["debug"] = True
            ws.send_json(frame)
        ws.send_text("end of test")
        debug = ws.receive_json()
        assert debug["type"] == "gesture_debug"
        assert debug["diagnostics"]["reason"] == expected_reason
        resumed = ws.receive_json()
        assert resumed["type"] == "gesture_debug"
        assert resumed["diagnostics"]["sample_count"] == samples_after_resume
        assert ws.receive_json()["code"] == "invalid_payload"


def test_vertical_palms_cannot_score_using_smoothed_up_pose():
    frames = [
        make_message(i * 60, 0.5 + offset, 0.5 - offset)
        for i, offset in enumerate([0.08] * 4 + [-0.08] * 4 + [0.08] * 4)
    ]
    assert debug_detect_gesture(frames)["gesture"] == "six_seven"
    frames[-1] = make_message(frames[-1]["timestamp_ms"], 0.58, 0.42, "front")
    result = debug_detect_gesture(frames)
    assert result["gesture"] == "none"
    assert result["diagnostics"]["reason"] == "palm_outlier_ignored"


def test_one_fast_alternation_at_30_fps_is_enough():
    frames = [
        make_message(round(i * 1000 / 30), 0.5 + offset, 0.5 - offset)
        for i, offset in enumerate([0.08] * 4 + [-0.08] * 4)
    ]
    result = debug_detect_gesture(frames)
    assert result["gesture"] == "six_seven"
    assert result["diagnostics"]["switches"] == 1


@pytest.mark.parametrize(
    ("hand_index", "pose", "expected"),
    [
        (0, "up", "gesture_67_partial"),
        (1, "up", "gesture_67_partial"),
        (0, "front", "temporary_hand_loss"),
        (None, "up", "temporary_hand_loss"),
    ],
)
def test_partial_final_phase_uses_visible_hand(hand_index, pose, expected):
    frames = [
        make_message(timestamp, 0.5 + offset, 0.5 - offset)
        for timestamp, offset in ((0, 0.08), (60, 0.08), (180, -0.08))
    ]
    for timestamp in (240, 300):
        frame = make_message(timestamp, 0.42, 0.58, pose)
        frame["hands"] = [] if hand_index is None else [frame["hands"][hand_index]]
        frames.append(frame)
    result = debug_detect_gesture(frames)
    assert result["diagnostics"]["reason"] == expected
    assert result["gesture"] == ("six_seven" if expected == "gesture_67_partial" else "none")


def test_cooldown_delays_second_gesture_until_200_ms():
    repository = InMemoryGameRepository()
    player = repository.add_player("Two gestures")
    session = repository.add_session(player.id)
    clock = FakeClock()
    app = create_app(Settings(_env_file=None), repository=repository, clock=clock)
    phases = [0.013] * 4 + [-0.013] * 2

    with TestClient(app) as client, client.websocket_connect(f"/ws/sessions/{session.id}") as ws:
        assert ws.receive_json()["type"] == "session_ready"
        for i, offset in enumerate(phases):
            ws.send_json(make_message(i * 60, 0.5 + offset, 0.5 - offset))
        ws.send_text("sync first")
        first = ws.receive_json()
        assert (first["type"], first["score"], first["cooldown_ms"]) == ("gesture_detected", 1, 200)
        assert ws.receive_json()["code"] == "invalid_payload"

        clock.advance(0.199)
        for i, offset in enumerate(phases, start=len(phases)):
            ws.send_json(make_message(i * 60, 0.5 + offset, 0.5 - offset))
        ws.send_text("sync")
        assert ws.receive_json()["code"] == "invalid_payload"

        clock.advance(0.002)
        ws.send_json(make_message(2 * len(phases) * 60, 0.487, 0.513))
        ws.send_text("sync second")
        second = ws.receive_json()
        assert (second["type"], second["score"], second["cooldown_ms"]) == ("gesture_detected", 2, 200)
        assert ws.receive_json()["code"] == "invalid_payload"
