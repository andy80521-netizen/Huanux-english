// 語組選用（docs/plans/review-auto-and-proverb.md ②）：讀語組庫、找語組被用在哪些句子
import { collection, getDocs, query, where } from 'firebase/firestore';
import { db, auth, appId } from '../firebase';
import { LanguagePattern } from '../types';

const patternsPath = (uid: string) => `artifacts/${appId}/users/${uid}/languagePatterns`;

/** 自己的語組庫（只讀一次，造句畫面打開選單時才讀） */
export async function loadCollocationLibrary(): Promise<LanguagePattern[]> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('請先登入');
  const snap = await getDocs(query(collection(db, patternsPath(uid)), where('category', '==', 'collocation')));
  return snap.docs
    .map(d => ({ id: d.id, ...d.data() } as LanguagePattern))
    .sort((a, b) => String(a.text || '').localeCompare(String(b.text || '')));
}

/** 全部句型（語組詳情要找「被用在哪些句子」時讀一次；不加索引、不改資料） */
export async function loadAllPatterns(): Promise<LanguagePattern[]> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('請先登入');
  const snap = await getDocs(collection(db, patternsPath(uid)));
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as LanguagePattern));
}
