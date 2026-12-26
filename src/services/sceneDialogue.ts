// 情境接話的前端呼叫與寫入（語言模型改版 docs/plans/lm-revamp.md A、D）
import { collection, doc, getDocs, setDoc, updateDoc } from 'firebase/firestore';
import { db, auth, appId } from '../firebase';
import type { Scene } from '../types';
import type { JudgeRes, OpenerRes, SceneGameDeps, TurnLog } from '../utils/sceneGame';

const base = (uid: string) => `artifacts/${appId}/users/${uid}`;
const requireUser = () => {
  const u = auth.currentUser;
  if (!u) throw new Error('請先登入');
  return u;
};

/** ai-text 呼叫；後端最壞約 30 秒，前端等 40 秒（審查子代理：前端不可比後端先放棄） */
async function callSceneTask<T>(task: 'sceneOpener' | 'sceneTurn', payload: any): Promise<T> {
  const user = requireUser();
  const idToken = await user.getIdToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 40_000);
  try {
    const res = await fetch('/.netlify/functions/ai-text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
      body: JSON.stringify({ task, payload }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `AI 暫時無法使用（${res.status}）`);
    return data as T;
  } catch (err: any) {
    if (err?.name === 'AbortError') throw new Error('AI 回應太久，按「繼續」再試一次');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export const requestSceneOpener: SceneGameDeps['opener'] = (req) => callSceneTask<OpenerRes>('sceneOpener', {
  scene: req.scene, lineType: req.lineType,
  targets: req.targets.map(({ id, ...t }) => t),
});

export const requestSceneTurn: SceneGameDeps['judge'] = (req) => callSceneTask<JudgeRes>('sceneTurn', {
  ...req,
  candidates: req.candidates.map(({ id, ...c }) => c),
  targets: req.targets.map(({ id, ...t }) => t),
});

export async function loadScenes(): Promise<Scene[]> {
  const u = requireUser();
  const snap = await getDocs(collection(db, `${base(u.uid)}/scenes`));
  return snap.docs.map(d => ({ ...(d.data() as Omit<Scene, 'id'>), id: d.id }));
}

export async function markSceneUsed(sceneId: string): Promise<void> {
  const u = requireUser();
  await updateDoc(doc(db, `${base(u.uid)}/scenes`, sceneId), { lastUsedAt: Date.now() });
}

/** 接話紀錄：sceneSessions/{sessionId}（每輪覆寫整份；逐字稿永久保存，擁有者決定 6） */
export async function saveSceneSession(sessionId: string, data: { startedAt: number; auto: boolean; turns: TurnLog[]; finished: boolean }): Promise<void> {
  const u = requireUser();
  const clean = JSON.parse(JSON.stringify(data));   // 去掉 undefined（Firestore 不接受）
  await setDoc(doc(db, `${base(u.uid)}/sceneSessions`, sessionId.replace(/[^A-Za-z0-9_-]/g, '_')), { ...clean, updatedAt: Date.now() });
}

/** 存進句庫：languagePatterns/{id}/usages/{turnId}_{patternId}，setDoc 重複按只會有一筆（盤點 F-7） */
export async function saveSceneUsage(u: { turnId: string; patternId: string; text: string; sceneId: string }): Promise<void> {
  const user = requireUser();
  const id = `${u.turnId}_${u.patternId}`.replace(/[^A-Za-z0-9_-]/g, '_');
  await setDoc(doc(db, `${base(user.uid)}/languagePatterns/${u.patternId}/usages`, id), {
    text: u.text, turnId: u.turnId, sceneId: u.sceneId, source: 'sceneDialogue', createdAt: Date.now(),
  });
}
