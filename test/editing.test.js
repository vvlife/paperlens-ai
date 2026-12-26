'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fullPipeline } = require('../src/pipeline');
const { resetDemoData, getRulesForItem, all } = require('../src/db');
const { updateRubric } = require('../src/agents/rubric');
const { generateTargetedPractice, gradeTargetedPractice } = require('../src/agents/targeted');
const { listPractice } = require('../src/agents/generator');

const ROOT = path.join(__dirname, '..');
process.env.PAPERLENS_FORCE_RULES = '1';

async function seed() {
  resetDemoData();
  return fullPipeline({
    rawText: fs.readFileSync(path.join(ROOT, 'sample-paper.txt'), 'utf8'),
    studentAnswer: fs.readFileSync(path.join(ROOT, 'sample-answer.txt'), 'utf8'),
  });
}

test('teacher can edit rubric items and rule_patterns plus grading follow the edits', async () => {
  const r = await seed();
  const items = r.rubric.items.map((item, i) => i === 1
    ? { ...item, criterion: '自訂：必须寫出 150 與中位數', points: 2, patterns: ['150', '中位數'], antiPatterns: ['唔知'] }
    : item);
  const updated = updateRubric(r.question.id, items);
  assert.equal(updated.mode, 'teacher-edited');
  assert.equal(updated.items.length, 5);
  assert.equal(updated.items[1].criterion, '自訂：必须寫出 150 與中位數');
  assert.equal(updated.items[1].points, 2);
  const rules = getRulesForItem(updated.items[1].id);
  assert.equal(rules.filter(x => x.kind === 'positive').length, 2);
  assert.equal(rules.filter(x => x.kind === 'negative').length, 1);
  assert.equal(all('SELECT COUNT(*) AS n FROM rubric_items WHERE question_id = ?', [r.question.id])[0].n, 5);
});

test('targeted practice generates new tagged questions without repeating and can be graded', async () => {
  const r = await seed();
  const res1 = await generateTargetedPractice({
    question: r.question, rubric: r.rubric,
    focusTags: ['極值與穩健性'], count: 3, tier: '自動',
  });
  assert.equal(res1.items.length, 3);
  assert.deepEqual([...new Set(res1.items.map(i => i.knowledgeTag))], ['極值與穩健性']);
  assert.ok(res1.items.every(i => i.origin === 'targeted' && i.checklist.length > 0));
  const prompts1 = new Set(res1.items.map(i => i.prompt));

  const res2 = await generateTargetedPractice({
    question: r.question, rubric: r.rubric,
    focusTags: ['極值與穩健性'], count: 2, tier: '自動',
  });
  assert.equal(res2.items.length, 2);
  assert.ok(res2.items.every(i => !prompts1.has(i.prompt)), '不應重複既有題目');

  const target = res1.items[0];
  const graded = await gradeTargetedPractice(target.id, target.referenceAnswer);
  assert.equal(graded.practiceId, target.id);
  assert.ok(graded.grading.finalScore > 0);
  assert.equal(graded.grading.details.length, target.checklist.length);
  assert.ok(graded.teacher.mastery.some(m => m.tag === '極值與穩健性'));
  assert.equal(listPractice(r.question.id).length, 3 + 3 + 2);
});
