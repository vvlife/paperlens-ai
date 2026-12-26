'use strict';

const { uid, now, run, get, all } = require('../db');
const { callLLM } = require('../llm');
const { getRubric, safeRegex } = require('./rubric');
const { gradeAnswer, teacherView } = require('./grader');
const { listPractice } = require('./generator');

// Tag-specific banks give targeted questions real context instead of generic fill-ins.
// These are deliberately distinct from generator.js's initial tiered practice.
const TAG_BANKS = {
  '數據分析': [
    {
      tier: '基礎', prompt: '某便利店 6 日客流：80、120、120、150、180、550。試分別計算平均數與中位數，並寫出每一步算式。',
      hint: '先將 6 個數由小至大排序，中位數取第 3 與第 4 個數的平均值。',
      referenceAnswer: '平均數 = (80+120+120+150+180+550) ÷ 6 = 200；排序為 80,120,120,150,180,550，中位數 = (120+150) ÷ 2 = 135。',
      checklist: ['200', '135', '平均數', '中位數'],
    },
    {
      tier: '進階', prompt: '同上組數據，若店東宣稱「每日平均客流 200 人」來排班，指出這個說法在哪一步失真，並提出一個較穩健的替代數字。',
      hint: '對照 550 與其餘五日，比較平均數與中位數對極值的敏感度。',
      referenceAnswer: '550 為離群值，把平均數拉高至 200；典型客流實為中位數 135，用它排班可避免高估人手與成本。',
      checklist: ['離群', '550', '平均數', '中位數', '135'],
    },
    {
      tier: '拔尖', prompt: '為這家便利店設計一套 14 日客流統計方案：說明如何分層（平日／週末）、如何標記異常日，以及用哪一個指標驗證第二天排班是否準確。',
      hint: '需同時交代收集方式、異常處理與可量測的驗證指標。',
      referenceAnswer: '連續收集 14 日並標註平日／週末／假期；對異常日另加標記而不直接刪除；以分層中位數作基準，用留出 3 日的平均絕對誤差（MAE）比較中位數與移動平均的預測表現。',
      checklist: ['分層', '平日', '週末', '標記', '平均絕對誤差', '驗證'],
    },
  ],
  '極值與穩健性': [
    {
      tier: '基礎', prompt: '一組測試分數為 62、65、68、70、99。寫出去掉最高分前後的平均數，並解釋哪一個變化較大。',
      hint: '分别計算 5 個數與 4 個數的平均，再對比中位數。',
      referenceAnswer: '原平均數 = (62+65+68+70+99) ÷ 5 = 72.8；去掉 99 後 = 66.25，下降 6.55 分；中位數由 68 變為 (65+68) ÷ 2 = 66.5，变化小得多，顯示平均數對極值敏感。',
      checklist: ['72.8', '66.25', '平均數', '中位數', '極值'],
    },
    {
      tier: '進階', prompt: '為什麼在含極值的數據中，中位數比平均數更能代表「典型值」？請用上題數字舉證，並說出一個中位數反而會掩蓋資訊的情境。',
      hint: '從「受極值影響程度」與「分佈尾部資訊」兩面作答。',
      referenceAnswer: '99 把平均數由 66.25 拉高到 72.8，但中位數 68 幾乎不變；然而若關心總資源需求（如總預算或尖峰負載），中位數會忽略尾部極值，此時仍需平均數或分位數。',
      checklist: ['極值', '中位數', '平均數', '尾部', '典型'],
    },
    {
      tier: '拔尖', prompt: '設計一個「極值偵測＋穩健報告」流程，令分析師能同時呈現典型值與異常風險；寫出規則、兩個統計量及一個人工覆核觸發條件。',
      hint: '可考慮四分位距（IQR）規則、中位數絕對偏差或信賴區間。',
      referenceAnswer: '以 IQR 法（超出 Q3+1.5×IQR 或 Q1−1.5×IQR）標記極值；報告同時給出中位數（典型值）與第 95 百分位（風險值）；當異常點佔比超過 5% 或前後兩週中位數偏離超過 20% 時觸發人工覆核。',
      checklist: ['IQR', '中位數', '百分位', '標記', '覆核'],
    },
  ],
  '抽樣與實驗設計': [
    {
      tier: '基礎', prompt: '要調查全校中學生的午膳偏好，某人只在星期五於小食部訪問了 10 位同學。指出兩個抽樣偏差，並各給一句改善建議。',
      hint: '從時間、場所與樣本數三方面找問題。',
      referenceAnswer: '① 只取星期五且只問小食部，會低估自備飯盒或外出用膳的學生，應分層並在不同日子、地點抽樣；② 樣本僅 10 人代表性不足，應按年級比例增至足夠樣本數。',
      checklist: ['偏差', '分層', '樣本', '星期五', '代表性'],
    },
    {
      tier: '進階', prompt: '承上題，若要把「平日／週末」與「假期」分層比較，應如何決定每層樣本數？寫出抽樣原則與一個可能殘留的混淆變項。',
      hint: '考慮分層比例分配與季節／天氣等外部因素。',
      referenceAnswer: '按各層在總體中所佔比例作比例分配，並確保每層至少有足夠樣本以估計變異；天氣或考試週可能同時影響客流與用膳選擇，屬殘留混淆變項，需另加標註或控制。',
      checklist: ['比例', '分層', '樣本數', '混淆', '標註'],
    },
    {
      tier: '拔尖', prompt: '設計一個為期三週的 A/B 實驗，驗證「以中位數取代平均數作人手預測」是否降低排班成本；寫出對照組、指標、切分方式與停止條件。',
      hint: '需避免季節性與節假日污染兩組比較。',
      referenceAnswer: '以門市或週次隨機分派 A（平均數）／B（中位數），按平日與週末分層；主要指標為排班人力與實際需求的平均絕對誤差，次要指標為人事成本；每週檢驗一次，預設至少跑滿三週或误差下降達 15% 且無顯著服務水平下滑才停止。',
      checklist: ['對照', '隨機', '分層', '平均絕對誤差', '停止條件'],
    },
  ],
  '機器學習': [
    {
      tier: '基礎', prompt: '用繁體中文解释「訓練集、驗證集、測試集」三者用途，並說明為什麼不能用測試集來挑選模型。',
      hint: '把三者想成「上課、模擬考、正式公開考」。',
      referenceAnswer: '訓練集用來擬合參數；驗證集用來選模型與超參數；測試集只作最終、一次性評估。若用測試集挑模型，等於把考題答案提前洩漏給選擇過程，估計會過度樂觀。',
      checklist: ['訓練集', '驗證集', '測試集', '洩漏', '挑選'],
    },
    {
      tier: '進階', prompt: '某批改模型在舊兩屆作業準確率 96%，對本屆新題只有 61%。列出兩個最可能成因，並各寫一項可驗證的診斷方法。',
      hint: '從資料分佈與標註／特徵兩條線診斷。',
      referenceAnswer: '① 分佈偏移：新題型或用詞未見於舊資料，可比較兩屆題目關鍵詞分佈或做域名分類器；② 過擬合舊題固定答案，可按屆別做留出驗證，並檢查模型是否只依賴少數高頻字句。',
      checklist: ['分佈偏移', '過擬合', '留出', '診斷', '驗證'],
    },
    {
      tier: '拔尖', prompt: '為「人機協同批改」設計一套漂移監控：應記錄哪些指標、多久覆核一次、跌到哪個閾值要重新標註或微調？',
      hint: '同時兼顧準確度、覆核成本與公平性。',
      referenceAnswer: '逐評分點記錄規則／語義一致率、Cohen\'s Kappa 與需覆核比例，按週分知識點統計；每週抽樣 10% 自動判分由老師覆核；若任一知識點 Kappa < 0.75 或一致率連續兩週下跌 >10%，觸發補充該知識點標註與重新微調，並重新評估。',
      checklist: ['Kappa', '一致率', '抽樣', '覆核', '漂移', '閾值'],
    },
  ],
  'AI 素養': [
    {
      tier: '基礎', prompt: '列出使用 AI 批改作業時必須向學生披露的三件事，並說明其中一項是如何避免誤導的。',
      hint: '從資料使用、自動判分邊界與申訴途徑思考。',
      referenceAnswer: '① 哪些作答資料會被送出與保存；② 哪些評分點由規則自動判、哪些需老師覆核；③ 如有異議如何申請人工重改。披露「分歧即轉人工」可避免學生把系統分數當成不可推翻的定論。',
      checklist: ['披露', '資料', '覆核', '申訴', '人工'],
    },
    {
      tier: '進階', prompt: '若 AI 對某學生的答案給出「需老師覆核」，請寫出老師在覆核時應核對的兩項證據，以及最後如何回饋給學生。',
      hint: '對照規則命中與語義引用的作答片段。',
      referenceAnswer: '核對① 規則層命中的正則是否真的對應評分點、有否誤中反例；② 語義層引用的作答片段是否支持判定。回饋時指出具體缺失的評分點編號而非只給分數，並附修正示範。',
      checklist: ['規則', '語義', '證據', '評分點', '回饋'],
    },
    {
      tier: '拔尖', prompt: '設計一份給學校管理層的「AI 批改導入風險評估」大綱，須涵蓋資料私隱、偏見、問責與停用條件。',
      hint: '每項風險都要有可執行的緩解措施與負責角色。',
      referenceAnswer: '① 私隱：最小化資料、本地儲存或去識別化；② 偏見：按組別監控各知識點得分率差異；③ 問責：分數最終由教師簽核並保留判分trace；④ 停用條件：一致率或公平性指標跌破閾值、或出現個資外洩即暫停並回退純人工批改。',
      checklist: ['私隱', '偏見', '問責', '停用', '監控'],
    },
  ],
};

