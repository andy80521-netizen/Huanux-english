// 情境庫背景產圖（語言模型改版 docs/plans/lm-revamp.md C）
// 驗證 ID Token、只寫該使用者的 scenes 文件；產圖描述從資料庫讀（不信任前端）；租約相符才產、才寫回
import { verifyRealUserToken } from '../shared/auth';
import { generateCloudflareImage, CloudflareImageError, type CloudflareErrorKind } from '../shared/cloudflareImage';
import { applySceneImageFailure, buildScenePrompt } from '../shared/sceneImage';

export const config = { background: true };

const APP_ID = 'huan-power-english';
const PROJECT_ID = 'huanux-english';
const BUCKET = 'huanux-english.firebasestorage.app';
const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const LEASE_PATTERN = /^[A-Za-z0-9-]{1,40}$/;

const docUrl = (uid: string, sceneId: string) =>
    `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/artifacts/${APP_ID}/users/${uid}/scenes/${sceneId}`;

type SceneSnap = { fields: Record<string, any>; updateTime: string };

async function readScene(uid: string, sceneId: string, idToken: string): Promise<SceneSnap | null> {
    const res = await fetch(docUrl(uid, sceneId), { headers: { 'Authorization': `Bearer ${idToken}` } });
    if (!res.ok) {
        console.warn(`[情境圖] 讀取情境失敗 (${res.status})`);
        return null;
    }
    const data = await res.json();
    if (!data?.fields || !data?.updateTime) return null;
    return { fields: data.fields, updateTime: data.updateTime };
}

const str = (f: any) => (typeof f?.stringValue === 'string' ? f.stringValue : '');
const num = (f: any) => Number(f?.integerValue ?? f?.doubleValue ?? 0) || 0;

/** 暫時性的狀態（連線失敗、限流、5xx）：退避重試、不計入失敗次數 */
const isTransientStatus = (status: number) => status === 0 || status === 408 || status === 429 || status >= 500;

/** 以 updateTime 為前提只更新指定欄位；回傳 HTTP 狀態（連線失敗為 0） */
async function patchSceneStatus(uid: string, sceneId: string, idToken: string, updateTime: string, fields: Record<string, any>): Promise<number> {
    const mask = Object.keys(fields).map(k => `updateMask.fieldPaths=${k}`).join('&');
    let res: Response;
    try {
        res = await fetch(`${docUrl(uid, sceneId)}?${mask}&currentDocument.updateTime=${encodeURIComponent(updateTime)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${idToken}` },
        body: JSON.stringify({ fields }),
        });
    } catch {
        return 0;
    }
    if (!res.ok) console.warn(`[情境圖] 寫回失敗 (${res.status}):`, (await res.text().catch(() => '')).slice(0, 200));
    return res.status;
}

async function patchScene(uid: string, sceneId: string, idToken: string, updateTime: string, fields: Record<string, any>): Promise<boolean> {
    const status = await patchSceneStatus(uid, sceneId, idToken, updateTime, fields);
    return status >= 200 && status < 300;
}

async function deleteStorageFile(storagePath: string, idToken: string): Promise<void> {
    await fetch(`https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(storagePath)}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Firebase ${idToken}` },
    }).catch(err => console.warn('[情境圖] 刪除圖片失敗:', err));
}

/** 重新讀取確認租約仍是自己的（另一台裝置可能在逾時後接手） */
async function stillOwned(uid: string, sceneId: string, idToken: string, lease: string): Promise<SceneSnap | null> {
    const snap = await readScene(uid, sceneId, idToken);
    if (!snap) return null;
    if (str(snap.fields.imageStatus) !== 'generating' || str(snap.fields.imageLease) !== lease || str(snap.fields.imageUrl)) return null;
    return snap;
}

