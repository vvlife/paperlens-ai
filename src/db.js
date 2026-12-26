'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

let sqlite;
try {
  sqlite = require('node:sqlite');
} catch (err) {
  console.error('PaperLens AI requires Node.js >= 22.5 with node:sqlite.');
  console.error('Current Node:', process.version);
  process.exit(1);
}

const DATA_DIR = process.env.PAPERLENS_DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const dbPath = path.join(DATA_DIR, 'paperlens.db');
const db = new sqlite.DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS papers (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    subject TEXT NOT NULL,
    raw_text TEXT NOT NULL,
    mode TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS questions (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    prompt TEXT NOT NULL,
    marks REAL NOT NULL,
    knowledge_tags TEXT NOT NULL,
    question_type TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS rubric_items (
    id TEXT PRIMARY KEY,
    question_id TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    criterion TEXT NOT NULL,
    points REAL NOT NULL,
    keywords TEXT NOT NULL,
    patterns TEXT NOT NULL,
    anti_patterns TEXT NOT NULL,
    knowledge_tag TEXT NOT NULL,
    source TEXT NOT NULL
  );

  -- SQL rule table consumed by the deterministic grading layer
  CREATE TABLE IF NOT EXISTS rule_patterns (
    id TEXT PRIMARY KEY,
    rubric_item_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    pattern TEXT NOT NULL,
    weight REAL NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS practice_items (
    id TEXT PRIMARY KEY,
    question_id TEXT NOT NULL,
    tier TEXT NOT NULL,
    prompt TEXT NOT NULL,
    hint TEXT NOT NULL,
    reference_answer TEXT NOT NULL,
    knowledge_tag TEXT NOT NULL,
    origin TEXT NOT NULL DEFAULT 'tiered',
    rubric_focus TEXT NOT NULL DEFAULT '[]',
    checklist_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS submissions (
    id TEXT PRIMARY KEY,
    question_id TEXT NOT NULL,
    student_answer TEXT NOT NULL,
    deterministic_score REAL NOT NULL,
    semantic_score REAL NOT NULL,
    final_score REAL NOT NULL,
    total_marks REAL NOT NULL,
    mode TEXT NOT NULL,
    trace_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS mastery (
    knowledge_tag TEXT PRIMARY KEY,
    score REAL NOT NULL,
    attempts INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

// Migrate existing local DBs created before targeted practice columns existed.
const practiceCols = new Set(db.prepare('PRAGMA table_info(practice_items)').all().map(c => c.name));
for (const [col, decl] of Object.entries({
  origin: "TEXT NOT NULL DEFAULT 'tiered'",
  rubric_focus: "TEXT NOT NULL DEFAULT '[]'",
  checklist_json: "TEXT NOT NULL DEFAULT '[]'",
  created_at: "TEXT NOT NULL DEFAULT ''",
})) {
  if (!practiceCols.has(col)) {
    db.exec(`ALTER TABLE practice_items ADD COLUMN ${col} ${decl}`);
  }
}
run("UPDATE practice_items SET created_at = ? WHERE created_at IS NULL OR created_at = ''", [nowIso()]);

function nowIso() {
  return new Date().toISOString();
}

function uid(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function now() {
  return new Date().toISOString();
}

function run(sql, params = []) {
  return db.prepare(sql).run(...params);
}

function all(sql, params = []) {
  return db.prepare(sql).all(...params);
}

function get(sql, params = []) {
  return db.prepare(sql).get(...params);
}

function replaceRulesForRubric(rubricItemId, patterns, antiPatterns = []) {
  run('DELETE FROM rule_patterns WHERE rubric_item_id = ?', [rubricItemId]);
  for (const p of patterns || []) {
    run('INSERT INTO rule_patterns (id, rubric_item_id, kind, pattern, weight) VALUES (?, ?, ?, ?, ?)', [
      uid('rule'), rubricItemId, 'positive', p, 1,
    ]);
  }
  for (const p of antiPatterns || []) {
    run('INSERT INTO rule_patterns (id, rubric_item_id, kind, pattern, weight) VALUES (?, ?, ?, ?, ?)', [
      uid('rule'), rubricItemId, 'negative', p, 1,
    ]);
  }
}

function getRulesForItem(rubricItemId) {
  return all(
    `SELECT rp.kind, rp.pattern, rp.weight
       FROM rule_patterns rp
       JOIN rubric_items ri ON ri.id = rp.rubric_item_id
      WHERE rp.rubric_item_id = ?
      ORDER BY rp.kind, rp.id`,
    [rubricItemId],
  );
}

function resetDemoData() {
  for (const t of ['papers', 'questions', 'rubric_items', 'rule_patterns', 'practice_items', 'submissions', 'mastery']) {
    run(`DELETE FROM ${t}`);
  }
}

module.exports = { db, dbPath, uid, now, run, all, get, replaceRulesForRubric, getRulesForItem, resetDemoData };
