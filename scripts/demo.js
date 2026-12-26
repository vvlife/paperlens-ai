'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fullPipeline } = require('../src/pipeline');
const { resetDemoData } = require('../src/db');

async function main() {
  resetDemoData();
  const root = path.join(__dirname, '..');
  const result = await fullPipeline({
    rawText: fs.readFileSync(path.join(root, 'sample-paper.txt'), 'utf8'),
    studentAnswer: fs.readFileSync(path.join(root, 'sample-answer.txt'), 'utf8'),
  });
  console.log(`PaperLens AI demo (${(result.elapsedMs / 1000).toFixed(2)}s, mode=${result.grading.mode})`);
  console.log(`Parsed ${result.parsed.questions.length} questions, ${result.rubric.items.length} rubric items, ${result.practice.items.length} practice items`);
  console.log(`Grade: ${result.grading.finalScore} / ${result.grading.totalMarks}, needsTeacherReview=${result.grading.needsReview}`);
  for (const d of result.grading.details) {
    console.log(`  [${d.status}] ${d.criterion.slice(0, 42)} → ${d.awarded}/${d.points} | ${d.reason}`);
  }
}

main().catch(err => { console.error(err); process.exit(1); });
