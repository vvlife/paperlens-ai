# AGENTS.md — PaperLens AI

## What this project is
A zero-dependency Node.js web app for ForgeHacks December 2026 (AI + Education).
It turns an exam paper into structured rubric items, generates tiered practice, and grades student answers with a **hybrid deterministic + semantic pipeline** where every awarded point cites a rubric item.

## Requirements
- **Node.js >= 22.5** (uses built-in `node:sqlite`; experimental warning is expected and harmless).
- No `npm install` needed. No external packages.
- Optional: `OPENROUTER_API_KEY` in `.env` or environment for LLM-assisted parsing/rubric/semantic grading. Without a key the app runs fully on deterministic regex + SQLite rules + keyword heuristics.

## How to run (one command)
```bash
npm start
# open http://127.0.0.1:4173
```
Or headless demo:
```bash
npm run demo
```
Tests:
```bash
npm test
```

## Architecture
- `server.js` — HTTP server + REST API (`/api/demo`, `/api/parse`, `GET/PUT /api/rubric`, `GET/POST /api/practice`, `/api/practice/targeted`, `/api/practice/grade`, `/api/tags`, `/api/grade`, `/api/teacher`, `/api/sample`, `/api/config`, `/api/reset`)
- `src/db.js` — SQLite schema including the `rule_patterns` SQL rule table and targeted-practice columns (auto-migrated on startup)
- `src/llm.js` — OpenRouter client (`openrouter/free` by default); graceful fallback when no key
- `src/agents/parser.js` — Agent 1: question segmentation + knowledge tagging
- `src/agents/rubric.js` — Agent 2: structured `rubric_items` + regex rules persisted to SQLite; `updateRubric()` for teacher edits with full rule resync
- `src/agents/generator.js` — Agent 3: tiered practice (基礎 / 進階 / 拔尖) + `listPractice()`
- `src/agents/targeted.js` — Targeted practice synthesis for weak knowledge tags (tag banks + scenario fallback + LLM), dedup by normalized prompt, and inline grading of targeted answers
- `src/agents/grader.js` — Agent 4: SQL rule layer + semantic layer + disagreement → `needs_teacher_review`; EMA mastery tracking
- `public/` — Traditional Chinese single-page UI designed for screen recording
- `sample-paper.txt`, `sample-answer.txt` — DSE-style synthetic demo data (no real student data)

## Conventions
- Use Traditional Chinese in UI and sample content (Hong Kong DSE / STREAM context).
- Never commit API keys, `.env`, or `data/*.db`.
- All judging claims must be verifiable from `trace_json` and the SQLite rule table.
