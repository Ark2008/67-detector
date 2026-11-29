import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { DrawingUtils, HandLandmarker } from '@mediapipe/tasks-vision'
import { getSessionSocketUrl, startSession, stopSession, type GameSession, type Player } from '../services/api'
import { createHandLandmarker, handsForFrame, type HandLandmarkerLike } from '../services/handTracking'
import DetectionDebugPanel, { type CameraReading, type DetectionReading } from '../components/DetectionDebugPanel'

const DEBUG_AVAILABLE = import.meta.env.VITE_DETECTION_DEBUG === '1'
const TRACKING_FPS = 30
const TRACKING_INTERVAL_MS = 1000 / TRACKING_FPS

type SocketEvent =
  | { type: 'session_ready'; score: number; status: string }
  | { type: 'gesture_detected'; score: number }
  | { type: 'gesture_debug'; diagnostics: DetectionReading }
  | { type: 'session_state'; score: number; status: string }
  | { type: 'error'; code: string; message?: string }

export default function Game({ player }: { player: Player }) {
  const navigate = useNavigate()

  const [session, setSession] = useState<GameSession | null>(null)
  const sessionRef = useRef<GameSession | null>(null)
  const socketRef = useRef<WebSocket | null>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const overlayRef = useRef<HTMLCanvasElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const landmarkerRef = useRef<HandLandmarkerLike | null>(null)
  const cancelFrameRef = useRef<(() => void) | null>(null)
  const lastTimestampRef = useRef(0)
  const debugRef = useRef(false)
  const lastDebugAtRef = useRef(-Infinity)

  const [score, setScore] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [socketStatus, setSocketStatus] = useState('Не подключён')
  const [debugVisible, setDebugVisible] = useState(false)
  const [debugPaused, setDebugPaused] = useState(false)
  const [cameraReading, setCameraReading] = useState<CameraReading | null>(null)
  const [detectionReading, setDetectionReading] = useState<DetectionReading | null>(null)

  function toggleDebug() {
    debugRef.current = !debugVisible
    setDebugVisible(!debugVisible)
    setDebugPaused(false)
    setCameraReading(null)
    setDetectionReading(null)
  }

  function toggleDebugPause() {
    debugRef.current = debugPaused
    setDebugPaused(!debugPaused)
  }

  const [soundEnabled, setSoundEnabled] = useState(() => {
    try { return localStorage.getItem('six-seven-sound') !== 'off' }
    catch { return true }
  })
  const soundEnabledRef = useRef(soundEnabled)
  const [flash, setFlash] = useState(false)
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const musicRef = useRef<HTMLAudioElement | null>(null)

  function getMusic() {
    if (!musicRef.current) {
      const music = new Audio('/audio/gazan-67.mp3')
      music.loop = true
      music.volume = 0.45
      music.preload = 'auto'
      musicRef.current = music
    }
    return musicRef.current
  }

  function stopMusic() {
    const music = musicRef.current
    if (music) {
      music.pause()
      music.currentTime = 0
    }
  }

  function gestureEffect() {
    setFlash(true)
    if (flashTimer.current) clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => setFlash(false), 850)
    // Песня звучит во время сессии; на жест появляется визуальный эффект.
  }

  function toggleSound() {
    setSoundEnabled(previous => {
      const next = !previous
      soundEnabledRef.current = next
      try { localStorage.setItem('six-seven-sound', next ? 'on' : 'off') }
      catch { /* настройка действует до обновления */ }
      if (!next) {
        getMusic().pause()
      } else if (sessionRef.current) {
        void getMusic().play().catch(() => {
          setError('Браузер заблокировал музыку. Попробуй выключить и включить звук ещё раз.')
        })
      }
      return next
    })
  }

  function stopFrameLoop() {
    cancelFrameRef.current?.()
    cancelFrameRef.current = null
    const canvas = overlayRef.current
    canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height)
  }

  function stopCamera() {
    stopFrameLoop()

    streamRef.current?.getTracks().forEach(track => track.stop())
    streamRef.current = null

    landmarkerRef.current?.close()
    landmarkerRef.current = null

    if (videoRef.current) {
      videoRef.current.srcObject = null
    }
  }

  function stopSocket() {
    stopFrameLoop()

    const socket = socketRef.current
    socketRef.current = null

    if (socket && socket.readyState < WebSocket.CLOSING) {
      socket.close()
    }
  }

  useEffect(() => {
    return () => {
      stopSocket()
      stopCamera()
      if (flashTimer.current) clearTimeout(flashTimer.current)
      stopMusic()
      musicRef.current = null
    }
  }, [])

  function startFrameLoop(socket: WebSocket) {
    const video = videoRef.current

    if (!video || !landmarkerRef.current) {
      setError('Камера или MediaPipe не готовы')
      return
    }
    const canvas = overlayRef.current
    const context = canvas?.getContext('2d')
    const drawing = context ? new DrawingUtils(context) : null
    let lastVideoTime: number | null = null
    let nextFrameAt = -Infinity
    const hasVideoCallback = typeof video.requestVideoFrameCallback === 'function'
      && typeof video.cancelVideoFrameCallback === 'function'

    const queueFrame = () => {
      if (hasVideoCallback) {
        const id = video.requestVideoFrameCallback(sendFrame)
        cancelFrameRef.current = () => video.cancelVideoFrameCallback(id)
      } else {
        const id = requestAnimationFrame(now => sendFrame(now))
        cancelFrameRef.current = () => cancelAnimationFrame(id)
      }
    }

    function sendFrame(now: number, metadata?: VideoFrameCallbackMetadata) {
      cancelFrameRef.current = null
      if (socket.readyState !== WebSocket.OPEN || !video || !landmarkerRef.current) return

      const frameTime = (metadata?.mediaTime ?? video.currentTime) * 1000
      // Allow 1 ms of timestamp jitter without dropping an entire 30 FPS frame.
      if (frameTime + 1 >= nextFrameAt && video.readyState >= 2 && (
        lastVideoTime === null || frameTime > lastVideoTime
      )) {
        const frameInterval = lastVideoTime === null ? null : frameTime - lastVideoTime
        lastVideoTime = frameTime
        nextFrameAt = frameTime > nextFrameAt + TRACKING_INTERVAL_MS
          ? frameTime + TRACKING_INTERVAL_MS
          : nextFrameAt + TRACKING_INTERVAL_MS

        const result = landmarkerRef.current.detectForVideo(video, now)

        if (canvas && context && drawing) {
          if (canvas.width !== video.videoWidth) canvas.width = video.videoWidth
          if (canvas.height !== video.videoHeight) canvas.height = video.videoHeight
          context.clearRect(0, 0, canvas.width, canvas.height)
          for (const landmarks of result.landmarks) {
            drawing.drawConnectors(landmarks, HandLandmarker.HAND_CONNECTIONS, { color: '#d1ff68', lineWidth: 3 })
            drawing.drawLandmarks(landmarks, { color: '#ff68b4', radius: 4 })
          }
        }

        const timestamp = Math.max(Math.round(now), lastTimestampRef.current + 1)
        lastTimestampRef.current = timestamp
        const hands = handsForFrame(result)
        const debug = debugRef.current && now - lastDebugAtRef.current >= 250
        if (debug) {
          lastDebugAtRef.current = now
          setCameraReading({
            fps: frameInterval === null ? null : 1000 / frameInterval,
            sent: hands.length,
            hands: result.landmarks.map((_, index) => ({
              label: result.handedness[index]?.[0]?.categoryName ?? 'Unknown',
              score: result.handedness[index]?.[0]?.score ?? 0,
              world_points: result.worldLandmarks[index]?.length ?? 0,
            })),
          })
        }
        socket.send(JSON.stringify({
          type: 'frame',
          timestamp_ms: timestamp,
          hands,
          ...(debug ? { debug: true } : {}),
        }))
      }

      queueFrame()
    }

    queueFrame()
  }

  async function begin() {
    setBusy(true)
    setError('')
    setCameraReading(null)
    setDetectionReading(null)
    lastDebugAtRef.current = -Infinity

    try {
      // Запуск по нажатию кнопки помогает браузеру разрешить воспроизведение.
      if (soundEnabledRef.current) {
        void getMusic().play().catch(() => {
          setError('Не удалось воспроизвести музыку. Проверь файл public/audio/gazan-67.mp3.')
        })
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: { frameRate: { ideal: TRACKING_FPS, max: TRACKING_FPS } },
        audio: false,
      })

      streamRef.current = stream

      const video = videoRef.current
      if (!video) throw new Error('Видеоэлемент не найден')

      video.srcObject = stream
      await video.play()

      landmarkerRef.current = await createHandLandmarker()

      const result = await startSession(player.player_id)

      sessionRef.current = result
      setSession(result)
      setScore(result.score)

      const socket = new WebSocket(getSessionSocketUrl(result.session_id))
      socketRef.current = socket

      socket.onopen = () => {
        setSocketStatus('Соединение установлено, отправка координат активна')
        lastTimestampRef.current = 0
        startFrameLoop(socket)
      }

      socket.onmessage = event => {
        try {
          const message = JSON.parse(event.data) as SocketEvent
          if (message.type === 'gesture_debug' && debugRef.current) {
            setDetectionReading(message.diagnostics)
          }

          if (
            message.type === 'session_ready' ||
            message.type === 'gesture_detected' ||
            message.type === 'session_state'
          ) {
            setScore(message.score)
          }

          if (message.type === 'gesture_detected') {
            gestureEffect()
          }

          if (message.type === 'session_state' && message.status !== 'active') {
            setSession(null)
            sessionRef.current = null
            setSocketStatus('Сессия завершена')
            stopCamera()
            stopMusic()
          }

          if (message.type === 'error') {
            setError(`Ошибка WebSocket: ${message.message || message.code}`)
          }
        } catch {
          setError('Неверное сообщение от WebSocket')
        }
      }

      socket.onerror = () => setSocketStatus('Ошибка WebSocket')

      socket.onclose = () => {
        stopFrameLoop()
        setSocketStatus('Соединение закрыто')
      }
    } catch (err) {
      stopCamera()
      stopSocket()
      stopMusic()
      setError(err instanceof Error ? err.message : 'Не удалось начать сессию')
    } finally {
      setBusy(false)
    }
  }

  async function finish() {
    const active = sessionRef.current

    if (!active) {
      navigate('/rating')
      return
    }

    setBusy(true)
    setError('')

    try {
      const result = await stopSession(active.session_id)

      setScore(result.score)
      setSession(null)
      sessionRef.current = null

      stopSocket()
      stopCamera()
      stopMusic()

      navigate('/rating')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось завершить сессию')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="page game-page">
      <div className="game-layout">
        <div className="game-camera">
          <div className="camera-effect-wrap" style={{ position: 'relative' }}>
          <div className="camera-panel">
            <span className="camera-label">
              <span className="live-dot" /> Камера · MediaPipe
            </span>

            <div className="camera-preview">
              <video ref={videoRef} autoPlay muted playsInline />
              <canvas ref={overlayRef} aria-hidden="true" />
            </div>

            <span className="camera-caption">
              Координаты рук передаются на сервер через WebSocket.
            </span>
          </div>
          {flash && (
            <div className="gesture-flash" role="status" aria-live="polite">
              67! <small>+1</small>
            </div>
          )}
          </div>
          {DEBUG_AVAILABLE && (
            <section className="detection-debug-section">
              <div className="detection-debug-controls">
                <button type="button" aria-expanded={debugVisible} onClick={toggleDebug}>
                  {debugVisible ? 'Скрыть диагностику' : 'Показать диагностику'}
                </button>
                {debugVisible && session && (
                  <button type="button" aria-pressed={debugPaused} onClick={toggleDebugPause}>
                    {debugPaused ? 'Продолжить обновление' : 'Заморозить показания'}
                  </button>
                )}
              </div>
              {debugVisible && <DetectionDebugPanel camera={cameraReading} detection={detectionReading} />}
            </section>
          )}
        </div>

        <aside className="game-sidebar">
          <section className="stat-card score-card">
            <span className="eyebrow">СЧЁТ</span>
            <strong className="score-number">{score}</strong>
            <span className="muted">жестов за эту игру</span>
          </section>

          <section className="stat-card small-stats">
            <div>
              <span>Статус игры</span>
              <b>{session ? 'Активна' : 'Не запущена'}</b>
            </div>
            <div>
              <span>Соединение</span>
              <b>{socketStatus}</b>
            </div>
          </section>

          <section className="stat-card sound-card">
            <div>
              <b>Звук и музыка</b>
              <small>GAZAN — 67 (Six Seven)</small>
            </div>
            <button
              type="button"
              className={`toggle ${soundEnabled ? 'toggle--on' : ''}`}
              role="switch"
              aria-checked={soundEnabled}
              aria-label="Музыка в игре"
              onClick={toggleSound}
            >
              <span />
            </button>
          </section>

          <div className="side-buttons">
            {!session && (
              <button className="btn btn-primary" disabled={busy} onClick={begin}>
                {busy ? 'Запускаем…' : 'Начать сессию'}
              </button>
            )}

            <button
              className="btn btn-secondary"
              disabled
              title="Сброс счёта не предусмотрен текущим API"
            >
              Сбросить счёт
            </button>

            <button className="btn btn-primary" onClick={finish} disabled={busy}>
              {session ? 'Завершить игру' : 'В рейтинг'}
            </button>
          </div>

          {error && <p role="alert" className="form-error">{error}</p>}

          <p className="sidebar-footnote">
            Камера и MediaPipe передают координаты рук на backend.
          </p>
        </aside>
      </div>
    </main>
  )
}
