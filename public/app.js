const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
let state = null;
let startTime = 0;

function switchTab(name) {
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab-body').forEach(d => d.classList.toggle('hidden', d.id !== `tab-${name}`));
}

async function api(path, options) {
  let method = 'GET';
  let payload;
  if (options !== undefined) {
    if (options && typeof options === 'object' && 'method' in options) {
      method = options.method;
      payload = options.body;
    } else {
      method = 'POST';
      payload = options;
    }
  }
  const res = await fetch(path, method === 'GET'
    ? { method }
    : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function renderQuestions(result) {
  const qs = result.parsed.questions;
  $('#tab-questions').innerHTML = `
    <div class="banner"><b>Parser 完成</b>：辨識 ${qs.length} 題，共 ${qs.reduce((a,q)=>a+q.marks,0)} 分｜${esc(result.parsed.detail)}</div>
    ${qs.map((q, i) => `
      <div class="card">
        <div class="card-title"><h3>第 ${q.idx} 題 ${i === 0 ? '（本次示範批改）' : ''}</h3><span class="pill">${q.marks} 分</span></div>
        <div class="prompt-text">${esc(q.prompt)}</div>
        <div class="meta-row">
          ${q.knowledgeTags.map(t => `<span class="chip">${esc(t)}</span>`).join('')}
          <span class="chip">${esc(q.questionType)}</span>
        </div>
      </div>`).join('')}`;
}

function rubricCard(item, i) {
  const v = item || { criterion: '', points: 1, knowledgeTag: '', patterns: [], antiPatterns: [], keywords: [] };
  const list = (arr) => Array.isArray(arr) ? arr.join(', ') : String(arr || '');
  return `
    <div class="card rubric-edit" data-rub-id="${esc(v.id || '')}">
      <div class="rubric-edit-head">
        <span class="pill">R${i + 1}</span>
        <input class="inp criterion-in" data-field="criterion" value="${esc(v.criterion)}" placeholder="評分點描述，例如：正確計算中位數 = 150" />
        <input class="inp num-in" type="number" step="0.5" min="0.5" data-field="points" value="${esc(v.points)}" />
        <span class="unit">分</span>
        <button class="danger" data-action="rubric-remove">刪除</button>
      </div>
      <div class="rubric-edit-grid">
        <label>知識點<input class="inp" data-field="knowledgeTag" value="${esc(v.knowledgeTag)}" placeholder="例如：極值與穩健性" /></label>
        <label>關鍵詞（逗號分隔）<input class="inp" data-field="keywords" value="${esc(list(v.keywords))}" placeholder="中位數, 150" /></label>
        <label>正向正則規則（逗號分隔）<input class="inp mono" data-field="patterns" value="${esc(list(v.patterns))}" placeholder="150, 中位.{0,16}150" /></label>
        <label>反例正則（可空）<input class="inp mono" data-field="antiPatterns" value="${esc(list(v.antiPatterns))}" placeholder="唔知|不知道" /></label>
      </div>
    </div>`;
}

function renderRubric(result) {
  const items = result.rubric.items;
  const total = items.reduce((a, i) => a + Number(i.points || 0), 0);
  const questionMarks = state?.question?.marks;
  const diff = questionMarks != null && Math.abs(total - questionMarks) > 0.01;
  $('#rubric-summary').innerHTML = `<b>可編輯 Rubric</b>：${items.length} 條評分點，合計 <b>${total}</b> 分${questionMarks != null ? `（原題 ${questionMarks} 分${diff ? '，<span style="color:var(--warn)">分數不一致，可自行調整</span>' : '，一致'}）` : ''}｜儲存後同步更新 SQLite 正則規則表並重新批改`;
  $('#rubric-list').innerHTML = items.map(rubricCard).join('');
}

function collectRubricItems() {
  return [...document.querySelectorAll('#rubric-list .rubric-edit')].map(card => {
    const f = (name) => card.querySelector(`[data-field="${name}"]`).value;
    return {
      id: card.dataset.rubId || undefined,
      criterion: f('criterion'), points: Number(f('points')),
      knowledgeTag: f('knowledgeTag'),
      keywords: f('keywords'), patterns: f('patterns'), antiPatterns: f('antiPatterns'),
    };
  });
}

function renderTagPicker() {
  if (!state) return;
  const weak = new Set(state.teacher?.weakestTags || []);
  const tags = [...new Set([
    ...(state.rubric?.items || []).map(i => i.knowledgeTag),
    ...(state.teacher?.mastery || []).map(m => m.tag),
  ])].filter(Boolean);
  const checked = weak.size ? weak : new Set(tags.slice(0, 1));
  $('#target-tags').innerHTML = tags.map(t => `
    <label class="tag-opt ${weak.has(t) ? 'weak' : ''}">
      <input type="checkbox" value="${esc(t)}" ${checked.has(t) ? 'checked' : ''} />
      ${esc(t)}${weak.has(t) ? ' · 薄弱' : ''}
    </label>`).join('');
  $('#practice-focus-hint').textContent = weak.size
    ? `自動鎖定薄弱知識點：${[...weak].join('、')}（可勾選調整）`
    : '目前無低於 100% 的知識點，已預選首個知識點（可自行勾選）';
}

function renderPractice(result) {
  const targeted = state?.targetedItems || [];
  const tiered = state?.practiceAll?.filter(p => p.origin !== 'targeted') || result.practice.items;
  $('#practice-list').innerHTML = tiered.map(p => `
    <div class="card">
      <div class="tier-tag">${esc(p.tier)}｜${esc(p.knowledgeTag)}</div>
      <p class="prompt-text">${esc(p.prompt)}</p>
      <p class="evidence"><b>提示：</b>${esc(p.hint)}</p>
      <p class="evidence"><b>參考答案：</b>${esc(p.referenceAnswer)}</p>
    </div>`).join('');
  $('#targeted-count').textContent = `${targeted.length} 題`;
  $('#targeted-list').innerHTML = targeted.map(p => `
    <div class="card targeted-card" data-prac-id="${esc(p.id)}">
      <div class="targeted-head">
        <span class="badge-new">針對新題</span>
        <span class="tier-tag">${esc(p.tier)}｜${esc(p.knowledgeTag)}</span>
        ${(p.rubricFocus || []).slice(0, 1).map(c => `<span class="chip">對應評分點：${esc(c)}</span>`).join('')}
      </div>
      <p class="prompt-text">${esc(p.prompt)}</p>
      <p class="evidence"><b>提示：</b>${esc(p.hint)}</p>
      <p class="evidence"><b>參考答案：</b>${esc(p.referenceAnswer)}</p>
      <div class="try-row">
        <input class="inp" data-try-answer placeholder="輸入作答，即時用同一套混合引擎批改…" />
        <button class="ghost" data-action="practice-grade">批改這題</button>
      </div>
      <div class="try-result-slot"></div>
    </div>`).join('');
  renderTagPicker();
}

const STATUS_LABEL = { pass: '✅ 通過', fail: '❌ 未得分', needs_teacher_review: '⚠️ 需老師覆核' };
function renderGrading(result) {
  const g = result.grading;
  $('#tab-grading').innerHTML = `
    <div class="banner ${g.needsReview ? 'warn' : ''}">
      <b>混合判分結果：${g.finalScore} / ${g.totalMarks} 分</b>　${g.needsReview ? '· 已自動標記分歧評分點，交還老師覆核' : '· 全部評分點兩層一致'}
      <div class="evidence">規則層 ${g.details.filter(d=>d.deterministic.hit).length}/${g.details.length} 命中 · 語義層 ${g.details.filter(d=>d.semantic.verdict==='pass').length}/${g.details.length} 通過 · 模式：${esc(g.mode)}</div>
    </div>
    ${g.details.map((d, i) => `
      <div class="card">
        <div class="card-title">
          <h3>R${i+1} · ${esc(d.criterion)}</h3>
          <span class="pill ${d.status === 'pass' ? 'pass' : (d.status === 'fail' ? 'fail' : 'warn')}">${STATUS_LABEL[d.status]} · ${d.awarded}/${d.points}</span>
        </div>
        <div class="evidence"><b>判定依據：</b>${esc(d.reason)}｜${esc(d.evidence)}</div>
        <div class="meta-row">
          <span class="chip">規則：${d.deterministic.hit ? '命中 ' + esc(d.deterministic.matchedPatterns[0]) : '未命中'}</span>
          <span class="chip">語義：${esc(d.semantic.verdict)} (${d.semantic.confidence})</span>
          <span class="chip">${esc(d.semantic.engine)}</span>
        </div>
      </div>`).join('')}`;
}

function renderTeacher(result) {
  const t = result.teacher;
  const maxScore = Math.max(1, ...t.mastery.map(m => m.score));
  $('#tab-teacher').innerHTML = `
    <div class="banner"><b>班級錯因與掌握度</b>：按知識點追蹤（EMA 更新），最薄弱：${t.weakestTags.map(esc).join('、') || '尚無'}</div>
    <h3 style="margin:0 0 8px">知識點掌握度</h3>
    ${t.mastery.map(m => `
      <div class="bar-row">
        <div class="bar-label">${esc(m.tag)}</div>
        <div class="bar-track"><div class="bar-fill" style="width:${Math.round((m.score/maxScore)*100)}%"></div></div>
        <div class="bar-val">${Math.round(m.score*100)}%</div>
      </div>`).join('')}
    <h3 style="margin:20px 0 8px">最近批改紀錄</h3>
    ${t.recentSubmissions.map(s => `
      <div class="card" style="padding:10px 14px">
        <b>${s.finalScore} / ${s.totalMarks} 分</b>　${s.needsReview ? '<span class="pill warn">含需覆核項</span>' : '<span class="pill pass">兩層一致</span>'}
        <span class="chip" style="margin-left:8px">${esc(s.mode)}</span>
      </div>`).join('')}`;
}

async function renderAll(result) {
  state = result;
  const allPractice = await api(`/api/practice?questionId=${encodeURIComponent(result.question.id)}`);
  state.practiceAll = allPractice.items;
  state.targetedItems = allPractice.items.filter(p => p.origin === 'targeted');
  renderQuestions(result); renderRubric(result); renderPractice(result);
  renderGrading(result); renderTeacher(result);
  $('#rubric-msg').textContent = '';
  $('#practice-msg').textContent = '';
  $('#timer').textContent = `${(result.elapsedMs / 1000).toFixed(1)}s`;
  $('#mode-badge').textContent = result.grading.mode === 'hybrid-openrouter' ? 'OpenRouter 混合' : '規則引擎';
  $('#engine-detail').textContent = `模式：${result.grading.mode} · 確定性規則 + ${result.grading.mode === 'hybrid-openrouter' ? 'LLM' : '關鍵詞啟發式'}語義 × 逐條引用`;
  $('#status-hint').textContent = `完成：${result.parsed.questions.length} 題 / ${result.rubric.items.length} 條評分點 / ${result.practice.items.length} 題練習 / ${result.grading.finalScore} 分`;
}

async function runDemo() {
  const btn = $('#run-btn');
  btn.disabled = true; btn.textContent = '⏳ 拆解中…';
  startTime = performance.now();
  try {
    const result = await api('/api/demo', {
      paper: $('#paper-input').value,
      answer: $('#answer-input').value,
    });
    await renderAll(result);
    switchTab('questions');
  } catch (err) {
    $('#status-hint').textContent = `錯誤：${err.message}`;
  } finally {
    btn.disabled = false; btn.textContent = '▶ 一鍵 Demo：拆解 → 練習 → 批改';
  }
}

document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));
$('#run-btn').addEventListener('click', runDemo);
$('#load-sample-paper').addEventListener('click', async () => {
  const s = await api('/api/sample'); $('#paper-input').value = s.paper;
  $('#status-hint').textContent = '已載入範例試卷（14 分，兩題短答）';
});
$('#load-sample-answer').addEventListener('click', async () => {
  const s = await api('/api/sample'); $('#answer-input').value = s.answer;
  $('#status-hint').textContent = '已載入範例作答（含一個規則／語義分歧點）';
});
$('#upload-paper').addEventListener('click', () => $('#paper-file').click());
$('#paper-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (file) { $('#paper-input').value = await file.text(); $('#status-hint').textContent = `已載入 ${file.name}`; }
});
$('#reset-btn').addEventListener('click', async () => {
  await api('/api/reset', {});
  state = null; $('#timer').textContent = '0.0s';
  ['questions','grading','teacher'].forEach(t => $(`#tab-${t}`).innerHTML = '<div class="empty">尚未執行</div>');
  $('#rubric-list').innerHTML = '<div class="empty">尚未建立評分表</div>';
  $('#rubric-summary').textContent = '尚未建立評分表';
  $('#rubric-msg').textContent = '';
  $('#practice-list').innerHTML = '<div class="empty">尚未生成練習</div>';
  $('#targeted-list').innerHTML = '';
  $('#targeted-count').textContent = '0 題';
  $('#target-tags').innerHTML = '';
  $('#practice-msg').textContent = '';
  $('#status-hint').textContent = '已重置示範資料';
});