const TIER_ORDER = ['基礎', '進階', '拔尖'];
const SCENARIOS = [
  '便利店客流', '學校午膳偏好', '醫院輪候時間', '運動賽事入場',
  '網課出席率', '圖書館借閱量', '巴士班次負載', '帳篷營地用電',
];

function normalizePrompt(s) {
  return String(s || '').replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase();
}

function deriveChecklist(item, referenceAnswer) {
  const fromRubric = (item.keywords || []).filter(Boolean);
  const tokens = (String(referenceAnswer || '').match(/[\u4e00-\u9fff]{2,4}|[A-Za-z0-9]{2,}/g) || []);
  const stops = new Set(['因為', '所以', '指出', '提出', '說明', 'example']);
  const extra = tokens.filter(t => !stops.has(t));
  return [...new Set([...fromRubric, ...extra])].slice(0, 6);
}

function deterministicCandidate({ tag, tier, criteria, keywords, variant }) {
  const bank = TAG_BANKS[tag];
  if (bank && bank.length) {
    const inTier = bank.filter(b => b.tier === tier);
    if (variant < inTier.length) return { ...inTier[variant], knowledgeTag: tag, origin: 'targeted' };
    return null; // bank exhausted for this tier/tag → scenario-based synthesis
  }

  const focus = criteria[0] || '本題核心評分點';
  const kw = keywords.slice(0, 5).join('、') || tag;
  if (tier === '基礎') {
    const prompt = `「${tag}」概念核查：${focus} 請以 2–3 句寫出解題步驟，並清楚用到這些概念：${kw}。`;
    const hint = '逐條對照評分表，先寫出定義或算式，再給結論。';
    const referenceAnswer = `需完整覆蓋「${focus}」，並準確使用：${kw}；每條評分點都要有可引用的作答證據。`;
    return { tier, prompt, hint, referenceAnswer, knowledgeTag: tag, checklist: keywords.slice(0, 6), origin: 'targeted' };
  }
  if (tier === '進階') {
    const prompt = `情境遷移：把「${tag}」套用到一個不同於原題的真實案例，逐條驗證是否仍滿足「${focus}」，並指出最容易失分的一環。`;
    const hint = '先設定新情境的條件與數據，再對照原有評分點逐項檢查。';
    const referenceAnswer = `新情境須交代條件與限制，驗證「${focus}」是否成立，並指出忽略「${kw}」會造成的失分原因。`;
    return { tier, prompt, hint, referenceAnswer, knowledgeTag: tag, checklist: keywords.slice(0, 6), origin: 'targeted' };
  }
  const prompt = `自主命題與評審：為薄弱知識點「${tag}」出一道全新短答題，附有至少 2 條評分點與分值、參考答案，並說明如何避免「${focus}」被遺漏。`;
  const hint = '評分點要可被驗證（含關鍵詞或計算條件），避免只有「答案合理」這類空泛描述。';
  const referenceAnswer = `合格作答須包含：新題幹、≥2 條結構化評分點（含分值与命中條件）、參考答案，以及對「${kw}」的明確檢查。`;
  return { tier, prompt, hint, referenceAnswer, knowledgeTag: tag, checklist: keywords.slice(0, 6), origin: 'targeted' };
}

