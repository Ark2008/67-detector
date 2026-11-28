"""Проверка REST и WebSocket на синтетических кадрах."""

import argparse
import asyncio
import json
import math
import sys
import time
import urllib.request
from typing import Any

from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed

LANDMARKS_PER_HAND = 21


def call_api(base_url: str, method: str, path: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
    request = urllib.request.Request(
        base_url + path,
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request) as response:
        return json.load(response)


def make_hand(handedness: str, wrist_x: float, wrist_y: float, palm_pose: str) -> dict[str, Any]:
    """Рука MediaPipe: запястье (точка 0) и 5 пальцев по 4 точки, растопыренных вверх."""
    landmarks = [{"x": wrist_x, "y": wrist_y, "z": 0.0}]
    world_landmarks = [{"x": 0.0, "y": 0.0, "z": 0.0}]
    forward_y, forward_z = {"up": (0, 1), "front": (-1, 0), "down": (0, -1)}[palm_pose]
    chirality = 1 if handedness == "Right" else -1
    for finger in range(5):
        for joint in range(1, 5):
            landmarks.append(
                {
                    "x": round(wrist_x + (finger - 2) * 0.02, 4),
                    "y": round(wrist_y - joint * 0.03, 4),
                    "z": 0.0,
                }
            )
            across = -chirality * (finger - 2) * 0.02
            world_landmarks.append(
                {"x": across, "y": forward_y * joint * 0.03, "z": forward_z * joint * 0.03}
            )
    assert len(landmarks) == LANDMARKS_PER_HAND
    return {
        "handedness": handedness,
        "score": 0.98,
        "landmarks": landmarks,
        "world_landmarks": world_landmarks,
    }


def make_message(timestamp_ms: int, left_y: float, right_y: float, palm_pose: str = "up") -> dict[str, Any]:
    return {
        "type": "frame",
        "timestamp_ms": timestamp_ms,
        "hands": [
            make_hand("Right", 0.3, left_y, palm_pose),
            make_hand("Left", 0.7, right_y, palm_pose),
        ],
    }


async def send_frames(ws: ClientConnection, duration_s: float, fps: int, frequency_hz: float) -> None:
    start = time.perf_counter()
    while (elapsed := time.perf_counter() - start) < duration_s:
        offset = 0.15 * math.sin(2 * math.pi * frequency_hz * elapsed)
        await ws.send(json.dumps(make_message(int(time.time() * 1000), 0.5 + offset, 0.5 - offset)))
        await asyncio.sleep(1 / fps)


async def count_gestures(ws: ClientConnection) -> int:
    count = 0
    try:
        async for raw in ws:
            event = json.loads(raw)
            if event["type"] == "gesture_detected":
                count += 1
            elif event["type"] == "error":
                print(event.get("message") or event["code"], file=sys.stderr)
    except ConnectionClosed:
        pass
    return count


async def run(args: argparse.Namespace) -> None:
    player = call_api(args.url, "POST", "/players", {"name": args.name})
    session = call_api(args.url, "POST", "/sessions", {"player_id": player["player_id"]})

    ws_url = f"{args.url.replace('http', 'ws', 1)}/ws/sessions/{session['session_id']}"
    async with connect(ws_url) as ws:
        events = asyncio.create_task(count_gestures(ws))
        await send_frames(ws, args.duration, args.fps, args.frequency)
        if args.no_stop:
            await ws.close()
        else:
            stop_path = f"/sessions/{session['session_id']}/stop"
            await asyncio.to_thread(call_api, args.url, "POST", stop_path)
        count = await asyncio.wait_for(events, timeout=5)

    print(f"{player['name']}: жестов за сессию — {count}")
    if not args.no_stop:
        ratings = call_api(args.url, "GET", "/ratings")
        for place, row in enumerate(ratings["players"], start=1):
            if row["player_id"] == player["player_id"]:
                print(f"Место в рейтинге — {place}, всего очков — {row['total_score']}")
                break


def print_sample() -> None:
    """Две секунды встречного движения рук с частотой 20 кадров/с."""
    for i in range(40):
        offset = 0.15 * math.sin(2 * math.pi * 1.5 * i / 20)
        print(json.dumps(make_message(1730000000000 + i * 50, 0.5 + offset, 0.5 - offset)))


def main() -> None:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--url", default="http://localhost:8000", help="адрес backend")
    parser.add_argument("--name", default="tester", help="имя игрока")
    parser.add_argument("--duration", type=float, default=5, help="сколько секунд слать кадры")
    parser.add_argument("--fps", type=int, default=15)
    parser.add_argument("--frequency", type=float, default=1.5, help="полных циклов «качелей» в секунду")
    parser.add_argument("--no-stop", action="store_true", help="не вызывать «Стоп», просто оборвать сокет")
    parser.add_argument(
        "--print-sample", action="store_true", help="напечатать контрольную последовательность и выйти"
    )
    args = parser.parse_args()

    if args.print_sample:
        print_sample()
    else:
        asyncio.run(run(args))


if __name__ == "__main__":
    main()