// --- Editable rubric ---
$('#rubric-add').addEventListener('click', () => {
  if (!state) return flash($('#rubric-msg'), '請先執行一鍵 Demo');
  const n = document.querySelectorAll('#rubric-list .rubric-edit').length;
  $('#rubric-list').insertAdjacentHTML('beforeend', rubricCard(null, n));
  $('#rubric-list').lastElementChild.querySelector('[data-field="criterion"]').focus();
});

$('#rubric-list').addEventListener('click', (e) => {
  if (e.target.dataset.action !== 'rubric-remove') return;
  e.target.closest('.rubric-edit').remove();
  [...document.querySelectorAll('#rubric-list .rubric-edit')].forEach((card, i) => {
    card.querySelector('.pill').textContent = `R${i + 1}`;
  });
});

$('#rubric-save').addEventListener('click', async () => {
  if (!state) return flash($('#rubric-msg'), '請先執行一鍵 Demo');
  const btn = $('#rubric-save');
  btn.disabled = true;
  try {
    const items = collectRubricItems();
    const res = await api('/api/rubric', {
      method: 'PUT',
      body: { questionId: state.question.id, items, answer: $('#answer-input').value },
    });
    state.rubric = res.rubric;
    state.grading = res.grading || state.grading;
    state.teacher = res.teacher;
    renderRubric(state); renderGrading(state); renderTeacher(state); renderTagPicker();
    const total = res.rubric.items.reduce((a, i) => a + i.points, 0);
    flash($('#rubric-msg'), `已儲存 ${res.rubric.items.length} 條評分點（合計 ${total} 分），SQLite 規則表已同步，批改結果：${res.grading ? res.grading.finalScore + '/' + res.grading.totalMarks + ' 分' : '未重新批改'}`, true);
    $('#status-hint').textContent = `Rubric 已編輯並重新批改：${res.grading ? res.grading.finalScore + ' 分' : ''}`;
  } catch (err) {
    flash($('#rubric-msg'), `儲存失敗：${err.message}`);
  } finally {
    btn.disabled = false;
  }
});

