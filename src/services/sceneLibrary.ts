// 情境庫（語言模型改版 docs/plans/lm-revamp.md C）：固定情境、教材情境、背景補產情境圖
// 畫面還不使用（第 ③ 批的情境接話才用），這裡只在背景累積資料
import { collection, doc, getDocs, limit, orderBy, query, runTransaction, writeBatch } from 'firebase/firestore';
import { db, auth, appId } from '../firebase';
import type { Scene } from '../types';
import { SCENE_CATALOG } from '../utils/sceneCatalog';
import { needsSceneImage, pickScenesForImage } from '../utils/sceneImage';
import { lastPracticeImageRequestAt } from './practiceImage';
import { buildCoverExcerpt } from '../utils/coverExcerpt';

const scenesPath = (uid: string) => `artifacts/${appId}/users/${uid}/scenes`;
const requireUid = () => {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('請先登入');
  return uid;
};

async function listScenes(uid: string): Promise<Scene[]> {
  const snap = await getDocs(collection(db, scenesPath(uid)));
  return snap.docs.map(d => ({ ...(d.data() as Omit<Scene, 'id'>), id: d.id }));
}

const newSceneFields = (now: number) => ({ imageStatus: 'none' as const, imageAttempts: 0, createdAt: now });

/** 補上缺少的固定情境（不覆蓋既有文件）；回傳新增幾個 */
export async function ensureSceneCatalog(now: number = Date.now()): Promise<number> {
  const uid = requireUid();
  const existing = new Set((await listScenes(uid)).map(s => s.id));
  const missing = SCENE_CATALOG.map((def, i) => ({ def, i })).filter(({ def }) => !existing.has(def.id));
  if (missing.length === 0) return 0;
  const batch = writeBatch(db);
  for (const { def, i } of missing) {
    const { id, ...rest } = def;
    batch.set(doc(db, scenesPath(uid), id), { ...rest, source: 'catalog', ...newSceneFields(now + i) });
  }
  await batch.commit();
  return missing.length;
}

/** 看圖題剛送出產圖時，情境圖先不補（練習優先） */
const PRACTICE_PRIORITY_MS = 2 * 60 * 1000;

/**
 * 背景補產情境圖：交易內確認仍需要、標記 generating＋租約後才送出請求。
 * 產圖描述由後端從資料庫讀取，不由前端傳送。回傳送出幾張。
 */
export async function requestSceneImages(now: number = Date.now()): Promise<number> {
  const user = auth.currentUser;
  if (!user) return 0;
  if (now - lastPracticeImageRequestAt() < PRACTICE_PRIORITY_MS) return 0;
  const uid = user.uid;
  const picks = pickScenesForImage(await listScenes(uid), now);
  let sent = 0;
  for (const scene of picks) {
    const ref = doc(db, scenesPath(uid), scene.id);
    const lease = `${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const claimed = await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) return false;
      const data = snap.data() as Scene;
      if (!needsSceneImage({ ...data, id: scene.id }, now)) return false;
      tx.update(ref, { imageStatus: 'generating', imageRequestedAt: now, imageLease: lease });
      return true;
    });
    if (!claimed) continue;
    const idToken = await user.getIdToken();
    fetch('/.netlify/functions/generate-scene-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken, sceneId: scene.id, lease }),
    }).catch(err => console.warn('[情境圖] 送出產圖請求失敗:', err));
    sent++;
  }
  if (sent) console.log(`[情境圖] 已送出 ${sent} 張產圖請求`);
  return sent;
}

const safeId = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);

/** 從最近 3 份跟讀教材產生 1～2 個情境（已產生過的教材不再送）；回傳新增幾個 */
export async function addMaterialScenes(now: number = Date.now()): Promise<number> {
  const user = auth.currentUser;
  if (!user) return 0;
  const uid = user.uid;
  const scenes = await listScenes(uid);
  const usedMaterials = new Set([...(scenes.map(s => s.materialId).filter(Boolean) as string[]), ...readMaterialsTried()]);
  const matSnap = await getDocs(query(collection(db, `artifacts/${appId}/users/${uid}/materials`), orderBy('createdAt', 'desc'), limit(3)));
  const materials = matSnap.docs
    .map(d => ({ id: d.id, data: d.data() as any }))
    .filter(m => !usedMaterials.has(m.id) && safeId(m.id))
    .map(m => ({
      id: m.id,
      title: String(m.data?.title || '').slice(0, 100),
      excerpt: buildCoverExcerpt((m.data?.sentences || []).filter((s: any) => !s?.deleted)),
    }))
    .filter(m => m.excerpt.trim());
  if (materials.length === 0) return 0;

  const idToken = await user.getIdToken();
  const res = await fetch('/.netlify/functions/ai-text', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${idToken}` },
    body: JSON.stringify({ task: 'materialScenes', payload: { materials, existingTitles: scenes.map(s => s.titleZh).slice(0, 200) } }),
  });
  if (!res.ok) throw new Error(`教材情境產生失敗 (HTTP ${res.status})`);
  const data = await res.json().catch(() => ({}));
  const items: any[] = Array.isArray(data?.scenes) ? data.scenes.slice(0, 2) : [];
  const existingIds = new Set(scenes.map(s => s.id));
  const batch = writeBatch(db);
  let added = 0;
  items.forEach((s, i) => {
    const mid = typeof s.materialId === 'string' && materials.some(m => m.id === s.materialId) ? s.materialId : materials[0].id;
    const id = `mat-${safeId(mid)}-${i}`;
    if (existingIds.has(id)) return;
    batch.set(doc(db, scenesPath(uid), id), {
      titleZh: s.titleZh, category: s.category, settingZh: s.settingZh, settingEn: s.settingEn,
      source: 'material', materialId: mid, ...newSceneFields(now + i),
    });
    added++;
  });
  // 這次送出的教材都記為已處理（記在本機）：沒產出情境的教材也不重複送
  markMaterialsTried(materials.map(m => m.id));
  if (added) await batch.commit();
  return added;
}

const TRIED_KEY = 'huanux.sceneMaterialsTried';
const DAY_KEY = 'huanux.sceneLibraryDay';
function readMaterialsTried(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(TRIED_KEY) || '[]');
    return Array.isArray(v) ? v.filter((x: unknown) => typeof x === 'string') : [];
  } catch { return []; }
}
function markMaterialsTried(ids: string[]) {
  try {
    const prev: string[] = JSON.parse(localStorage.getItem(TRIED_KEY) || '[]');
    localStorage.setItem(TRIED_KEY, JSON.stringify([...new Set([...prev, ...ids])].slice(-50)));
  } catch { /* 瀏覽器不允許儲存時略過 */ }
}

let started = false;
/** App 登入後呼叫：延遲一段時間再在背景跑（不搶啟動時的讀寫與看圖題產圖） */
export function startSceneLibraryBackground(delayMs: number = 90_000): void {
  if (started) return;
  started = true;
  setTimeout(async () => {
    try {
      await ensureSceneCatalog();
      let today = '';
      try { today = new Date().toISOString().slice(0, 10); } catch { /* 略過 */ }
      let ranToday = false;
      try { ranToday = localStorage.getItem(DAY_KEY) === today; } catch { /* 略過 */ }
      if (!ranToday) {
        try { localStorage.setItem(DAY_KEY, today); } catch { /* 略過 */ }
        await addMaterialScenes().catch(err => console.warn('[情境庫] 教材情境略過:', err?.message || err));
      }
      await requestSceneImages();
    } catch (err: any) {
      console.warn('[情境庫] 背景作業失敗（下次開啟 App 再試）:', err?.message || err);
    }
  }, delayMs);
}
