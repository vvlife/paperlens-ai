'use strict';

const { uid, now, run, all, get, replaceRulesForRubric } = require('../db');
const { callLLM } = require('../llm');

const SAMPLE_RUBRICS = {
  1: [
    {
      criterion: '(a) 正確計算平均數 = 180（(120+150+180+150+300) ÷ 5）',
      points: 2,
      knowledgeTag: '數據分析',
      keywords: ['平均數', '180'],
      patterns: ['180', '平均.{0,16}180|180.{0,16}平均'],
    },
    {
      criterion: '(a) 正確找出中位數 = 150（排序 120,150,150,180,300 的第 3 個）',
      points: 1,
      knowledgeTag: '極值與穩健性',
      keywords: ['中位數', '150'],
      patterns: ['150', '中位.{0,16}150|150.{0,16}中位'],
    },
    {
      criterion: '(a) 以穩健性比較：中位數不受 300 極端值拉高，較能代表典型客流',
      points: 1,
      knowledgeTag: '極值與穩健性',
      keywords: ['中位數', '極端', '300'],
      patterns: ['中位數', '極端|離群|異常|300|不受影響'],
    },
    {
      criterion: '(b) 指出 300 為離群／異常值或樣本過少，令第 6 日預測失真',
      points: 1.5,
      knowledgeTag: '抽樣與實驗設計',
      keywords: ['300', '異常', '預測'],
      patterns: ['300|離群|極端|異常|失真|拉高', '預測|第\\s*6\\s*日|人手'],
    },
    {
      criterion: '(b) 提出具體收集改善（延長天數／分平日與週末／標註或剔除離群值）',
      points: 1.5,
      knowledgeTag: '抽樣與實驗設計',
      keywords: ['平日', '週末', '延長'],
      patterns: ['延長|更多天|分開|平日|週末|標註|剔除|收集'],
    },
  ],
  2: [
    {
      criterion: '(a) 指出問題為 overfitting／資料分佈偏移（distribution shift）',
      points: 1.5,
      keywords: ['過擬合', '泛化', '偏移'],
      patterns: ['過擬合|overfit|泛化|generaliz|分佈|偏移'],
    },
    {
      criterion: '(a) 解釋成因：訓練資料只包含舊兩屆，新題目分佈不同、樣本覆蓋不足',
      points: 1.5,
      keywords: ['過往', '兩屆', '新題'],
      patterns: ['過往|舊|兩屆|新題|不足|單一|只包含'],
    },
    {
      criterion: '(b) 改善措施一：補充多屆／多來源資料、資料增強，並切分驗證集與測試集',
      points: 2,
      keywords: ['補充', '驗證集', '資料'],
      patterns: ['補充|增加|擴充|多屆|資料增強|驗證集|測試集|切分'],
    },
    {
      criterion: '(b) 改善措施二：正則化／早停／人工覆核與持續評估，並說明預期效果',
      points: 2,
      keywords: ['正則', '覆核', '評估'],
      patterns: ['正則|regulariz|早停|early stopping|覆核|評估|監控|微調|效果'],
    },
  ],
};

