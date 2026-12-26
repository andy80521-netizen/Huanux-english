// 情境接話的固定情境清單（語言模型改版 docs/plans/lm-revamp.md C）
// settingEn 是產圖描述：只寫看得到的人、物、動作；不提文字、招牌、螢幕、logo、真人姓名（沿用看圖題的規則）
// 13 大類與 netlify/shared/prompts.ts 的 PRIMARY_CATEGORY_GUIDE 相同

export const SCENE_CATEGORIES = [
  '餐飲消費', '交通票務', '旅遊住宿', '職場工作', '電話客服', '消費購物', '行銷商務',
  '醫療健康', '政府行政', '社交人際', '時事議題', '教育學習', '居家生活',
] as const;
export type SceneCategory = typeof SCENE_CATEGORIES[number];

export interface SceneDef {
  id: string;
  titleZh: string;
  category: SceneCategory;
  settingZh: string;
  settingEn: string;
}

export const SCENE_CATALOG: SceneDef[] = [
  // 職場工作
  { id: 'warehouse-shift-start', titleZh: '倉庫早班交接', category: '職場工作', settingZh: '倉庫早班開始，主管跟你交代今天的出貨量', settingEn: 'A warehouse supervisor in a high-visibility vest talks with a worker beside tall pallet racks and stacked cardboard boxes in the early morning.' },
  { id: 'warehouse-forklift', titleZh: '堆高機旁的安全提醒', category: '職場工作', settingZh: '同事開堆高機經過，你要提醒他注意通道上的人', settingEn: 'A forklift carrying a wrapped pallet slowly turns in a warehouse aisle while a worker in a hard hat raises a hand to signal.' },
  { id: 'warehouse-packing', titleZh: '包裝區趕出貨', category: '職場工作', settingZh: '黑五出貨量大，你和同事在包裝區趕單', settingEn: 'Two coworkers in work gloves tape up cardboard boxes at a long packing table surrounded by bubble wrap and parcels.' },
  { id: 'office-meeting', titleZh: '辦公室小組會議', category: '職場工作', settingZh: '在會議室跟同事討論下週的工作分配', settingEn: 'Four colleagues sit around a wooden meeting table with coffee cups and notebooks, one person leaning forward to make a point.' },
  { id: 'job-interview', titleZh: '求職面試', category: '職場工作', settingZh: '你去應徵工安職位，面試官開始提問', settingEn: 'A job candidate in a neat shirt shakes hands with an interviewer across a desk in a bright office with plants.' },
  { id: 'roster-swap', titleZh: '找主管換班', category: '職場工作', settingZh: '你下週有事，想跟主管商量換班或請假', settingEn: 'An employee approaches a manager standing near a break room table, both holding mugs, in a relaxed conversation.' },
  // 餐飲消費
  { id: 'cafe-order', titleZh: '咖啡店點餐', category: '餐飲消費', settingZh: '早上在咖啡店櫃台點咖啡', settingEn: 'A barista behind a wooden counter hands a takeaway coffee cup to a smiling customer in a cozy cafe with warm morning light.' },
  { id: 'restaurant-dinner', titleZh: '餐廳用餐', category: '餐飲消費', settingZh: '晚上和朋友去餐廳，服務生來點餐', settingEn: 'A waiter stands beside a table where two friends sit with water glasses and plates in a softly lit restaurant.' },
  { id: 'supermarket-checkout', titleZh: '超市結帳', category: '餐飲消費', settingZh: '在超市自助結帳區遇到問題，請店員幫忙', settingEn: 'A shop assistant helps a customer with a basket of groceries at a supermarket checkout counter with fresh fruit nearby.' },
  // 交通票務
  { id: 'train-station', titleZh: '火車站問路', category: '交通票務', settingZh: '在火車站月台不確定要搭哪一班車', settingEn: 'A traveller with a backpack asks a station staff member for help on a busy train platform as a train arrives.' },
  { id: 'taxi-ride', titleZh: '搭計程車', category: '交通票務', settingZh: '上了計程車，跟司機說要去哪裡、走哪條路', settingEn: 'A passenger sits in the back seat of a taxi talking to the driver through the gap between the front seats on a sunny city street.' },
  { id: 'car-service', titleZh: '車子送修', category: '交通票務', settingZh: '車子有怪聲，開去修車廠跟技師說明', settingEn: 'A mechanic in overalls looks under the open bonnet of a car while the owner stands beside him in a tidy garage.' },
  // 旅遊住宿
  { id: 'hotel-checkin', titleZh: '飯店入住', category: '旅遊住宿', settingZh: '到飯店櫃台辦入住，房間有點問題', settingEn: 'A guest with a suitcase talks with a receptionist at a marble hotel front desk in a bright lobby with flowers.' },
  { id: 'airport-checkin', titleZh: '機場報到', category: '旅遊住宿', settingZh: '在機場櫃台報到，行李好像超重', settingEn: 'A traveller lifts a large suitcase onto a scale at an airport check-in counter while an airline staff member watches.' },
  // 電話客服
  { id: 'phone-support', titleZh: '打電話給客服', category: '電話客服', settingZh: '帳單金額不對，打電話給電信客服', settingEn: 'A person sits at a kitchen table holding a phone to their ear with a frustrated but patient expression, papers spread in front of them.' },
  { id: 'book-appointment', titleZh: '電話預約', category: '電話客服', settingZh: '打電話預約理髮或維修時間', settingEn: 'A young man leans against a sofa talking on his mobile phone and checking a paper calendar in his hand in a sunny living room.' },
  // 消費購物
  { id: 'return-item', titleZh: '退換貨', category: '消費購物', settingZh: '買到尺寸不合的衣服，到店裡退換', settingEn: 'A customer places a folded jacket on a shop counter while a sales assistant examines it in a clothing store with racks of clothes.' },
  { id: 'market-bargain', titleZh: '市集殺價', category: '消費購物', settingZh: '週末市集看到喜歡的東西，想問能不能便宜一點', settingEn: 'A shopper holds a handmade ceramic bowl and talks with a smiling stall owner at an outdoor weekend market under canvas awnings.' },
  // 行銷商務
  { id: 'client-pitch', titleZh: '向客戶提案', category: '行銷商務', settingZh: '向新客戶介紹你們公司的倉儲服務', settingEn: 'A businesswoman gestures toward a printed chart on a table while two clients listen attentively in a modern meeting room.' },
  { id: 'sales-call', titleZh: '店面推銷', category: '行銷商務', settingZh: '店員熱情地向你推薦新產品', settingEn: 'An enthusiastic salesperson shows a pair of running shoes to a customer sitting on a bench in a sports store.' },
  // 醫療健康
  { id: 'gp-visit', titleZh: '看家庭醫師', category: '醫療健康', settingZh: '身體不舒服去看家庭醫師，說明症狀', settingEn: 'A doctor in a white coat listens to a patient sitting on the edge of an examination bed in a clean, bright clinic room.' },
  { id: 'pharmacy', titleZh: '藥局買藥', category: '醫療健康', settingZh: '到藥局問藥師有什麼可以緩解感冒', settingEn: 'A pharmacist in a white coat talks with a customer across a pharmacy counter with neat shelves of medicine boxes behind her.' },
  { id: 'gym-trainer', titleZh: '健身房教練', category: '醫療健康', settingZh: '在健身房跟教練討論訓練計畫', settingEn: 'A personal trainer demonstrates a dumbbell exercise to a client in a spacious gym with mirrors and weight racks.' },
  // 政府行政
  { id: 'bank-account', titleZh: '銀行辦事', category: '政府行政', settingZh: '到銀行開戶或詢問帳戶問題', settingEn: 'A bank officer sits across a desk from a customer holding a folder of documents in a calm, modern bank branch.' },
  { id: 'service-centre', titleZh: '政府服務中心', category: '政府行政', settingZh: '去政府服務中心申請文件，跟承辦人員確認資料', settingEn: 'A customer hands a stack of documents to a staff member behind a service counter in a quiet government office waiting area.' },
  // 社交人際
  { id: 'bbq-party', titleZh: '朋友烤肉聚會', category: '社交人際', settingZh: '週末去朋友家後院烤肉，認識新朋友', settingEn: 'A group of friends laugh around a backyard barbecue grill with sausages cooking and drinks in their hands on a sunny afternoon.' },
  { id: 'invite-decline', titleZh: '婉拒邀約', category: '社交人際', settingZh: '同事邀你下班去喝一杯，但你今天不方便', settingEn: 'Two coworkers chat by a parking lot at dusk, one holding car keys and smiling apologetically while the other waves.' },
  { id: 'apologise-friend', titleZh: '向朋友道歉', category: '社交人際', settingZh: '你忘了朋友的生日，見面時想道歉', settingEn: 'A man hands a small wrapped gift to a friend on a park bench, his expression sheepish and sincere.' },
  // 時事議題
  { id: 'news-chat', titleZh: '聊時事新聞', category: '時事議題', settingZh: '午休時同事在聊最近的新聞', settingEn: 'Three coworkers sit at a lunch table in a staff break room with sandwiches, one leaning forward and talking animatedly while the others listen.' },
  // 教育學習
  { id: 'class-discussion', titleZh: '課堂討論', category: '教育學習', settingZh: '在英文課上，老師請你分享看法', settingEn: 'Adult students sit around tables in a bright classroom while a teacher stands and gestures toward one student who is about to speak.' },
  { id: 'language-exchange', titleZh: '語言交換', category: '教育學習', settingZh: '和語言交換的夥伴在咖啡店練習對話', settingEn: 'Two young adults sit across from each other at a small cafe table with notebooks and cups of tea, chatting and laughing.' },
  // 居家生活
  { id: 'rental-inspection', titleZh: '看房', category: '居家生活', settingZh: '跟房仲去看出租公寓，詢問租約細節', settingEn: 'A real estate agent shows a young couple around an empty sunlit apartment with wooden floors and large windows.' },
  { id: 'landlord-repair', titleZh: '請房東修東西', category: '居家生活', settingZh: '家裡熱水器壞了，聯絡房東來修', settingEn: 'A plumber kneels beside an open cabinet under a kitchen sink with tools while the tenant stands nearby watching.' },
  { id: 'neighbour-chat', titleZh: '跟鄰居打招呼', category: '居家生活', settingZh: '在門口遇到新搬來的鄰居', settingEn: 'Two neighbours chat over a low garden fence in a quiet suburban street, one holding a watering can.' },
];
