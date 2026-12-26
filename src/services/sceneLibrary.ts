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
  const usedMaterials = new Set([...(scenes.map(s => s.materialId).filter(Boolean) as string[]), ...readMaterialsTried(uid)]);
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
  let added = 0;
  for (let i = 0; i < items.length; i++) {
    const s = items[i];
    const mid = typeof s.materialId === 'string' && materials.some(m => m.id === s.materialId) ? s.materialId : materials[0].id;
    const ref = doc(db, scenesPath(uid), `mat-${safeId(mid)}-${i}`);
    // 兩台裝置同時產生時，後寫的不可蓋掉先寫那台的產圖狀態 → 交易內只在不存在時建立
    const created = await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists()) return false;
      tx.set(ref, {
        titleZh: s.titleZh, category: s.category, settingZh: s.settingZh, settingEn: s.settingEn,
        source: 'material', materialId: mid, ...newSceneFields(now + i),
      });
      return true;
    });
    if (created) added++;
  }
  // 寫入成功後才記為已處理（記在本機、依帳號分開）：沒產出情境的教材也不重複送
  markMaterialsTried(uid, materials.map(m => m.id));
  return added;
}

const triedKey = (uid: string) => `huanux.sceneMaterialsTried.${uid}`;
const dayKey = (uid: string) => `huanux.sceneLibraryDay.${uid}`;
function readMaterialsTried(uid: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(triedKey(uid)) || '[]');
    return Array.isArray(v) ? v.filter((x: unknown) => typeof x === 'string') : [];
  } catch { return []; }
}
function markMaterialsTried(uid: string, ids: string[]) {
  try {
    localStorage.setItem(triedKey(uid), JSON.stringify([...new Set([...readMaterialsTried(uid), ...ids])].slice(-50)));
  } catch { /* 瀏覽器不允許儲存時略過 */ }
}

/** 背景補產間隔：開著 App 時持續小批補產（Codex 審查：只跑一次無法累積到 30 張、額度隔天也不會恢復） */
export const SCENE_BACKGROUND_INTERVAL_MS = 15 * 60 * 1000;

const isCurrentRealUser = (uid: string) => {
  const u = auth.currentUser;
  return !!u && !u.isAnonymous && u.uid === uid;
};

/**
 * App 登入（正式帳號）後呼叫：延遲一段時間後補固定情境、每天一次教材情境，之後每 15 分鐘補產一小批情境圖。
 * 回傳停止函式（登出、換帳號時呼叫）；每次執行前都確認目前帳號仍是同一個正式帳號。
 */
export function startSceneLibraryBackground(uid: string, delayMs: number = 90_000): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let first = true;
  const tick = async () => {
    if (stopped || !isCurrentRealUser(uid)) return;
    try {
      if (first) {
        await ensureSceneCatalog();
        first = false;   // 成功才標記；網路錯誤時下一輪再補（Gemini 第 2 輪）
        const today = new Date().toISOString().slice(0, 10);
        let ranToday = false;
        try { ranToday = localStorage.getItem(dayKey(uid)) === today; } catch { /* 略過 */ }
        if (!ranToday) {
          const n = await addMaterialScenes().catch(err => { console.warn('[情境庫] 教材情境略過:', err?.message || err); return -1; });
          if (n >= 0) { try { localStorage.setItem(dayKey(uid), today); } catch { /* 略過 */ } }
        }
      }
      if (!stopped && isCurrentRealUser(uid)) await requestSceneImages();
    } catch (err: any) {
      console.warn('[情境庫] 背景作業失敗（稍後再試）:', err?.message || err);
    } finally {
      if (!stopped) timer = setTimeout(tick, SCENE_BACKGROUND_INTERVAL_MS);
    }
  };
  timer = setTimeout(tick, delayMs);
  return () => { stopped = true; if (timer) clearTimeout(timer); };
}