export default async (req: Request) => {
    if (req.method !== 'POST') return new Response(null, { status: 200 });
    let payload: any;
    try {
        payload = await req.json();
    } catch {
        return new Response(null, { status: 200 });
    }
    const { idToken, sceneId, lease } = payload || {};
    if (
        typeof idToken !== 'string' || !idToken ||
        typeof sceneId !== 'string' || !ID_PATTERN.test(sceneId) ||
        typeof lease !== 'string' || !LEASE_PATTERN.test(lease)
    ) {
        console.error('[情境圖] 參數不符合規定');
        return new Response(null, { status: 200 });
    }
    const authResult = await verifyRealUserToken(idToken);
    if ('error' in authResult) {
        console.error('[情境圖] 登入驗證失敗:', authResult.error);
        return new Response(null, { status: 200 });
    }
    const uid = authResult.uid;

    const snap = await stillOwned(uid, sceneId, idToken, lease);
    if (!snap) {
        console.log('[情境圖] 情境不存在、已有圖或租約不符，略過');
        return new Response(null, { status: 200 });
    }
    const settingEn = str(snap.fields.settingEn).trim();
    if (!settingEn) {
        await patchScene(uid, sceneId, idToken, snap.updateTime, { imageStatus: { stringValue: 'failed' } });
        return new Response(null, { status: 200 });
    }

    // 產圖之外的失敗（上傳、寫回）：計入失敗次數，避免規則擋住時無限重產、吃掉看圖題共用的免費額度（審查子代理 🟠）
    const recordFailure = async (kind: CloudflareErrorKind | 'store', at: SceneSnap) => {
        const next = applySceneImageFailure({ imageAttempts: num(at.fields.imageAttempts) }, kind, Date.now());
        await patchScene(uid, sceneId, idToken, at.updateTime, {
            imageStatus: { stringValue: next.imageStatus },
            imageAttempts: { integerValue: String(next.imageAttempts) },
            imageRetryAfter: { integerValue: String(next.imageRetryAfter) },
        });
    };

    let image: Buffer;
    try {
        image = (await generateCloudflareImage(buildScenePrompt(settingEn), 4)).data;
    } catch (err: any) {
        const kind: CloudflareErrorKind = err instanceof CloudflareImageError ? err.kind : 'transient';
        console.warn(`[情境圖] 產圖失敗（${kind}）:`, err?.message || err);
        await recordFailure(kind, snap);
        return new Response(null, { status: 200 });
    }

    const storagePath = `artifacts/${APP_ID}/users/${uid}/sceneImages/${sceneId}_${Date.now()}.jpg`;
    let imageUrl = '';
    let uploadStatus = 0;
    try {
        const up = await fetch(`https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o?uploadType=media&name=${encodeURIComponent(storagePath)}`, {
            method: 'POST',
            headers: { 'Authorization': `Firebase ${idToken}`, 'Content-Type': 'image/jpeg' },
            body: image,
        });
        uploadStatus = up.status;
        if (!up.ok) throw new Error(`Storage 上傳失敗 (${up.status})`);
        const token = String((await up.json())?.downloadTokens || '').split(',')[0].trim();
        imageUrl = `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(storagePath)}?alt=media&token=${token}`;
    } catch (err: any) {
        console.error('[情境圖] 上傳圖片失敗:', err?.message || err);
        // 連線失敗、限流、5xx → 暫時錯誤（不計次）；規則拒絕等其他錯誤才計次（Codex 第 2 輪）
        const at = await stillOwned(uid, sceneId, idToken, lease);
        if (at) await recordFailure(isTransientStatus(uploadStatus) ? 'transient' : 'store', at);
        return new Response(null, { status: 200 });
    }

    // 產圖期間文件可能被改過：重新讀取確認租約，再以新的 updateTime 寫回；最多 3 次
    let current: SceneSnap | null = snap;
    let failKind: 'transient' | 'store' | null = null;
    for (let attempt = 1; attempt <= 3 && current; attempt++) {
        const status = await patchSceneStatus(uid, sceneId, idToken, current.updateTime, {
            imageUrl: { stringValue: imageUrl },
            imagePath: { stringValue: storagePath },
            imageStatus: { stringValue: 'done' },
        });
        if (status >= 200 && status < 300) {
            console.log(`[情境圖] 完成：${sceneId}`);
            return new Response(null, { status: 200 });
        }
        if (status === 409 || status === 412) {
            // 前提不符（文件被改過）：重新讀取，租約仍是自己的才再試
            const again = await stillOwned(uid, sceneId, idToken, lease);
            if (!again) { current = null; break; }
            current = again;
            failKind = 'store';
            continue;
        }
        failKind = isTransientStatus(status) ? 'transient' : 'store';
        break;
    }
    // 寫入結果不確定時（例如已提交但回應前斷線），刪檔前先確認文件沒有引用這張圖；讀不到就保留圖片（Codex 第 3 輪）
    const latest = await readScene(uid, sceneId, idToken);
    if (!latest) {
        console.warn('[情境圖] 無法確認寫回結果，保留已上傳的圖片');
        return new Response(null, { status: 200 });
    }
    if (str(latest.fields.imagePath) === storagePath) {
        console.log(`[情境圖] 完成（寫回已生效）：${sceneId}`);
        return new Response(null, { status: 200 });
    }
    console.log('[情境圖] 未寫回（租約已被接手或寫入失敗），刪除剛上傳的圖片');
    const owned = str(latest.fields.imageStatus) === 'generating' && str(latest.fields.imageLease) === lease && !str(latest.fields.imageUrl);
    if (owned && failKind) await recordFailure(failKind, latest);
    await deleteStorageFile(storagePath, idToken);
    return new Response(null, { status: 200 });
};
