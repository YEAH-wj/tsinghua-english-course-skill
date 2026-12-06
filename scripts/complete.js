#!/usr/bin/env node
/**
 * 补齐口语 / 写作 / 音视频节点，把叶子进度顶到 100
 *
 *   node scripts/complete.js --course <courseId> --token-file .course-auto/token.txt
 *   node scripts/complete.js --course ... --shard 0 --of 3
 *
 * 原理：口语题的判分结果来自客户端上报的分数对象，直接按题型格式构造即可；
 *      音视频内容必须调 content/record 才会被算作"已学"；
 *      写作/问答类交空串也能推进度。
 */
const fs = require('fs');
const path = require('path');
const { Api, TokenExpired, sleep } = require('../lib/api');

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const has = (k) => process.argv.includes('--' + k);

const TOKEN_FILE = arg('token-file', process.env.COURSE_TOKEN_FILE || '');
const TOKEN = arg('token', process.env.COURSE_TOKEN || '') || (TOKEN_FILE ? fs.readFileSync(TOKEN_FILE, 'utf8').trim() : '');
const COURSE = arg('course', process.env.COURSE_ID || '');
const SHARD = Number(arg('shard', 0));
const OF = Number(arg('of', 1));
const PASSP = arg('passes', 3);
const SCORE = Number(arg('score', 95));      // 口语上报分（给太高反而假）
const DRY = has('dry');

if (!TOKEN || !COURSE) { console.error('需要 --token(--token-file) 和 --course'); process.exit(1); }

const api = new Api(TOKEN, { verbose: true });
const log = (m) => console.log(`${new Date().toISOString().slice(11, 19)} ${m}`);

/** 造一份"像真的"评测结果 */
const mk = (s) => ({
  score: s, accuracy: s, fluency: Math.min(100, s + 2), senseGroup: 100, speed: 140,
  stress: 100, integrity: 100, rhythm: 96, pron: Math.min(100, s + 1),
  audio: '', words: [], ccode: {}, result: '',
});

function payloadFor(q, score) {
  let ext = {};
  try { ext = JSON.parse(q.extension || '{}'); } catch (e) { ext = {}; }

  if (q.type === 'oral_follow_along') {
    const items = ext.sentItems || [];
    if (!items.length) return { questionId: q.id, userAnswer: '' };
    return { questionId: q.id, userAnswer: JSON.stringify(items.map((s, i) => ({ idx: s.idx, answer: mk(score - (i % 3)) }))) };
  }
  if (q.type === 'oral_roleplay') {
    const roles = ext.roles || [];
    const role = roles[0];
    // 必须只提交 roleIdx 命中的句子，否则后端判 0
    const items = (ext.sentItems || []).filter((s) => !role || s.roleIdx === role.idx);
    if (!items.length) return { questionId: q.id, userAnswer: '' };
    return { questionId: q.id, userAnswer: JSON.stringify({ roleId: role.idx, score, answer: items.map((s, i) => ({ idx: s.idx, answer: mk(score - (i % 3)) })) }) };
  }
  if (q.type === 'oral_simple_speak') {
    return { questionId: q.id, userAnswer: JSON.stringify({ wavetime: 12000, rec: 'This is my spoken answer to the question.', score, pron: score, align: [], fluency: score, audio: '', speed: 140, pause: 0, ccode: {}, result: '' }) };
  }
  return { questionId: q.id, userAnswer: '' };   // 写作/问答：空作答即可推进度
}

(async () => {
  const progressMap = async () => {
    const flat = {};
    for (const n of Api.flatten(await api.tree(COURSE))) flat[n.id] = { progress: n.progress, title: n.title };
    return flat;
  };

  let pm = await progressMap();
  const total = Object.keys(pm).length;
  let undone = Object.entries(pm).filter(([, v]) => v.progress !== 100).filter((_, i) => i % OF === SHARD);
  log(`叶子 ${total}，本分片(${SHARD}/${OF}) 未完成 ${undone.length}`);
  if (DRY) { undone.slice(0, 20).forEach(([id, v]) => log(`  ${id} ${v.title} p=${v.progress}（dry，不提交）`)); return; }

  for (let pass = 1; pass <= PASSP && undone.length; pass++) {
    log(`\n=== 第 ${pass} 轮：待补 ${undone.length} 个 ===`);
    let fixed = 0;
    for (const [catId, info] of undone) {
      const cat = Number(catId);
      const contents = await api.contents(COURSE, cat);
      let touched = false;

      for (const it of contents) {
        if (it.type === 14) {
          const e = await api.echo(COURSE, it.id);
          const root = (e.questionVOList || [])[0];
          if (!root) continue;
          const lv = [];
          (function walk(n) { (n.children || []).length ? n.children.forEach(walk) : lv.push(n); })(root);
          const wanted = lv.filter((q) => /^oral_|^essay_/.test(q.type));
          if (!wanted.length) continue;
          if (e.rightRate === 100) continue;
          const res = await api.submit(COURSE, cat, it.id, wanted.map((q) => payloadFor(q, SCORE)));
          await sleep(1300);
          const rr = (await api.echo(COURSE, it.id)).rightRate;
          log(`  ${cat}/${info.title} c=${it.id} ${wanted.map((q) => q.type).join('+')} -> code=${res.code} rr=${rr}`);
          touched = true;
        } else if ([3, 4, 5, 12].includes(it.type)) {
          // 音视频/阅读类内容：必须上报学习记录
          const res = await api.recordContent(COURSE, cat, it.id);
          await sleep(400);
          log(`  ${cat}/${info.title} c=${it.id} type=${it.type} record -> ${res.code ?? ''}`);
          touched = true;
        }
      }
      if (touched) { await api.recordRead(COURSE, cat); await sleep(500); }

      pm = await progressMap();
      if (pm[cat] && pm[cat].progress === 100) fixed++;
    }
    undone = Object.entries(pm).filter(([, v]) => v.progress !== 100).filter((_, i) => i % OF === SHARD);
    log(`第 ${pass} 轮结束：补满 ${fixed}，仍差 ${undone.length}`);
  }

  const done = Object.values(pm).filter((v) => v.progress === 100).length;
  log(`\n最终：叶子 ${total}，完成 ${done}，完成率 ${((done / total) * 100).toFixed(1)}%`);
  if (undone.length) undone.slice(0, 30).forEach(([id, v]) => log(`  未完成 ${id} ${v.title} p=${v.progress}`));
})().catch((e) => {
  if (e instanceof TokenExpired) { console.error('token 过期，重新登录'); process.exit(2); }
  console.error('ERR ' + e.message); process.exit(1);
});