// Scenario-based synthesis keeps generating fresh, criterion-aligned questions
// after a tag's curated bank is exhausted (no repeats on repeated clicks).
function scenarioCandidate({ tag, tier, criteria, keywords, attempt }) {
  const scenario = SCENARIOS[attempt % SCENARIOS.length];
  const focus = criteria[0] || `${tag} 的核心評分點`;
  const kw = keywords.slice(0, 5).join('、') || tag;
  if (tier === '基礎') {
    const prompt = `【${scenario}】圍繞薄弱知識點「${tag}」：${focus} 自拟一組 5–6 個合理數字或條件，逐步寫出答案，並明確使用「${kw}」。`;
    return {
      tier, prompt, knowledgeTag: tag, origin: 'targeted',
      hint: '先列條件與定義，再按評分點逐條展示計算或判斷。',
      referenceAnswer: `需自行設定合理參數，完整覆蓋「${focus}」，並清楚呈現「${kw}」的推導與結論。`,
      checklist: keywords.slice(0, 6),
    };
  }
  if (tier === '進階') {
    const prompt = `【${scenario}】在原始評分點「${focus}」之下，若其中一項條件突然出現極端值或資料不足，結論會如何改變？提出修正並指出需補充的證據（${kw}）。`;
    return {
      tier, prompt, knowledgeTag: tag, origin: 'targeted',
      hint: '從「假設被破壞 → 哪一步失效 → 如何驗證」三層作答。',
      referenceAnswer: `需指出條件變動影響了「${focus}」的哪一環，提出以「${kw}」為核心的修正，並說明可驗證的補充證據。`,
      checklist: keywords.slice(0, 6),
    };
  }
  const prompt = `【${scenario}】以「${tag}」為主題設計一份微型評量：包含題幹、至少 2 條對應「${focus}」的評分點（附分值）及參考答案，並說明如何辨識「${kw}」的常見錯答。`;
  return {
    tier, prompt, knowledgeTag: tag, origin: 'targeted',
    hint: '評分點必須可被規則或關鍵詞驗證，避免空泛描述。',
    referenceAnswer: `合格作答須含：新題幹、≥2 條結構化評分點（對齊「${focus}」）、參考答案，以及針對「${kw}」的錯答辨析。`,
    checklist: keywords.slice(0, 6),
  };
}

