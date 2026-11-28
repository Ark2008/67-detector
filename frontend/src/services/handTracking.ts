import { FilesetResolver, HandLandmarker, type HandLandmarkerResult } from '@mediapipe/tasks-vision'

export type HandLandmarkerLike = Pick<HandLandmarker, 'detectForVideo' | 'close'>

const VISION_VERSION = '1.2.3'
const LOCAL_ASSETS = import.meta.env.VITE_MEDIAPIPE_ASSET_BASE
const WASM_URL = LOCAL_ASSETS
  ? `${LOCAL_ASSETS}/wasm`
  : `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VISION_VERSION}/wasm`
const MODEL_URL = LOCAL_ASSETS
  ? `${LOCAL_ASSETS}/hand_landmarker.task`
  : 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task'

type Point = { x: number; y: number; z: number }
type Side = 'Left' | 'Right'
type TrackedHand = {
  handedness: Side
  score: number
  landmarks: Point[]
  world_landmarks?: Point[]
}

export function handsForFrame(result: HandLandmarkerResult): TrackedHand[] {
  const bySide = new Map<Side, TrackedHand>()
  const withinImage = (value: number) => Math.max(0, Math.min(1, value))
  result.landmarks.forEach((points, index) => {
    const category = result.handedness[index]?.[0]
    const side = category?.categoryName
    if (!category || (side !== 'Left' && side !== 'Right')) return
    const previous = bySide.get(side)
    if (previous && previous.score >= category.score) return
    bySide.set(side, {
      handedness: side,
      score: category.score,
      landmarks: points.map(({ x, y, z }) => ({ x: withinImage(x), y: withinImage(y), z })),
      world_landmarks: result.worldLandmarks[index]?.map(({ x, y, z }) => ({ x, y, z })),
    })
  })
  return [...bySide.values()]
}

export async function createHandLandmarker(): Promise<HandLandmarkerLike> {
  const vision = await FilesetResolver.forVisionTasks(WASM_URL)
  const options = {
    baseOptions: { modelAssetPath: MODEL_URL },
    runningMode: 'VIDEO' as const,
    numHands: 2,
    minHandDetectionConfidence: 0.55,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  }
  try {
    return await HandLandmarker.createFromOptions(vision, { ...options, baseOptions: { ...options.baseOptions, delegate: 'GPU' } })
  } catch {
    // CPU fallback for devices/browsers without a compatible GPU delegate.
    return HandLandmarker.createFromOptions(vision, options)
  }
}
