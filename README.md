# PaperLens AI｜試卷拆解官

**ForgeHacks December 2026 · Track: AI + Education**

Turn a DSE / STREAM exam paper into an executable rubric, generate tiered practice, and grade student answers with a **traceable hybrid engine** (deterministic regex + SQL rules + LLM semantics). Every awarded mark cites a rubric item; whenever layers disagree, the item is flagged `needs_teacher_review` instead of pretending certainty.

## Why it is not just an LLM wrapper

| Layer | What it does |
|---|---|
| Parser Agent | Segments questions, sums subquestion marks, tags knowledge points |
| Rubric Builder | Emits structured `rubric_items` and stores regex rules in the SQLite `rule_patterns` table; **fully teacher-editable** (add / edit / delete criteria, points, tags, regex rules; edits resync `rule_patterns` and immediately re-grade) |
| Practice Generator | Produces 基礎 / 進階 / 拔尖 practice from weak knowledge tags, plus **on-demand targeted questions** for selected weak tags (curated tag banks + scenario synthesis, never repeating existing prompts) |
| Hybrid Grader | SQL rule layer → semantic layer (OpenRouter free model, or keyword heuristic fallback) → consensus; disagreement escalates to teacher; EMA mastery per knowledge tag. Also grades answers to newly generated targeted questions, closing the weak → practice → mastery loop |

Runs **with zero API keys and zero npm dependencies** (Node.js >= 22.5, built-in `node:sqlite`). Setting `OPENROUTER_API_KEY` upgrades parsing, rubric, practice and semantic grading to LLM-assisted mode (`openrouter/free` by default).

## Quick start

```bash
npm start
# http://127.0.0.1:4173  → click 「一鍵 Demo」
```

```bash
npm run demo   # headless full pipeline
npm test       # node --test
```

`.env.example` shows the optional key. Never commit `.env` or `data/*.db`.

`rubric.schema.json` defines the executable rubric contract (`rubric_items` → `rule_patterns`), so teachers or other agents can author/validate rubrics outside the UI.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/sample` | Synthetic sample paper + sample answer |
| GET | `/api/config` | `mode` (`rules-only` / `hybrid-openrouter`), `hasKey` |
| POST | `/api/demo` | Full 4-agent pipeline in one call |
| POST | `/api/parse` | Parser agent |
| GET / PUT | `/api/rubric` | Read rubric / teacher edit (`{questionId, items, answer?}`), resyncs `rule_patterns` and optionally re-grades |
| GET / POST | `/api/practice` | Read all practice items / tiered practice generator |
| POST | `/api/practice/targeted` | Generate new questions for weak tags (`{questionId, focusTags, count, tier}`); deduped against existing prompts |
| POST | `/api/practice/grade` | Grade an answer to a targeted practice item + update that tag's mastery |
| GET | `/api/tags` | Rubric knowledge tags + weakest tags |
| POST | `/api/grade` | Hybrid grader + mastery update |
| GET | `/api/teacher` | Mastery heatmap + review flags |
| POST | `/api/reset` | Reset local demo DB |

## Demo flow (3-minute video)
1. Load `sample-paper.txt` → parse 2 questions / 14 marks
2. Show 5 structured rubric items with regex rules from SQLite
3. **Edit a rubric item live** (change criterion / points / regex, or add a new item) → save → rules re-sync and the grade updates immediately
4. Show tiered practice (基礎 / 進階 / 拔尖), then **click 「生成新題」** on the auto-detected weakest tag → new targeted questions appear
5. Answer a targeted question inline → hybrid grading updates that tag's mastery
6. Grade `sample-answer.txt`: 6 / 7, **1 item flagged `needs_teacher_review`**; teacher dashboard shows weakest knowledge tag

## License
MIT
