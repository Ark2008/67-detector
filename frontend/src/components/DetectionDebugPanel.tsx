import type { ReactNode } from 'react'

export type HandReading = { label: string; score: number; world_points: number }

export type CameraReading = {
  hands: HandReading[]
  sent: number
  fps: number | null
}

export type DetectionReading = {
  reason: string
  detected: boolean
  received_hands: HandReading[]
  window_frames: number
  sample_count: number
  sample_duration_s: number
  palm_up_scores: [number, number] | null
  smoothed_palm_scores: [number, number] | null
  hand_motion: [number, number] | null
  x_separation: number | null
  relative_motion: number
  switches: number
  correlation: number | null
  config: {
    palm_check: string
    palm_normal_sign: number
    min_palm_up_score: number
    palm_smoothing_s: number
    max_palm_gap_s: number
    max_gap_s: number
    window_s: number
    min_samples: number
    min_observation_s: number
    min_x_separation: number
    min_hand_motion: number
    min_relative_motion: number
    min_switches: number
    min_switch_interval_s: number
    max_correlation: number
  }
}

const reasonLabels: Record<string, string> = {
  need_two_hands: 'Нужны две руки',
  temporary_hand_loss: 'Одна или обе руки временно потеряны',
  missing_palm_data: 'Не хватает 3D-точек ладони',
  hands_too_close: 'Руки слишком близко по горизонтали',
  palms_not_up: 'Ладони должны смотреть вверх и быть ближе к горизонтали',
  temporary_palm_mismatch: 'Поза ладоней временно не проходит порог',
  palm_outlier_ignored: 'Поза на текущем кадре не прошла порог',
  unstable_palm_orientation: 'Слишком мало кадров с подходящей позой',
  collecting_frames: 'Набирается окно наблюдений',
  insufficient_motion: 'Амплитуда движения слишком мала',
  not_opposite_motion: 'Кисти не движутся в противоположных направлениях',
  waiting_for_alternations: 'Недостаточно смен направления',
  gesture_67: 'Жест распознан',
  gesture_67_partial: 'Жест засчитан при временной потере руки',
}

const number = (value: number | null, digits = 2) => value === null ? '—' : value.toFixed(digits)
const pair = (value: [number, number] | null, digits = 2) =>
  value === null ? '—' : `${number(value[1], digits)} / ${number(value[0], digits)}`
const angle = (score: number) => Math.acos(Math.max(-1, Math.min(1, score))) * 180 / Math.PI
const atLeast = (value: number | null, minimum: number) => value === null ? null : value >= minimum
const bothAtLeast = (values: [number, number] | null, minimum: number) =>
  values === null ? null : values.every(value => value >= minimum)

function CheckedValue({ passes, children }: { passes: boolean | null; children: ReactNode }) {
  const state = passes === null ? 'pending' : passes ? 'pass' : 'fail'
  const title = passes === null ? 'Пока не оценено' : passes ? 'Условие выполнено' : 'Условие не выполнено'
  return (
    <span className="detection-check" data-state={state}>
      <span className="detection-check-mark" role="img" aria-label={title} title={title}>
        {passes === null ? '·' : passes ? '✓' : '×'}
      </span>
      <span>{children}</span>
    </span>
  )
}

function hands(readings: HandReading[]) {
  return readings.length === 0
    ? '0'
    : readings.map(hand => `${hand.label} ${number(hand.score)} · 3D: ${hand.world_points}`).join(' | ')
}

