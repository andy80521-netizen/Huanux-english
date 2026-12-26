// ===== 啟蒙的開始:教材 =====
export interface MaterialSentence {
  id: string;
  text: string;              // 英文句子
  translation?: string;      // 中文翻譯（可由 Gemini 匯入時一併產生）
  startTime: number;         // 秒，對應 mp3 時間軸
  endTime: number;
  lowConfidence?: boolean;
  needsReview?: boolean;  // 時間軸校驗:跟音量分析的真實停頓點誤差過大,建議使用者複核
  mastery: number;           // 沿用現有 mastery 累加機制
  // 【v3.11】內容／流暢度／總分；舊資料的 pronunciation、stress 保留，改為選填以相容讀取
  lastScores?: { content?: number; fluency: number; total: number; pronunciation?: number; stress?: number };
  extracted?: boolean;  // 是否已萃取過語言模型句型
  deleted?: boolean;         // 已存檔教材的句子標記刪除（可復原），練習、進度、列表皆略過
  // 【PR-G】已存教材第一次修改時間時另存的原始時間，供「還原原始時間」；沒改過或改回原值時不存在
  originalStartTime?: number;
  originalEndTime?: number;
}

export type CoverStyle = 'photo' | 'anime';

export interface Material {
  id: string;
  title: string;
  course: string;
  sourceText: string;        // 原始匯入文字（Gemini 摘要拆句前的全文）
  audioUrl: string;          // Firebase Storage 下載網址
  audioSource: 'upload' | 'tts';
  sentences: MaterialSentence[];
  createdAt: number;
  graduated: boolean;        // 是否已萃取語言模型
  graduatedAt?: number;
  coverUrl?: string;          // 封面下載網址
  coverPath?: string;         // 封面在 Storage 的路徑（刪除時使用）
  coverStyle?: CoverStyle;
  coverStatus?: 'generating' | 'done' | 'error';
  coverRequestedAt?: number;  // 開始產生的時間（判斷是否卡住）
  coverError?: string;
}

// ===== 語言模型 =====
export type PatternCategory = 'structural' | 'phrase' | 'collocation' | 'proverb';
// 對應使用者既有框架：結構句型 Structural Patterns / 片語 Phrases / 語組 Collocations

export interface PatternExampleSentence {
  id: string;
  text: string;                 // 使用者自己造的句子（這是固定的評分目標，不會變）
  checked: boolean;             // 是否通過 Gemini 檢查
  checkFeedback?: {
    natural: boolean;
    grammar: boolean;
    spelling: boolean;
    comment: string;            // 中文說明哪裡不自然/文法錯/拼字錯
    suggestedRevision?: string;
    suggestedRevisionScope?: 'whole' | 'partial';
    revisionNotes?: string[];   // 建議改法的中文說明（改了什麼、為什麼）
  };
  groupIndex?: number;          // 0-9，對應 10 組（語言模型改版 ④ 起新句子不寫；舊句子保留）
  collocationId?: string;       // 造句時選用的語組（②，選填；舊資料沒有）
  collocationText?: string;     // 語組文字快照（語組被刪後仍看得到）
  mastery: number;              // 沿用現有 mastery 累加機制，達 1000 視為完成
  attemptCount: number;         // 累計嘗試次數（含未達70分的無效嘗試，用於分配出題難度）
  lastAttemptAt?: number;       // 上次「有效嘗試」(>=70分)的時間戳，用於間隔複習判斷
  nextAvailableAt?: number;     // 下次可以再練這句的時間戳（間隔複習排程）
  // 出題內容「生成一次、固定重複使用」，不是每次練習重新生成
  // 【2026-10-31 v2】中文情境＋完整中文意思（docs/plans/practice-prompt-design.md）
  cueVersion?: number;          // 題目版本；沒有或 < 2 ＝ 舊題目，練習時重新產生並取代
  situationZh?: string;         // 中文情境（在哪裡、對誰說）
  meaningZh?: string;           // 原句的完整中文意思（主詞、時態、否定、數量都保留）
  cueVerified?: boolean;        // 品質檢查：另一個 AI 只看題目能否一字不差說出原句
  partnerLineZh?: string;       // 對方說的一句話（中文，熟練度 500 以下用；和 partnerLineEn 是同一句）
  partnerLineEn?: string;       // 熟練度 500 以上：對方用英文說的一句話
  meaningEn?: string;           // 熟練度 500 以上：英文改寫的意思（不用原句的用字與句型）
  qaQuestion?: string;          // 【舊版，已停用】提示 Q&A 問句；產生新題目時移除
  situationalPrompt?: string;   // 【舊版，已停用】情境任務描述；產生新題目時移除
  imageUrl?: string;            // 固定的情境圖片（Firebase Storage 網址）
  imageRequestedAt?: number;    // 上次送出產圖請求的時間（6 小時內不重複請求）
}

