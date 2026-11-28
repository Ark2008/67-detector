import asyncio
import time
import uuid
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field

from app.repositories.game import GameRepository, GestureData
from app.schemas.hands import HandFrame
from app.schemas.messages import GestureDebugEvent
from app.services.vision import GESTURE_SIX_SEVEN, DetectGesture, FrameDict

Clock = Callable[[], float]


class SessionNotActiveError(Exception):
    """Сессия уже завершена («Стоп» или таймаут): кадры больше не принимаются."""


class FrameOrderError(ValueError):
    """Временные метки кадров должны возрастать внутри окна CV."""


@dataclass(slots=True)
class SessionGame:
    """Обработка кадров одного WebSocket-подключения: окно кадров → CV → анти-дребезг → БД.

    Правило анти-дребезга живёт здесь, а не в CV (docs/websocket.md). Время считается по
    часам сервера, `timestamp_ms` клиента на cooldown не влияет.
    """

    session_id: uuid.UUID
    repository: GameRepository
    detect_gesture: DetectGesture
    cooldown_ms: int
    window_size: int
    touch_interval_seconds: float
    clock: Clock = time.monotonic

    _frames: deque[FrameDict] = field(init=False)
    _last_gesture_at: float | None = field(default=None, init=False)
    _last_touch_at: float = field(init=False)
    last_debug: GestureDebugEvent | None = field(default=None, init=False)

    def __post_init__(self) -> None:
        self._frames = deque(maxlen=self.window_size)
        self._last_touch_at = self.clock()

    async def handle_frame(self, frame: HandFrame, *, debug: bool = False) -> GestureData | None:
        """Обработать кадр. Вернуть засчитанный жест или None.

        SessionNotActiveError — сессию успели завершить, пока соединение было открыто.
        """
        if self._frames and frame.timestamp_ms <= self._frames[-1]["timestamp_ms"]:
            raise FrameOrderError("timestamp_ms must increase within the frame window")
        self._frames.append(frame.model_dump(mode="json", exclude={"type", "debug"}, exclude_none=True))

        if not self._is_cooling_down() and await self._is_gesture(frame.timestamp_ms, debug):
            gesture = await self.repository.register_gesture(self.session_id)
            if gesture is None:
                raise SessionNotActiveError
            self._last_gesture_at = self._last_touch_at = self.clock()
            # Кадры засчитанного жеста не должны дать второе срабатывание после cooldown.
            self._frames.clear()
            return gesture

        await self._touch()
        return None

    def _is_cooling_down(self) -> bool:
        if self._last_gesture_at is None:
            return False
        return (self.clock() - self._last_gesture_at) * 1000 < self.cooldown_ms

    async def _is_gesture(self, timestamp_ms: float, debug: bool) -> bool:
        # CV может нагружать CPU: считаем в отдельном потоке, чтобы не блокировать event loop.
        result = await asyncio.to_thread(self.detect_gesture, list(self._frames))
        if debug and "diagnostics" in result:
            self.last_debug = GestureDebugEvent(timestamp_ms=timestamp_ms, diagnostics=result["diagnostics"])
        return result["gesture"] == GESTURE_SIX_SEVEN

    async def _touch(self) -> None:
        """Обновить last_activity_at, но не чаще раза в touch_interval_seconds."""
        now = self.clock()
        if now - self._last_touch_at < self.touch_interval_seconds:
            return
        if not await self.repository.touch_session(self.session_id):
            raise SessionNotActiveError
        self._last_touch_at = now