export default function DetectionDebugPanel({ camera, detection }: {
  camera: CameraReading | null
  detection: DetectionReading | null
}) {
  const config = detection?.config
  const countedSwitches = detection?.reason === 'waiting_for_alternations' || detection?.detected
  const trackedHandsPass = detection && (
    detection.reason === 'gesture_67_partial' || (
      detection.received_hands.length === 2
      && detection.received_hands.every(hand => hand.score >= 0.5 && hand.world_points === 21)
    )
  )

  return (
    <div className="detection-debug" aria-label="Параметры детектора">
      <dl>
        <dt>MediaPipe</dt>
        <dd>{camera ? hands(camera.hands) : 'Ожидание камеры'}</dd>
        <dt>Отправлено в последнем замере</dt>
        <dd>{camera ? `${camera.sent} из ${camera.hands.length} рук · ${number(camera.fps, 1)} FPS` : '—'}</dd>
        <dt>Получено сервером</dt>
        <dd><CheckedValue passes={trackedHandsPass}>{detection ? hands(detection.received_hands) : 'Ожидание данных с сервера'}</CheckedValue></dd>
        {detection && config && (
          <>
            <dt>Состояние</dt>
            <dd><CheckedValue passes={detection.detected}>
              <strong>{reasonLabels[detection.reason] ?? detection.reason}</strong> <code>{detection.reason}</code>
            </CheckedValue></dd>
            <dt>Режим, знак нормали</dt>
            <dd>{config.palm_check} · {config.palm_normal_sign}</dd>
            <dt>Ладони вверх, сырые</dt>
            <dd><CheckedValue passes={bothAtLeast(detection.palm_up_scores, config.min_palm_up_score)}>
              {pair(detection.palm_up_scores)} · нужно ≥ {number(config.min_palm_up_score)}
            </CheckedValue></dd>
            <dt>Ладони вверх, сглаженные</dt>
            <dd><CheckedValue passes={bothAtLeast(detection.smoothed_palm_scores, config.min_palm_up_score)}>
              {pair(detection.smoothed_palm_scores)} · окно {number(config.palm_smoothing_s)} с · допуск {number(config.max_palm_gap_s)} с
            </CheckedValue></dd>
            <dt>Угол от позы ладонью вверх</dt>
            <dd><CheckedValue passes={bothAtLeast(detection.palm_up_scores, config.min_palm_up_score)}>
              {detection.palm_up_scores
                ? `${number(angle(detection.palm_up_scores[1]), 0)}° / ${number(angle(detection.palm_up_scores[0]), 0)}°`
                : '—'} · нужно ≤ {number(angle(config.min_palm_up_score), 0)}°
            </CheckedValue></dd>
            <dt>Допуск потери трекинга</dt>
            <dd>{number(config.max_gap_s)} с</dd>
            <dt>Разнос рук по горизонтали</dt>
            <dd><CheckedValue passes={atLeast(detection.x_separation, config.min_x_separation)}>
              {number(detection.x_separation, 3)} · нужно ≥ {number(config.min_x_separation, 3)}
            </CheckedValue></dd>
            <dt>Кадры и время в окне</dt>
            <dd className="detection-check-group">
              <CheckedValue passes={atLeast(detection.sample_count, config.min_samples)}>
                {detection.sample_count} из {detection.window_frames} · нужно ≥ {config.min_samples}
              </CheckedValue>
              <CheckedValue passes={atLeast(detection.sample_duration_s, config.min_observation_s)}>
                {number(detection.sample_duration_s, 3)} с · нужно ≥ {number(config.min_observation_s, 3)} с · история до {number(config.window_s, 1)} с
              </CheckedValue>
            </dd>
            <dt>Амплитуда кистей</dt>
            <dd><CheckedValue passes={bothAtLeast(detection.hand_motion, config.min_hand_motion)}>
              {pair(detection.hand_motion, 3)} · нужно ≥ {number(config.min_hand_motion, 3)}
            </CheckedValue></dd>
            <dt>Относительная амплитуда</dt>
            <dd><CheckedValue passes={atLeast(detection.hand_motion ? detection.relative_motion : null, config.min_relative_motion)}>
              {number(detection.hand_motion ? detection.relative_motion : null, 3)} · нужно ≥ {number(config.min_relative_motion, 3)}
            </CheckedValue></dd>
            <dt>Корреляция движения</dt>
            <dd><CheckedValue passes={detection.correlation === null
              ? detection.reason === 'not_opposite_motion' ? false : null
              : detection.correlation <= config.max_correlation}>
              {number(detection.correlation)} · нужно ≤ {number(config.max_correlation)}
            </CheckedValue></dd>
            <dt>Смены фаз</dt>
            <dd><CheckedValue passes={atLeast(countedSwitches ? detection.switches : null, config.min_switches)}>
              {countedSwitches ? detection.switches : '—'} · нужно ≥ {config.min_switches}, интервал ≥ {Math.round(config.min_switch_interval_s * 1000)} мс
            </CheckedValue></dd>
          </>
        )}
      </dl>
      <p>Зелёный ✓ — условие выполнено, красный × — не выполнено, серый — ещё не оценено. Пары значений идут слева направо по зеркальному видео.</p>
    </div>
  )
}