function safeRegex(pattern) {
  try {
    new RegExp(pattern);
    return pattern;
  } catch (_) {
    return pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
}

function splitPoints(total, count) {
  const base = Math.floor((total / count) * 2) / 2;
  const arr = Array.from({ length: count }, () => Math.max(0.5, base));
  const diff = Math.round((total - arr.reduce((a, b) => a + b, 0)) * 10) / 10;
  arr[arr.length - 1] = Math.max(0.5, Math.round((arr[arr.length - 1] + diff) * 10) / 10);
  return arr;
}

function extractKeywords(text) {
  const stops = new Set(['學生', '老師', '題目', '以下', '下列', '試卷', '計算', '說明', '指出', '提出', '改善', '分數', '方法', '問題']);
  const tokens = (text.match(/[\u4e00-\u9fff]{2,4}|[A-Za-z]{3,}/g) || [])
    .filter(t => !stops.has(t));
  const uniq = [...new Set(tokens)];
  return uniq.slice(0, 6);
}

function deterministicRubric(question) {
  const template = SAMPLE_RUBRICS[question.idx];
  if (template && /咖啡店|客流的數據/.test(question.prompt)) {
    return template.map(i => ({ ...i, antiPatterns: ['唔知|不知道|隨便'] }));
  }
  if (template && /training data|過往兩屆/.test(question.prompt)) {
    return template.map(i => ({ ...i, antiPatterns: ['唔知|不知道|隨便'] }));
  }

  const keywords = extractKeywords(question.prompt);
  const pts = splitPoints(question.marks, 3);
  const label = keywords.slice(0, 3).join('、') || question.knowledgeTags.join('、');
  return [
    {
      criterion: `準確指出核心概念與關鍵數據（${label}）`,
      points: pts[0],
      keywords: keywords.slice(0, 3),
      patterns: keywords.slice(0, 3).map(k => safeRegex(k)),
      antiPatterns: ['唔知|不知道|隨便'],
    },
    {
      criterion: '完整展示步驟或因果解釋，維持邏輯一致',
      points: pts[1],
      keywords: ['因為', '所以', '步驟', '因此', '原因'],
      patterns: ['因為|由於|所以|因此|步驟|原因|解釋'],
      antiPatterns: [],
    },
    {
      criterion: '提出具體例子、驗證或可執行的改善方案',
      points: pts[2],
      keywords: ['例如', '改善', '建議', '驗證', '測試'],
      patterns: ['例如|改善|建議|驗證|測試|具體'],
      antiPatterns: [],
    },
  ];
}

async function buildRubric(question) {
  let items = deterministicRubric(question);
  let mode = 'rules-only';
  let detail = '規模板 + 關鍵詞正則合成 rubric_items';

  const llm = await callLLM({
    system: '你是香港中學 DSE 閱卷專家。只輸出 JSON 陣列，不要任何額外文字。',
    user: `為以下題目建立結構化評分表，總分必須等於 ${question.marks} 分。每項格式：{"criterion":"評分點描述","points":數字,"keywords":["詞"],"patterns":["正則"],"antiPatterns":["反例正則"],"knowledgeTag":"知識點"}。patterns 要能在繁體中文作答中命中，不要使用過於寬鬆的 .*。\n\n題目：\n${question.prompt}`,
    maxTokens: 1400,
  });

  if (llm.ok && Array.isArray(llm.data) && llm.data.length) {
    const cleaned = llm.data.filter(i => i && i.criterion).slice(0, 8).map(i => ({
      criterion: String(i.criterion),
      points: Number(i.points) > 0 ? Number(i.points) : 1,
      keywords: Array.isArray(i.keywords) ? i.keywords.map(String).slice(0, 6) : [],
      patterns: (Array.isArray(i.patterns) ? i.patterns : []).map(p => safeRegex(String(p))).slice(0, 6),
      antiPatterns: (Array.isArray(i.antiPatterns) ? i.antiPatterns : []).map(p => safeRegex(String(p))).slice(0, 3),
      knowledgeTag: String(i.knowledgeTag || question.knowledgeTags[0] || '綜合'),
    }));
    if (cleaned.length) {
      items = cleaned;
      mode = 'hybrid-openrouter';
      detail = `OpenRouter (${llm.model}) 生成結構化 Rubric`;
    }
  }

  const stored = items.map((item, i) => {
    const id = uid('rub');
    const anti = item.antiPatterns || [];
    const patterns = item.patterns && item.patterns.length ? item.patterns : (item.keywords || []).map(k => safeRegex(k));
    run(
      `INSERT INTO rubric_items
        (id, question_id, position, criterion, points, keywords, patterns, anti_patterns, knowledge_tag, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, question.id, i, item.criterion, item.points,
        JSON.stringify(item.keywords || []), JSON.stringify(patterns), JSON.stringify(anti),
        item.knowledgeTag || question.knowledgeTags[0] || '綜合', detail,
      ],
    );
    replaceRulesForRubric(id, patterns, anti);
    return {
      id, index: i + 1, questionId: question.id,
      criterion: item.criterion, points: item.points,
      keywords: item.keywords || [], patterns, antiPatterns: anti,
      knowledgeTag: item.knowledgeTag || question.knowledgeTags[0] || '綜合',
      source: detail,
    };
  });

  return { questionId: question.id, mode, detail, totalPoints: stored.reduce((a, b) => a + b.points, 0), items: stored };
}

function getRubric(questionId) {
  const rows = all(
    'SELECT * FROM rubric_items WHERE question_id = ? ORDER BY position, id', [questionId],
  );
  if (!rows.length) return null;
  return {
    questionId,
    items: rows.map(r => ({
      id: r.id, questionId: r.question_id, position: r.position,
      criterion: r.criterion, points: r.points,
      keywords: JSON.parse(r.keywords), patterns: JSON.parse(r.patterns),
      antiPatterns: JSON.parse(r.anti_patterns), knowledgeTag: r.knowledge_tag, source: r.source,
    })),
  };
}

function normalizeList(value) {
  if (Array.isArray(value)) return value.map(v => String(v).trim()).filter(Boolean);
  if (typeof value === 'string') {
    return value.split(/[,，\n;；]/).map(v => v.trim()).filter(Boolean);
  }
  return [];
}

// Teacher-editable rubric: replaces all rubric_items for a question and syncs
// the SQLite rule_patterns table so deterministic grading follows the edits.
function updateRubric(questionId, rawItems) {
  if (!questionId) throw new Error('缺少 questionId');
  if (!Array.isArray(rawItems) || !rawItems.length) throw new Error('至少需要一條評分點');

  const seen = new Set();
  const items = rawItems.map((raw, i) => {
    const criterion = String(raw.criterion || '').trim();
    if (!criterion) throw new Error(`第 ${i + 1} 條評分點缺少描述`);
    const points = Number(raw.points);
    if (!Number.isFinite(points) || points <= 0 || points > 100) {
      throw new Error(`第 ${i + 1} 條評分點分數須為 0–100 的正數`);
    }
    const keywords = normalizeList(raw.keywords);
    let patterns = normalizeList(raw.patterns).map(safeRegex);
    if (!patterns.length) patterns = keywords.map(safeRegex);
    const antiPatterns = normalizeList(raw.antiPatterns).map(safeRegex);
    const knowledgeTag = String(raw.knowledgeTag || '綜合').trim() || '綜合';
    const id = typeof raw.id === 'string' && /^rub_[a-f0-9]+$/.test(raw.id) && !seen.has(raw.id)
      ? raw.id : uid('rub');
    seen.add(id);
    return {
      id, criterion, points: Math.round(points * 10) / 10,
      keywords, patterns, antiPatterns, knowledgeTag,
    };
  });

  run('DELETE FROM rule_patterns WHERE rubric_item_id IN (SELECT id FROM rubric_items WHERE question_id = ?)', [questionId]);
  run('DELETE FROM rubric_items WHERE question_id = ?', [questionId]);
  items.forEach((item, i) => {
    const source = '教師手動編輯';
    run(
      `INSERT INTO rubric_items
        (id, question_id, position, criterion, points, keywords, patterns, anti_patterns, knowledge_tag, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        item.id, questionId, i, item.criterion, item.points,
        JSON.stringify(item.keywords), JSON.stringify(item.patterns),
        JSON.stringify(item.antiPatterns), item.knowledgeTag, source,
      ],
    );
    replaceRulesForRubric(item.id, item.patterns, item.antiPatterns);
  });

  const updated = getRubric(questionId);
  return { ...updated, mode: 'teacher-edited', detail: '教師手動編輯（已同步更新 SQLite 正則規則表）', updatedAt: now() };
}

module.exports = { buildRubric, getRubric, updateRubric, normalizeList, deterministicRubric, safeRegex };
