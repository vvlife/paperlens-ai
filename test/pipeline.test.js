'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fullPipeline } = require('../src/pipeline');
const { resetDemoData } = require('../src/db');
const { parseMarks, detectTags } = require('../src/agents/parser');

const ROOT = path.join(__dirname, '..');

test('parseMarks sums subquestion marks', () => {
  assert.equal(parseMarks('(a) 求平均數。（4 分）\n(b) 提出改善。（3 分）'), 7);
});

test('detectTags identifies statistics and machine learning', () => {
  assert.ok(detectTags('求平均數與中位數，指出離群值').includes('數據分析'));
  assert.ok(detectTags('training data 只包含過往兩屆').includes('機器學習'));
});

test('full pipeline parses, builds rubric, generates practice, grades hybrid and updates mastery', async () => {
  process.env.PAPERLENS_FORCE_RULES = '1';
  resetDemoData();
  const r = await fullPipeline({
    rawText: fs.readFileSync(path.join(ROOT, 'sample-paper.txt'), 'utf8'),
    studentAnswer: fs.readFileSync(path.join(ROOT, 'sample-answer.txt'), 'utf8'),
  });
  assert.equal(r.parsed.questions.length, 2);
  assert.equal(r.rubric.items.length, 5);
  assert.equal(r.rubric.items.reduce((a, i) => a + i.points, 0), 7);
  assert.equal(r.practice.items.length, 3);
  assert.deepEqual(r.practice.items.map(i => i.tier), ['基礎', '進階', '拔尖']);
  assert.equal(r.grading.mode, 'rules-only');
  assert.equal(r.grading.needsReview, true);
  assert.ok(r.grading.details.some(d => d.status === 'pass'));
  assert.ok(r.grading.details.some(d => d.status === 'needs_teacher_review'));
  assert.ok(r.teacher.mastery.length > 0);
});