async function llmTargeted({ question, rubric, focusTags, count, tier, existingPrompts, extraHint }) {
  const matched = rubric.items.filter(i => focusTags.includes(i.knowledgeTag));
  const criteria = (matched.length ? matched : rubric.items).map(i => ({
    criterion: i.criterion, knowledgeTag: i.knowledgeTag, keywords: i.keywords,
  }));
  const res = await callLLM({
    system: '你是香港中學 DSE / STREAM 命題專家。只輸出 JSON 陣列，不要任何額外文字。',
    user: `針對以下薄弱知識點出 ${count} 題全新練習，難度遞進、不得重複既有題目，且每題都能對應到既有的評分點。\n每題格式：{"tier":"基礎|進階|拔尖","prompt":"題目","hint":"提示","referenceAnswer":"參考答案","knowledgeTag":"知識點","checklist":["必須出現的關鍵詞或數值",...]}\n\n薄弱知識點：${focusTags.join('、')}\n偏好難度：${tier}\n原題：${question.prompt || ''}\n相關評分點：${JSON.stringify(criteria)}\n既有練習（勿重複）：${JSON.stringify(existingPrompts.slice(-8))}\n補充要求：${extraHint || '無'}`,
    maxTokens: 2200,
  });
  if (!res.ok || !Array.isArray(res.data) || !res.data.length) return null;
  const cleaned = res.data.slice(0, count).map((x, i) => ({
    tier: TIER_ORDER.includes(x.tier) ? x.tier : (tier !== '自動' ? tier : TIER_ORDER[i % 3]),
    prompt: String(x.prompt || '').trim(),
    hint: String(x.hint || '').trim(),
    referenceAnswer: String(x.referenceAnswer || '').trim(),
    knowledgeTag: focusTags.includes(x.knowledgeTag) ? String(x.knowledgeTag) : focusTags[i % focusTags.length],
    checklist: Array.isArray(x.checklist) ? x.checklist.map(String).filter(Boolean).slice(0, 6) : [],
    origin: 'targeted',
  })).filter(x => x.prompt && x.referenceAnswer);
  return cleaned.length ? { items: cleaned, model: res.model } : null;
}

