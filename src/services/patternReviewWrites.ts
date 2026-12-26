// 情境接話／複述的判定寫入（語言模型改版 docs/plans/lm-revamp.md A、D）
// 同一輪用到的多個句型用一個交易更新；只碰 appliedCount、review 兩個欄位；找不到的句型（已刪除）略過
import { doc, runTransaction } from 'firebase/firestore';
import { db, auth, appId } from '../firebase';
import { computePatternResultUpdate, mergePatternResults, type PatternUseResult } from '../utils/patternReview';
import { getUsageCount, nextBadgeTierEarned } from '../utils/patternStage';

export interface PatternResultInput {
  patternId: string;
  result: PatternUseResult;
}

/**
 * 寫入一輪的判定結果。now 在呼叫當下取得（不用畫面記住的日期），anchor＝REVAMP_START。
 * 回傳實際寫入的句型 id（已套用過同一 turnId 或找不到的句型不在其中）。
 */
export async function recordPatternResults(
  results: PatternResultInput[],
  turnId: string,
  anchor: number,
  now: number = Date.now(),
): Promise<string[]> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('請先登入');
  if (results.length === 0) return [];
  // 同一句型出現多次 → 先合併（否則後一筆 update 會蓋掉前一筆）
  const refs = mergePatternResults(results).map(r => ({ ...r, ref: doc(db, `artifacts/${appId}/users/${uid}/languagePatterns/${r.patternId}`) }));

  return await runTransaction(db, async (tx) => {
    // 交易內先全部讀完再寫（Firestore 規定）
    const snaps = await Promise.all(refs.map(r => tx.get(r.ref)));
    const written: string[] = [];
    refs.forEach((r, i) => {
      const snap = snaps[i];
      if (!snap.exists()) return;
      const data = snap.data() as any;
      const update = computePatternResultUpdate({ ...data, id: r.patternId }, { result: r.result, turnId }, now, anchor);
      if (!update) return;
      // 活用度跨過門檻 → 記錄勳章（只升不降；語言模型改版 ④）
      const tier = nextBadgeTierEarned(data.badgeTierEarned, getUsageCount({ exampleSentences: data.exampleSentences, appliedCount: update.appliedCount }));
      tx.update(r.ref, { appliedCount: update.appliedCount, review: update.review, ...(tier ? { badgeTierEarned: tier } : {}) });
      written.push(r.patternId);
    });
    return written;
  });
}
