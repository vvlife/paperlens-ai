'use strict';

const { uid, now, run, all } = require('../db');
const { callLLM } = require('../llm');

function deterministicPractice(question, rubric) {
  const tag = question.knowledgeTags[0] || '綜合';
  if (/咖啡店|客流的數據/.test(question.prompt)) {
    return [
      {
        tier: '基礎', knowledgeTag: '數據分析',
        prompt: '某咖啡店連續 5 日客流：100、140、160、140、500。求平均數與中位數，並寫出計算步驟。',
        hint: '先把 5 個數由小至大排列；平均數要除以 5。',
        referenceAnswer: '平均數 = (100+140+160+140+500) ÷ 5 = 208；排序後為 100,140,140,160,500，中位數 = 140。',
      },
      {
        tier: '進階', knowledgeTag: '極值與穩健性',
        prompt: '承上題，若店東只用「平均數 208」估算第 6 日人手，為什麼可能高估？應改用哪統計量？',
        hint: '觀察 500 與其餘四日的差距，比較兩個統計量受極值的影響。',
        referenceAnswer: '500 為離群值，把平均數由 140 拉高至 208；中位數 140 不受極值影響，較能代表典型每日客流。',
      },
      {
        tier: '拔尖', knowledgeTag: '抽樣與實驗設計',
        prompt: '設計一個為期兩週的客流收集方案，使第 6 日預測更可靠，並說明如何處理假期或惡劣天氣造成的異常日。',
        hint: '從樣本天數、分層（平日／週末）、異常值標註與驗證方式四方面入手。',
        referenceAnswer: '連續收集至少 14 日並標註平日／週末／假期，分層計算基準；對異常日另作標記而非直接刪除，並用最後 3 日留出作驗證，比較中位數與移動平均的預測誤差。',
      },
    ];
  }
  if (/training data|過往兩屆/.test(question.prompt)) {
    return [
      {
        tier: '基礎', knowledgeTag: '機器學習',
        prompt: '用一句話解釋「過擬合（overfitting）」，並舉一個與作業批改相關的例子。',
        hint: '對比「記住訓練題」與「學會規律」。',
        referenceAnswer: '過擬合是模型記住訓練樣本的表面特徵而非一般規律；例如只記住舊兩屆的固定答案字句，遇到新題目就無法正確批改。',
      },
      {
        tier: '進階', knowledgeTag: 'AI 素養',
        prompt: '若要驗證批改模型是否真的泛化，應如何切分舊兩屆與新題目？寫出切分原則與一個評估指標。',
        hint: '避免同一屆的題目同時出現在訓練與測試集。',
        referenceAnswer: '以「屆別」分層切分：第一届訓練、第二屆驗證、全新題目作測試，避免資料洩漏；可用逐評分點的 F1 或 Cohen\'s Kappa 衡量與人文的一致度。',
      },
      {
        tier: '拔尖', knowledgeTag: 'AI 素養',
        prompt: '提出一套「人機協同批改」流程，令模型只處理高信心評分點，其餘交還老師，並說明如何監控漂移。',
        hint: '考慮信心閾值、分歧標記與抽樣覆核。',
        referenceAnswer: '設定信心閾值（如 ≥0.9 且規則與語義一致）才自動給分，其餘標記「需老師覆核」；每周抽樣 10% 自動判分由老師覆核，記錄一致性與各知識點得分率，下跌時觸發重新標註或補充資料。',
      },
    ];
  }

  const focus = rubric.items[0]?.keywords?.slice(0, 3).join('、') || tag;
  return [
    {
      tier: '基礎', knowledgeTag: tag,
      prompt: `圍繞「${focus}」寫出本題涉及的核心概念，並列舉兩個關鍵詞。`,
      hint: '回到原題，找出被要求計算或解釋的對象。',
      referenceAnswer: `核心概念：${focus}；需準確使用對應定義並展示基本步驟。`,
    },
    {
      tier: '進階', knowledgeTag: tag,
      prompt: '承上題，為什麼其中一個常見答案是錯誤的？請指出漏掉的評分點並修正。',
      hint: '逐條對照 rubric_items，而不是只看最終答案。',
      referenceAnswer: '對照每條評分點檢查是否完整覆蓋，特別補足因果解釋與具體例證。',
    },
    {
      tier: '拔尖', knowledgeTag: tag,
      prompt: `把「${focus}」遷移到一個新的真實情境，設計可驗證的指標並提出改善方案。`,
      hint: '包含情境、可量測指標與預期效果。',
      referenceAnswer: '需同時具備：清晰情境定義、至少一項可量測指標、以及預期改善的具體說明。',
    },
  ];
}

async function generatePractice(question, rubric) {
  let items = deterministicPractice(question, rubric);
  let mode = 'rules-only';

  const llm = await callLLM({
    system: '你是香港中學 DSE / STREAM 命題專家。只輸出 JSON 陣列，不要任何額外文字。',
    user: `根據以下題目同評分表，出 3 題分層練習（基礎／進階／拔尖），每題格式 {"tier":"基礎|進階|拔尖","prompt":"題目","hint":"提示","referenceAnswer":"參考答案","knowledgeTag":"知識點"}，難度遞進、不要重複原題。\n\n題目：${question.prompt}\n\n評分表：${JSON.stringify(rubric.items.map(i => i.criterion))}`,
    maxTokens: 1400,
  });

  if (llm.ok && Array.isArray(llm.data) && llm.data.length >= 3) {
    const cleaned = llm.data.slice(0, 3).map((x, i) => ({
      tier: ['基礎', '進階', '拔尖'][i],
      prompt: String(x.prompt || ''),
      hint: String(x.hint || ''),
      referenceAnswer: String(x.referenceAnswer || ''),
      knowledgeTag: String(x.knowledgeTag || question.knowledgeTags[0] || '綜合'),
    })).filter(x => x.prompt);
    if (cleaned.length === 3) {
      items = cleaned;
      mode = 'hybrid-openrouter';
    }
  }

  const stored = items.map(item => {
    const id = uid('prac');
    run(
      `INSERT INTO practice_items
        (id, question_id, tier, prompt, hint, reference_answer, knowledge_tag, origin, rubric_focus, checklist_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'tiered', '[]', '[]', ?)`,
      [id, question.id, item.tier, item.prompt, item.hint, item.referenceAnswer, item.knowledgeTag, now()],
    );
    return { id, questionId: question.id, origin: 'tiered', ...item };
  });

  return { questionId: question.id, mode, items: stored };
}

function listPractice(questionId) {
  const rows = questionId
    ? all('SELECT * FROM practice_items WHERE question_id = ? ORDER BY created_at, id', [questionId])
    : all('SELECT * FROM practice_items ORDER BY created_at, id');
  return rows.map(r => ({
    id: r.id, questionId: r.question_id, tier: r.tier, prompt: r.prompt,
    hint: r.hint, referenceAnswer: r.reference_answer, knowledgeTag: r.knowledge_tag,
    origin: r.origin, rubricFocus: JSON.parse(r.rubric_focus || '[]'),
    checklist: JSON.parse(r.checklist_json || '[]'), createdAt: r.created_at,
  }));
}

module.exports = { generatePractice, deterministicPractice, listPractice };