async function generateTargetedPractice({
  question,
  rubric,
  focusTags = [],
  count = 3,
  tier = '自動',
  extraHint = '',
}) {
  if (!rubric || !rubric.items || !rubric.items.length) throw new Error('請先建立或編輯 Rubric');
  const qid = question?.id || rubric.questionId;
  if (!qid) throw new Error('缺少 questionId');

  const rubricTags = [...new Set(rubric.items.map(i => i.knowledgeTag))];
  const teacherTags = teacherView().weakestTags.filter(t => rubricTags.includes(t));
  let tags = (Array.isArray(focusTags) ? focusTags : String(focusTags || '').split(/[,，]/))
    .map(s => String(s).trim()).filter(t => rubricTags.includes(t));
  tags = [...new Set(tags)];
  if (!tags.length) tags = teacherTags.length ? teacherTags : rubricTags;
  if (!tags.length) tags = ['綜合'];

  const num = Math.max(1, Math.min(8, Number(count) || 3));
  const existing = listPractice(qid);
  const seen = new Set(existing.map(p => normalizePrompt(p.prompt)));
  const results = [];
  let mode = 'rules-only';

  const llm = await llmTargeted({
    question: question || { id: qid, prompt: '' },
    rubric, focusTags: tags, count: num, tier,
    existingPrompts: existing.map(p => p.prompt), extraHint,
  });
  if (llm) {
    mode = `hybrid-openrouter:${llm.model}`;
    for (const item of llm.items) {
      if (seen.has(normalizePrompt(item.prompt))) continue;
      seen.add(normalizePrompt(item.prompt));
      results.push(item);
    }
  }

  // Fill remaining slots (or all slots in rules-only mode) from deterministic banks.
  let attempt = 0;
  while (results.length < num && attempt < num * 12 + 12) {
    const tag = tags[attempt % tags.length];
    const chosenTier = tier !== '自動' ? tier : TIER_ORDER[Math.floor(attempt / tags.length) % 3];
    const matched = rubric.items.filter(i => i.knowledgeTag === tag);
    const criteria = matched.map(i => i.criterion);
    const keywords = [...new Set(matched.flatMap(i => i.keywords || []))];
    const cand = deterministicCandidate({
      tag, tier: chosenTier, criteria, keywords,
      variant: Math.floor(attempt / (tags.length * 3)),
    }) || scenarioCandidate({ tag, tier: chosenTier, criteria, keywords, attempt });
    const key = normalizePrompt(cand.prompt);
    if (!seen.has(key)) {
      seen.add(key);
      results.push(cand);
    }
    attempt++;
  }

  const stored = results.map(item => {
    const id = uid('prac');
    const focusCriteria = rubric.items
      .filter(i => i.knowledgeTag === item.knowledgeTag || criteriaOf(item).includes(i.criterion))
      .map(i => i.criterion)
      .slice(0, 5);
    const checklist = (item.checklist && item.checklist.length
      ? item.checklist
      : deriveChecklist(rubric.items.find(i => i.knowledgeTag === item.knowledgeTag) || {}, item.referenceAnswer))
      .map(s => String(s).trim()).filter(Boolean).slice(0, 6);
    run(
      `INSERT INTO practice_items
        (id, question_id, tier, prompt, hint, reference_answer, knowledge_tag, origin, rubric_focus, checklist_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'targeted', ?, ?, ?)`,
      [
        id, qid, item.tier, item.prompt, item.hint, item.referenceAnswer,
        item.knowledgeTag, JSON.stringify(focusCriteria), JSON.stringify(checklist), now(),
      ],
    );
    return {
      id, questionId: qid, tier: item.tier, prompt: item.prompt, hint: item.hint,
      referenceAnswer: item.referenceAnswer, knowledgeTag: item.knowledgeTag,
      origin: 'targeted', rubricFocus: focusCriteria, checklist,
    };
  });

  return { questionId: qid, mode, focusTags: tags, items: stored, all: listPractice(qid) };
}

