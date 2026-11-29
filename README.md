# Six-seven

Браузерная игра: камера помогает распознать жест Six-seven, после чего игрок получает очки и может посмотреть рейтинг.

## Запуск

Из корня репозитория запустите `docker compose up --build` и откройте
[игру](http://localhost:5173). Compose запускает фронтенд, backend и PostgreSQL.
На экране игры нажмите «Начать сессию» и разрешите доступ к камере.

## Модули

- [frontend](frontend/README.md) — React, TypeScript, Vite.
- [backend](backend/README.md) — FastAPI, WebSocket и доступ к данным.
- [cv](cv/README.md) — распознавание жеста по координатам от внешнего трекера.
- [docs](docs/) — архитектура и контракты.

Параметры распознавания описаны в [контракте Backend → CV](docs/contracts.md#backend--cv).
