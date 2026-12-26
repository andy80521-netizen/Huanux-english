import { doc, runTransaction } from 'firebase/firestore';
import { db, auth, appId } from '../firebase';
import { PatternExampleSentence, PatternReview } from '../types';
import { firstReviewIfNeeded } from '../utils/patternReview';
import { getUsageCount, nextBadgeTierEarned } from '../utils/patternStage';

// 注意：mutate 可能因 transaction 重試而被呼叫多次，mutate 不可有副作用
export async function updatePatternSentences(
  patternId: string,
  mutate: (sentences: PatternExampleSentence[]) => PatternExampleSentence[] | null
): Promise<PatternExampleSentence[] | null> {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    throw new Error('請先登入');
  }

  const patternRef = doc(db, `artifacts/${appId}/users/${uid}/languagePatterns/${patternId}`);

  return await runTransaction(db, async (tx) => {
    const snap = await tx.get(patternRef);
    if (!snap.exists()) {
      throw new Error('找不到這個句型');
    }

    const data = snap.data();
    const current: PatternExampleSentence[] = (data?.exampleSentences || []).map((s: PatternExampleSentence) => ({ ...s }));
    // 呼叫端可能原地修改 current（例如 sentences.push），所以「修改前」要在 mutate 之前另存快照（Codex 審查 P1）
    const before = current.map(s => ({ ...s }));
    const next = mutate(current);

    if (next === null) {
      return null;
    }

    // 語言模型改版：造完第一句（已檢查句數 0→1）且還沒有 review → 同一筆交易寫入「隔天到期」（docs/plans/lm-revamp.md A）
    const firstReview = firstReviewIfNeeded(before, next, data?.review as PatternReview | undefined, Date.now());
    // 活用度跨過門檻 → 記錄勳章（只升不降；語言模型改版 ④）
    // 寫入前已達到的門檻也一起補記（舊句型沒有 badgeTierEarned；之後就算句數下降也不收回）
    const usageAfter = Math.max(
      getUsageCount({ exampleSentences: before, appliedCount: data?.appliedCount }),
      getUsageCount({ exampleSentences: next, appliedCount: data?.appliedCount }),
    );
    const tier = nextBadgeTierEarned(data?.badgeTierEarned, usageAfter);
    tx.update(patternRef, { exampleSentences: next, ...(firstReview ? { review: firstReview } : {}), ...(tier ? { badgeTierEarned: tier } : {}) });
    return next;
  });
}
