// 情境圖補產的前端判斷（語言模型改版 docs/plans/lm-revamp.md C）
import type { Scene } from '../types';

/** 產生中超過這個時間沒完成，視為卡住，可以重新請求 */
export const SCENE_IMAGE_LEASE_MS = 10 * 60 * 1000;
/** 每次最多補產幾張（練習看圖題優先，情境補產數量小；盤點 S-3） */
export const SCENE_IMAGE_PER_RUN = 2;

type SceneImageFields = Pick<Scene, 'id' | 'imageStatus' | 'imageAttempts'> & Partial<Pick<Scene, 'imageUrl' | 'imageRequestedAt' | 'imageRetryAfter' | 'createdAt'>>;

export function needsSceneImage(scene: SceneImageFields, now: number): boolean {
  if (scene.imageUrl || scene.imageStatus === 'done' || scene.imageStatus === 'failed') return false;
  if (typeof scene.imageRetryAfter === 'number' && now < scene.imageRetryAfter) return false;
  if (scene.imageStatus === 'generating') {
    const at = Number(scene.imageRequestedAt);
    if (Number.isFinite(at) && now - at < SCENE_IMAGE_LEASE_MS) return false;
  }
  return true;
}

export function pickScenesForImage<T extends SceneImageFields>(scenes: T[], now: number, max: number = SCENE_IMAGE_PER_RUN): T[] {
  return scenes
    .filter(s => needsSceneImage(s, now))
    .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0))
    .slice(0, max);
}
