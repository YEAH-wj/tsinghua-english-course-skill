// 题库层：题型解析、错答构造、标准答案 → 提交格式转换
// 这里每一个函数都是踩坑换来的，改之前先看 docs/api.md 的「userAnswer 格式」表。

/** 选项列表（单选题 extension 里带 idx） */
function opts(q) {
  try {
    const e = JSON.parse(q.extension || '[]');
    return Array.isArray(e) ? e : [];
  } catch (e) { return []; }
}

/** 填空题的空位 id（从 stem / material / extension / attachment 里挖 id="xxx"） */
function spanIds(q) {
  const out = new Set();
  const push = (t) => {
    const re = /id="([^"]+)"[^>]*class="zty-exercise-item-fill-blank/g;
    let m;
    while ((m = re.exec(String(t || '')))) out.add(m[1]);
  };
  push(q.stem);
  push(q.material);
  const walk = (v) => {
    if (v && typeof v === 'object') {
      if (Array.isArray(v)) v.forEach(walk);
      else for (const [k, val] of Object.entries(v)) { if (k === 'idx' && typeof val === 'string') out.add(val); else walk(val); }
    } else if (typeof v === 'string') push(v);
  };
  try { walk(JSON.parse(q.extension || '{}')); } catch (e) { /* ignore */ }
  (q.attachmentList || []).forEach((a) => walk(a.script || ''));
  return [...out];
}

/** 把组合题拆成叶子题（必须用叶子题 id 提交，用父题 id 会 601） */
function leaves(q, out = []) {
  const kids = q.children || [];
  if (kids.length) kids.forEach((x) => leaves(x, out));
  else out.push(q);
  return out;
}

/** 口语 / 写作类：没有可判分的文本答案，交给 complete.js */
const SKIP_TYPES = /^oral_|^essay_/;

/** 构造一个"合法但错"的作答，用于把 answerCount 顶到 3 逼出标准答案 */
function wrongUA(q, round = 0) {
  const o = opts(q), s = spanIds(q);
  if (o.length && o[0] && o[0].idx) return JSON.stringify([o[(round + 1) % o.length].idx]);
  if (s.length) return JSON.stringify(s.map((i) => ({ idx: i, answer: 'zz' + round })));
  return JSON.stringify(['zz']);
}

/** 多值填空取第一个可接受值；整串交会判部分正确 */
function pickVal(a) {
  const v = String(a.val || '').split(';').map((s) => s.trim()).filter(Boolean);
  if (v.length) return v[0];
  return String(a.standardAnswer || '').split('/')[0].trim();
}

/**
 * 标准答案 → userAnswer
 * 注意 choice_single 子题的 answer 是**裸字符串**，不能包数组（否则永远 66 分）
 */
function toUA(std) {
  if (std === undefined || std === null) return null;
  if (typeof std === 'string') return std;
  if (!Array.isArray(std) || !std.length) return null;
  if (typeof std[0] === 'string') return JSON.stringify(std);
  if (std[0].standardAnswer !== undefined) return JSON.stringify(std.map((a) => ({ idx: a.idx, answer: pickVal(a) })));
  return JSON.stringify(std.map((a) => ({ idx: a.idx, answer: a.answer })));
}

/** 从 echo 返回里收集 questionId → 标准答案 */
function collectAnswers(echoData, into = {}) {
  (echoData.questionAnswerItemVOList || []).forEach((a) => {
    if (a.answer === undefined || a.answer === null || a.answer === '') return;
    try { into[a.questionId] = JSON.parse(a.answer); } catch (e) { into[a.questionId] = a.answer; }
  });
  return into;
}

module.exports = { opts, spanIds, leaves, SKIP_TYPES, wrongUA, pickVal, toUA, collectAnswers };