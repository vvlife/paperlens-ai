'use strict';

const { uid, now, run, get, all, getRulesForItem } = require('../db');
const { callLLM, mode } = require('../llm');
const { getRubric } = require('./rubric');

function testPattern(pattern, text) {
  try {
    return new RegExp(pattern, 'i').test(text);
  } catch (_) {
    return text.includes(pattern);
  }
}

function heuristicSemantic(item, answer) {
  const keywords = item.keywords || [];
  const hits = keywords.filter(k => k && answer.toLowerCase().includes(k.toLowerCase()));
  const coverage = keywords.length ? hits.length / keywords.length : 0;
  let verdict = 'fail';
  if (coverage >= 0.5) verdict = 'pass';
  else if (coverage >= 0.3) verdict = 'uncertain';
  return {
    verdict,
    confidence: Math.round((0.55 + 0.35 * coverage) * 100) / 100,
    evidence: hits.length ? `命中關鍵詞：${hits.join('、')}` : '未命中本評分點關鍵詞',
    engine: 'heuristic-keyword',
  };
}

async function llmSemantic(question, rubric, answer) {
  const res = await callLLM({
    system: '你是香港中學 DSE 閱卷助理。只輸出 JSON 物件，key 為評分點 id，value 為 {"verdict":"pass|fail|uncertain","confidence":0到1,"evidence":"引用的作答片段"}。不要改寫學生答案，不要給分數。',
    user: `題目：${question.prompt}\n\n評分點：\n${JSON.stringify(rubric.items.map(i => ({ id: i.id, criterion: i.criterion, points: i.points })))}\n\n學生作答：${answer}`,
    maxTokens: 1200,
  });
  if (!res.ok || !res.data || typeof res.data !== 'object') return null;
  const out = {};
  for (const item of rubric.items) {
    const v = res.data[item.id];
    if (v && ['pass', 'fail', 'uncertain'].includes(v.verdict)) {
      out[item.id] = {
        verdict: v.verdict,
        confidence: Math.max(0, Math.min(1, Number(v.confidence) || 0.6)),
        evidence: String(v.evidence || '').slice(0, 180),
        engine: `openrouter:${res.model}`,
      };
    }
  }
  return Object.keys(out).length ? out : null;
}

function updateMastery(details) {
  const ts = now();
  const byTag = new Map();
  for (const d of details) {
    const tag = d.knowledgeTag;
    const cur = byTag.get(tag) || { awarded: 0, points: 0 };
    cur.awarded += d.awarded;
    cur.points += d.points;
    byTag.set(tag, cur);
  }
  for (const [tag, cur] of byTag.entries()) {
    const ratio = cur.points ? cur.awarded / cur.points : 0;
    const row = get('SELECT score, attempts FROM mastery WHERE knowledge_tag = ?', [tag]);
    const next = row ? Math.round((0.6 * row.score + 0.4 * ratio) * 1000) / 1000 : ratio;
    if (row) {
      run('UPDATE mastery SET score = ?, attempts = ?, updated_at = ? WHERE knowledge_tag = ?', [
        next, row.attempts + 1, ts, tag,
      ]);
    } else {
      run('INSERT INTO mastery (knowledge_tag, score, attempts, updated_at) VALUES (?, ?, 1, ?)', [
        tag, next, ts,
      ]);
    }
  }
}

async function gradeAnswer(question, studentAnswer) {
  const rubric = getRubric(question.id);
  if (!rubric) throw new Error(`No rubric found for question ${question.id}`);

  const semanticMap = await llmSemantic(question, rubric, studentAnswer);
  const engineMode = semanticMap ? 'hybrid-openrouter' : 'rules-only';
  const details = [];
  let deterministicScore = 0;
  let semanticScore = 0;
  let needsReview = false;

  for (const item of rubric.items) {
    // Deterministic layer: query SQL rule table populated at rubric creation
    const rules = getRulesForItem(item.id);
    const pos = rules.filter(r => r.kind === 'positive' && testPattern(r.pattern, studentAnswer));
    const neg = rules.filter(r => r.kind === 'negative' && testPattern(r.pattern, studentAnswer));
    const detHit = pos.length > 0;

    const sem = semanticMap?.[item.id] || heuristicSemantic(item, studentAnswer);
    let status;
    let awarded = 0;
    let reason = '';

    if (detHit && sem.verdict === 'pass' && neg.length === 0) {
      status = 'pass';
      awarded = item.points;
      reason = '規則層與語義層一致通過';
    } else if (!detHit && sem.verdict === 'fail') {
      status = 'fail';
      awarded = 0;
      reason = '兩層均未命中';
    } else {
      status = 'needs_teacher_review';
      awarded = detHit ? item.points : 0;
      needsReview = true;
      reason = neg.length
        ? '命中負面／反例模式，須人工覆核'
        : (detHit ? '規則命中但語義層未確認' : '語義層傾向通過但規則未命中');
    }

    deterministicScore += detHit ? item.points : 0;
    semanticScore += sem.verdict === 'pass' ? item.points : 0;

    details.push({
      rubricItemId: item.id,
      criterion: item.criterion,
      points: item.points,
      knowledgeTag: item.knowledgeTag,
      status,
      awarded,
      reason,
      deterministic: {
        hit: detHit,
        matchedPatterns: pos.map(r => r.pattern),
        antiPatterns: neg.map(r => r.pattern),
      },
      semantic: sem,
      evidence: sem.evidence || (pos.length ? `規則命中：${pos[0].pattern}` : '無命中證據'),
    });
  }

  const totalMarks = rubric.items.reduce((a, b) => a + b.points, 0);
  const finalScore = Math.round(details.reduce((a, b) => a + b.awarded, 0) * 10) / 10;
  const ratio = totalMarks ? finalScore / totalMarks : 0;
  updateMastery(details);

  const submissionId = uid('sub');
  const trace = {
    submissionId, questionId: question.id, mode: engineMode,
    totalMarks, finalScore, ratio, needsReview, details,
    createdAt: now(),
  };
  run(
    `INSERT INTO submissions
      (id, question_id, student_answer, deterministic_score, semantic_score, final_score, total_marks, mode, trace_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      submissionId, question.id, studentAnswer,
      Math.round(deterministicScore * 10) / 10,
      Math.round(semanticScore * 10) / 10,
      finalScore, totalMarks, engineMode, JSON.stringify(trace), trace.createdAt,
    ],
  );

  return trace;
}

function teacherView() {
  const mastery = all('SELECT * FROM mastery ORDER BY score ASC');
  const submissions = all('SELECT * FROM submissions ORDER BY created_at DESC LIMIT 20');
  const ruleHits = all(
    `SELECT ri.criterion, ri.knowledge_tag, ri.points,
            SUM(CASE WHEN rp.kind = 'positive' THEN 1 ELSE 0 END) AS positive_rules
       FROM rubric_items ri
       LEFT JOIN rule_patterns rp ON rp.rubric_item_id = ri.id
      GROUP BY ri.id`,
  );
  return {
    mastery: mastery.map(m => ({ tag: m.knowledge_tag, score: m.score, attempts: m.attempts })),
    recentSubmissions: submissions.map(s => ({
      id: s.id, questionId: s.question_id, finalScore: s.final_score,
      totalMarks: s.total_marks, mode: s.mode, createdAt: s.created_at,
      needsReview: JSON.parse(s.trace_json).needsReview,
    })),
    rubricCount: ruleHits.length,
    weakestTags: mastery.filter(m => m.score < 0.999).slice(0, 3).map(m => m.knowledge_tag),
  };
}

module.exports = { gradeAnswer, teacherView, heuristicSemantic, testPattern };
