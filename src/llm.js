'use strict';

const DEFAULT_MODEL = process.env.OPENROUTER_MODEL || 'openrouter/free';
const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';

function mode() {
  if (process.env.PAPERLENS_FORCE_RULES === '1') return 'rules-only';
  return process.env.OPENROUTER_API_KEY ? 'hybrid-openrouter' : 'rules-only';
}

function extractJSON(text) {
  if (!text) return null;
  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try { return JSON.parse(cleaned); } catch (_) { /* continue */ }
  const first = cleaned.indexOf('{');
  const arr = cleaned.indexOf('[');
  const start = first === -1 ? arr : (arr === -1 ? first : Math.min(first, arr));
  if (start === -1) return null;
  const open = cleaned[start] === '[' ? ']' : '}';
  const last = cleaned.lastIndexOf(open);
  if (last <= start) return null;
  try { return JSON.parse(cleaned.slice(start, last + 1)); } catch (_) { return null; }
}

async function callLLM({ system, user, json = true, maxTokens = 1400 }) {
  if (mode() !== 'hybrid-openrouter') {
    return { ok: false, reason: 'no-key', data: null, model: null };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Authorization': `Bearer ${process.env.OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://forgehacks-december-2026.devpost.com/',
        'X-Title': 'PaperLens AI',
      },
      body: JSON.stringify({
        model: DEFAULT_MODEL,
        temperature: 0.2,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });
    if (!res.ok) {
      return { ok: false, reason: `http-${res.status}`, data: null, model: DEFAULT_MODEL };
    }
    const body = await res.json();
    const text = body?.choices?.[0]?.message?.content || '';
    return {
      ok: true,
      reason: 'ok',
      text,
      data: json ? extractJSON(text) : null,
      model: body?.model || DEFAULT_MODEL,
    };
  } catch (err) {
    return { ok: false, reason: err.name === 'AbortError' ? 'timeout' : 'network-error', data: null, model: DEFAULT_MODEL };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { mode, callLLM, extractJSON, DEFAULT_MODEL };
