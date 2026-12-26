'use strict';

const { parsePaper } = require('./agents/parser');
const { buildRubric, getRubric } = require('./agents/rubric');
const { generatePractice } = require('./agents/generator');
const { gradeAnswer, teacherView } = require('./agents/grader');

async function fullPipeline({ rawText, studentAnswer, questionIndex = 0 }) {
  const started = Date.now();
  const parsed = await parsePaper(rawText);
  const question = parsed.questions[questionIndex] || parsed.questions[0];
  const rubric = await buildRubric(question);
  const practice = await generatePractice(question, rubric);
  const grading = await gradeAnswer(question, studentAnswer || '');
  return {
    elapsedMs: Date.now() - started,
    parsed,
    question,
    rubric: getRubric(question.id) || rubric,
    practice,
    grading,
    teacher: teacherView(),
  };
}

module.exports = { fullPipeline };