// --- Targeted practice ---
$('#target-generate').addEventListener('click', async () => {
  if (!state) return flash($('#practice-msg'), '請先執行一鍵 Demo');
  const btn = $('#target-generate');
  btn.disabled = true; btn.textContent = '出題中…';
  try {
    const focusTags = [...document.querySelectorAll('#target-tags input:checked')].map(i => i.value);
    const res = await api('/api/practice/targeted', {
      questionId: state.question.id,
      focusTags,
      count: Number($('#target-count').value),
      tier: $('#target-tier').value,
    });
    const known = new Set(state.targetedItems.map(p => p.id));
    for (const item of res.items) if (!known.has(item.id)) state.targetedItems.push(item);
    state.practiceAll = res.all || state.practiceAll;
    renderPractice(state);
    flash($('#practice-msg'), `已針對「${res.focusTags.join('、')}」生成 ${res.items.length} 題新練習（${res.mode.includes('openrouter') ? 'LLM 命題' : '知識點題庫'}）`, true);
    $('#status-hint').textContent = `針對練習新增 ${res.items.length} 題`;
  } catch (err) {
    flash($('#practice-msg'), `出題失敗：${err.message}`);
  } finally {
    btn.disabled = false; btn.textContent = '生成新題';
  }
});

$('#targeted-list').addEventListener('click', async (e) => {
  if (e.target.dataset.action !== 'practice-grade') return;
  const card = e.target.closest('.targeted-card');
  const answer = card.querySelector('[data-try-answer]').value.trim();
  const slot = card.querySelector('.try-result-slot');
  if (!answer) { slot.innerHTML = '<div class="try-result warn">請先輸入作答</div>'; return; }
  e.target.disabled = true;
  try {
    const res = await api('/api/practice/grade', { practiceId: card.dataset.pracId, answer });
    const g = res.grading;
    slot.innerHTML = `<div class="try-result ${g.needsReview ? 'warn' : ''}">
      <b>批改結果：${g.finalScore} / ${g.totalMarks} 分</b>　${g.needsReview ? '· 含需老師覆核項' : '· 兩層一致'}
      ${g.details.map(d => `<div class="evidence">${esc(d.criterion)} → ${STATUS_LABEL[d.status]}（${d.awarded}/${d.points}）</div>`).join('')}
    </div>`;
    state.teacher = res.teacher;
    renderTeacher(state); renderTagPicker();
  } catch (err) {
    slot.innerHTML = `<div class="try-result warn">批改失敗：${esc(err.message)}</div>`;
  } finally {
    e.target.disabled = false;
  }
});

function flash(el, text, ok = false) {
  el.textContent = text;
  el.classList.toggle('ok', ok);
}

(async () => {
  const cfg = await api('/api/config');
  $('#mode-badge').textContent = cfg.mode === 'hybrid-openrouter' ? 'OpenRouter 混合' : '規則引擎';
  const s = await api('/api/sample');
  $('#paper-input').value = s.paper;
  $('#answer-input').value = s.answer;
})();