function criteriaOf(item) {
  return Array.isArray(item.rubricFocus) ? item.rubricFocus : [];
}

// Close the loop: a student can answer a newly generated targeted question and get
// the same traceable hybrid grading, which in turn updates that tag's mastery.
async function gradeTargetedPractice(practiceId, answer) {
  const row = get('SELECT * FROM practice_items WHERE id = ?', [practiceId]);
  if (!row) throw new Error(`找不到練習題 ${practiceId}`);
  const checklist = JSON.parse(row.checklist_json || '[]');
  const focus = JSON.parse(row.rubric_focus || '[]');
  const items = checklist.length
    ? checklist
    : deriveChecklist({ keywords: [] }, row.reference_answer);
  if (!items.length) throw new Error('此練習題沒有可用的批改檢查點');

  run('DELETE FROM rule_patterns WHERE rubric_item_id IN (SELECT id FROM rubric_items WHERE question_id = ?)', [practiceId]);
  run('DELETE FROM rubric_items WHERE question_id = ?', [practiceId]);
  const points = Math.round((10 / items.length) * 10) / 10;
  items.forEach((word, i) => {
    const id = uid('rub');
    const pattern = safeRegex(String(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    run(
      `INSERT INTO rubric_items
        (id, question_id, position, criterion, points, keywords, patterns, anti_patterns, knowledge_tag, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, '針對練習自動評分點')`,
      [id, practiceId, i, `檢查點 ${i + 1}：須包含「${word}」`, points, JSON.stringify([word]), JSON.stringify([pattern]), row.knowledge_tag],
    );
    run('INSERT INTO rule_patterns (id, rubric_item_id, kind, pattern, weight) VALUES (?, ?, ?, ?, 1)', [
      uid('rule'), id, 'positive', pattern,
    ]);
  });

  const trace = await gradeAnswer(
    { id: practiceId, prompt: row.prompt, knowledgeTags: [row.knowledge_tag] },
    String(answer || ''),
  );
  return {
    practiceId,
    prompt: row.prompt,
    referenceAnswer: row.reference_answer,
    focus,
    grading: trace,
    teacher: teacherView(),
  };
}

function getRubricTags(questionId) {
  const r = getRubric(questionId);
  return r ? [...new Set(r.items.map(i => i.knowledgeTag))] : [];
}

module.exports = { generateTargetedPractice, gradeTargetedPractice, TAG_BANKS, getRubricTags };
