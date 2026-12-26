'use strict';

const { uid, now, run } = require('../db');
const { callLLM } = require('../llm');

const TAG_DICTIONARY = [
  ['數據分析', /平均數|中位數|眾數|標準差|數據|樣本|離群|異常|統計/],
  ['極值與穩健性', /極端|離群|異常|穩健|代表性/],
  ['抽樣與實驗設計', /收集|抽樣|平日|週末|天數|預測|樣本/],
  ['機器學習', /training data|訓練資料|過擬合|generaliz|泛化|模型|作業/],
  ['運算思維', /演算法|流程|條件|迴圈|邏輯|分解/],
  ['AI 素養', /AI|人工智能|提示|偏見|評估|倫理/],
];

function detectTags(text) {
  const tags = TAG_DICTIONARY.filter(([, re]) => re.test(text)).map(([tag]) => tag);
  return tags.length ? tags : ['跨課題綜合'];
}

function detectType(text) {
  if (/求|計算|算出/.test(text)) return '计算与解释';
  if (/指出|說明|解釋|提出|改善|比較/.test(text)) return '论述与建议';
  return '综合题';
}

function parseMarks(text) {
  const marks = [...text.matchAll(/[（(]\s*(\d+(?:\.\d+)?)\s*分\s*[)）]/g)].map(m => Number(m[1]));
  const sum = marks.reduce((a, b) => a + b, 0);
  return sum || 4;
}

function deterministicParse(rawText) {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let current = null;
  const head = /^\s*(?:第\s*)?(\d{1,2})\s*[.、)）:：]\s*(.+)$/;

  for (const line of lines) {
    const m = line.match(head);
    if (m) {
      if (current) blocks.push(current);
      current = { idx: Number(m[1]), lines: [m[2]] };
    } else if (current && line.trim()) {
      if (/^\s*\d{1,2}\s*[.、)]/.test(line) && current.idx !== Number(line.match(/^\s*(\d+)/)[1])) {
        blocks.push(current);
        current = { idx: Number(line.match(/^\s*(\d+)/)[1]), lines: [line.trim().replace(/^\s*\d+\s*[.、)]\s*/, '')] };
      } else {
        current.lines.push(line.trim());
      }
    }
  }
  if (current) blocks.push(current);

  if (!blocks.length) {
    blocks.push({ idx: 1, lines: [rawText.trim() || '未命名題目'] });
  }

  return blocks.map(b => {
    const prompt = b.lines.join('\n');
    return {
      idx: b.idx,
      prompt,
      marks: parseMarks(prompt),
      knowledgeTags: detectTags(prompt),
      questionType: detectType(prompt),
    };
  });
}

async function parsePaper(rawText) {
  const paperId = uid('paper');
  const titleLine = (rawText.split(/\r?\n/).find(l => l.trim()) || '未命名試卷').trim().slice(0, 120);
  let questions = deterministicParse(rawText);
  let mode = 'rules-only';
  let detail = 'regex 題目切分 + 知識點詞典';

  const llm = await callLLM({
    system: '你是香港中學 DSE / STREAM 試卷結構分析器。只輸出 JSON，不要任何額外文字。',
    user: `把以下試卷拆成題目陣列，每題格式：{"idx":數字,"prompt":"完整題目文字","marks":數字,"knowledgeTags":["知識點"],"questionType":"計算與解釋|論述與建議|綜合題"}。保留原題文字，不要改寫。\n\n${rawText.slice(0, 4000)}`,
    maxTokens: 1600,
  });

  if (llm.ok && Array.isArray(llm.data) && llm.data.length) {
    questions = llm.data.slice(0, 12).map((q, i) => ({
      idx: Number(q.idx) || i + 1,
      prompt: String(q.prompt || '').trim() || questions[i]?.prompt || '',
      marks: Number(q.marks) > 0 ? Number(q.marks) : (questions[i]?.marks || 4),
      knowledgeTags: Array.isArray(q.knowledgeTags) && q.knowledgeTags.length ? q.knowledgeTags : detectTags(String(q.prompt || '')),
      questionType: String(q.questionType || detectType(String(q.prompt || ''))),
    }));
    mode = 'hybrid-openrouter';
    detail = `OpenRouter (${llm.model}) 題目結構分析`;
  }

  run('INSERT INTO papers (id, title, subject, raw_text, mode, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
    paperId, titleLine, 'DSE / STREAM', rawText, mode, now(),
  ]);

  const stored = questions.map(q => {
    const id = uid('q');
    run('INSERT INTO questions (id, paper_id, idx, prompt, marks, knowledge_tags, question_type) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      id, paperId, q.idx, q.prompt, q.marks, JSON.stringify(q.knowledgeTags), q.questionType,
    ]);
    return { id, paperId, ...q };
  });

  return { paperId, title: titleLine, mode, detail, questions: stored };
}

module.exports = { parsePaper, deterministicParse, detectTags, parseMarks };
