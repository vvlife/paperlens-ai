'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { parsePaper } = require('./src/agents/parser');
const { buildRubric, getRubric, updateRubric } = require('./src/agents/rubric');
const { generatePractice, listPractice } = require('./src/agents/generator');
const { generateTargetedPractice, gradeTargetedPractice, getRubricTags } = require('./src/agents/targeted');
const { gradeAnswer, teacherView } = require('./src/agents/grader');
const { fullPipeline } = require('./src/pipeline');
const { mode } = require('./src/llm');
const { resetDemoData, get } = require('./src/db');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 4173);
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error('Payload too large');
    chunks.push(chunk);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      if (req.method === 'GET' && url.pathname === '/api/config') {
        return sendJson(res, 200, { mode: mode(), hasKey: Boolean(process.env.OPENROUTER_API_KEY) });
      }
      if (req.method === 'GET' && url.pathname === '/api/sample') {
        return sendJson(res, 200, {
          paper: fs.readFileSync(path.join(ROOT, 'sample-paper.txt'), 'utf8'),
          answer: fs.readFileSync(path.join(ROOT, 'sample-answer.txt'), 'utf8'),
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/reset') {
        resetDemoData();
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'GET' && url.pathname === '/api/teacher') {
        return sendJson(res, 200, teacherView());
      }
      if (req.method === 'GET' && url.pathname === '/api/rubric') {
        return sendJson(res, 200, getRubric(String(url.searchParams.get('questionId') || '')) || { items: [] });
      }
      if (req.method === 'GET' && url.pathname === '/api/practice') {
        return sendJson(res, 200, { items: listPractice(String(url.searchParams.get('questionId') || '')) });
      }
      if (req.method === 'GET' && url.pathname === '/api/tags') {
        return sendJson(res, 200, { tags: getRubricTags(String(url.searchParams.get('questionId') || '')), weakest: teacherView().weakestTags });
      }
      if (req.method === 'PUT' && url.pathname === '/api/rubric') {
        const body = await readBody(req);
        const rubric = updateRubric(String(body.questionId || ''), body.items);
        const qRow = get('SELECT * FROM questions WHERE id = ?', [rubric.questionId]);
        const question = qRow
          ? { id: qRow.id, prompt: qRow.prompt, knowledgeTags: JSON.parse(qRow.knowledge_tags) }
          : { id: rubric.questionId, prompt: String(body.prompt || ''), knowledgeTags: body.knowledgeTags || ['綜合'] };
        const grading = body.answer !== undefined
          ? await gradeAnswer(question, String(body.answer || '')) : null;
        return sendJson(res, 200, { rubric, grading, teacher: teacherView() });
      }
      if (req.method === 'POST') {
        const body = await readBody(req);
        if (url.pathname === '/api/demo') {
          const result = await fullPipeline({
            rawText: body.paper || fs.readFileSync(path.join(ROOT, 'sample-paper.txt'), 'utf8'),
            studentAnswer: body.answer || fs.readFileSync(path.join(ROOT, 'sample-answer.txt'), 'utf8'),
            questionIndex: Number(body.questionIndex || 0),
          });
          return sendJson(res, 200, result);
        }
        if (url.pathname === '/api/parse') {
          return sendJson(res, 200, await parsePaper(String(body.paper || '')));
        }
        if (url.pathname === '/api/rubric') {
          const q = { id: body.questionId, prompt: body.prompt, marks: Number(body.marks || 4), knowledgeTags: body.knowledgeTags || ['綜合'] };
          return sendJson(res, 200, body.questionId && !body.prompt && getRubric(body.questionId)
            ? getRubric(body.questionId)
            : await buildRubric(q));
        }
        if (url.pathname === '/api/practice') {
          const rubric = getRubric(body.questionId) || { items: [] };
          const q = { id: body.questionId, prompt: body.prompt || '', knowledgeTags: body.knowledgeTags || ['綜合'] };
          return sendJson(res, 200, await generatePractice(q, rubric));
        }
        if (url.pathname === '/api/grade') {
          const q = { id: body.questionId, prompt: body.prompt || '', knowledgeTags: body.knowledgeTags || ['綜合'] };
          return sendJson(res, 200, await gradeAnswer(q, String(body.answer || '')));
        }
        if (url.pathname === '/api/practice/targeted') {
          const qid = String(body.questionId || '');
          const qRow = qid ? get('SELECT * FROM questions WHERE id = ?', [qid]) : null;
          const question = qRow
            ? { id: qRow.id, prompt: qRow.prompt, knowledgeTags: JSON.parse(qRow.knowledge_tags) }
            : { id: qid, prompt: String(body.prompt || ''), knowledgeTags: body.knowledgeTags || ['綜合'] };
          const rubric = getRubric(qid) || { questionId: qid, items: [] };
          return sendJson(res, 200, await generateTargetedPractice({
            question, rubric,
            focusTags: body.focusTags || [],
            count: body.count || 3,
            tier: body.tier || '自動',
            extraHint: String(body.extraHint || ''),
          }));
        }
        if (url.pathname === '/api/practice/grade') {
          return sendJson(res, 200, await gradeTargetedPractice(String(body.practiceId || ''), String(body.answer || '')));
        }
      }
      return sendJson(res, 404, { error: 'unknown api endpoint' });
    }

    const rel = url.pathname === '/' ? '/index.html' : url.pathname;
    const file = path.join(PUBLIC, path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, ''));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  } catch (err) {
    console.error('[paperlens]', err.message);
    sendJson(res, 400, { error: err.message });
  }
});

if (require.main === module) {
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`PaperLens AI running at http://127.0.0.1:${PORT} (mode: ${mode()})`);
  });
}

module.exports = { server };
