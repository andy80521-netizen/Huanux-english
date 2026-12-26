// 新造句子的欄位（語言模型改版 ④：取消分組；盤點 D-4、D-10）
/** 很遠的「下次可練」：萬一在 Netlify 退回上一版，舊今日複習不會把新句子全列為待練 */
export const FAR_FUTURE = Date.UTC(2099, 11, 31, 0, 0, 0);

export function newSentenceFields(now: number = Date.now(), rand: string = Math.random().toString(36).slice(2, 8)) {
  return { id: `s_${now}_${rand.replace(/[^a-z0-9]/gi, '').slice(0, 12)}`, mastery: 0, nextAvailableAt: FAR_FUTURE };
}