export interface LanguagePattern {
  id: string;
  category: PatternCategory;
  text: string;                 // 句型/片語/語組本身（英文）
  meaningZh: string;            // 中文語意說明
  learningPoint?: string;       // 學習重點：中文母語者容易用錯或想不到的地方（萃取時產生，2026-10-24 起）
  usageContext: string;         // 使用時機說明
  primaryCategory: string;      // 主要情境分類（場景/領域，句型庫瀏覽的主要導覽軸）
  situationTags: string[];      // 情緒/溝通功能標籤，例如「劃清界線」「委婉拒絕」
                                 // （跟 primaryCategory 是不同維度，不要合併）
  sourceMaterialId?: string;    // 來自哪篇教材
  sourceSentenceId?: string;    // 來自教材的哪一句（判斷重逢時排除來源句）
  sourceLabel?: string;         // 來源標籤
  seedExamples: { en: string; zh: string }[]; // Gemini 萃取時附的原始情境例句（至少5個，僅供參考）
  exampleSentences: PatternExampleSentence[]; // 使用者自造的100句（10組x10句）
  unlockedGroups: number;       // 目前解鎖到第幾組（0-9）
  related?: { id: string; type: 'variant' | 'synonym' }[]; // 相關句型（變體／近義），萃取時由 AI 比對產生
  maintenance?: { level: number; dueAt: number; lastReviewedAt?: number }; // 維持複習（精熟 10 句後開始）：level＝連續通過次數，dueAt＝下次到期（雪梨日）
  // ── 語言模型改版（docs/plans/lm-revamp.md）；舊句型沒有這些欄位時以預設值讀取 ──
  appliedCount?: number;        // 情境接話／複述用對的累計次數（活用度＝已檢查句數＋appliedCount）
  review?: PatternReview;       // 句型層級間隔複習
  badgeTierEarned?: 'usable' | 'proficient' | 'mastered'; // 已取得的最高勳章（第 ④ 批起寫入，只升不降）
}

/** 句型層級間隔複習（docs/plans/lm-revamp.md B） */
export interface PatternReview {
  level: number;                // 間隔表索引：0＝2 天、1＝4、2＝8、3＝30、4＝90、5＝180
  dueAt: number;                // 下次到期（addSydneyCalendarDays 產生的時間戳，以雪梨日判斷）
  lastReviewedAt?: number;
  lastResult?: 'correct' | 'hint' | 'wrong';
  appliedTurnIds?: string[];    // 最近套用過的輪次 id（同一輪不重複套用）
}

/** 情境接話的情境庫（語言模型改版 docs/plans/lm-revamp.md A、C）：artifacts/{appId}/users/{uid}/scenes/{sceneId} */
export interface Scene {
  id: string;
  titleZh: string;
  category: string;
  settingZh: string;
  settingEn: string;
  source: 'catalog' | 'material';
  materialId?: string;
  imageUrl?: string;
  imagePath?: string;
  imageStatus: 'none' | 'generating' | 'done' | 'failed';
  imageAttempts: number;
  imageRequestedAt?: number;
  imageLease?: string;        // 產圖租約：背景函式只在租約相符時寫回（防兩台裝置重複產）
  imageRetryAfter?: number;   // 額度用完或暫時錯誤時，這個時間之後才再請求
  createdAt: number;
  lastUsedAt?: number;
}
