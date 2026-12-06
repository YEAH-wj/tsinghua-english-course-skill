#!/usr/bin/env node
/**
 * 批量刷客观题（错交 N 次逼出标准答案 → 按题型格式回交 → 回读 rightRate 验证）
 *
 *   node scripts/solver.js --course <courseId> --token-file .course-auto/token.txt
 *   node scripts/solver.js --from-browser --course <id> --shard 0 --of 4
 *
 * 并发建议：一台机器开 2~4 个分片（--shard/--of），别更多 —— 网关会开始返 HTML 错误页。
 */
const fs = require('fs');
const path = require('path');
const { Api, TokenExpired, sleep } = require('../lib/api');
const { cfg } = require('../lib/config');
const { openPage, ev, tokenExpr } = require('../lib/cdp');
const Q = require('../lib/quiz');

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const has = (k) => process.argv.includes('--' + k);

const TOKEN_FILE = arg('token-file', cfg.tokenFile);
const COURSE = arg('course', process.env.COURSE_ID || '');
const WORK = arg('work', path.join(process.cwd(), '.course-auto', 'work'));
const DRY = has('dry');
const SHARD = Number(arg('shard', 0));
const OF = Number(arg('of', 1));
const WRONG_ROUNDS = Number(arg('wrong-rounds', 4));   // 平台规则是 3 次后给答案，4 轮留余量
const QUIZ_TYPE = 14;                                  // 内容类型：14 = 练习题

/** 从已登录的浏览器标签里取登录态 */
async function tokenFromBrowser() {
  const c = await openPage(Number(arg('port', cfg.debugPort)));
  try {
    const tok = await ev(c, tokenExpr());
    if (!tok || tok.length < 20) throw new Error('浏览器里没有登录态，先跑 login.js');
    return tok;
  } finally { c.close(); }
}

function makeSolver(api, log) {
  return async function solveOne(item) {
    const data = await api.echo(COURSE, item.contentId);
    const root = (data.questionVOList || [])[0];
    if (!root) return { ...item, r: 'no-question' };

    const lv = Q.leaves(root).filter((q) => !Q.SKIP_TYPES.test(q.type || ''));
    if (!lv.length) return { ...item, r: 'skip' };          // 纯口语/写作，交给 complete.js
    if (data.rightRate === 100) return { ...item, r: 'ok', rr: 100, cached: true };

    const answers = Q.collectAnswers(data);
    for (let round = 0; round < WRONG_ROUNDS && Object.keys(answers).length < lv.length; round++) {
      if (DRY) break;
      await api.submit(COURSE, item.catalogId, item.contentId,
        lv.map((q) => ({ questionId: q.id, userAnswer: Q.wrongUA(q, round) })));
      await sleep(2200 + round * 1200);
      Q.collectAnswers(await api.echo(COURSE, item.contentId), answers);
    }
    if (!Object.keys(answers).length) return { ...item, r: 'no-standard', answerCount: data.answerCount };
    if (DRY) return { ...item, r: 'dry', first: Q.toUA(answers[lv[0].id]) };

    await api.submit(COURSE, item.catalogId, item.contentId,
      lv.map((q) => ({ questionId: q.id, userAnswer: Q.toUA(answers[q.id]) || Q.wrongUA(q, 9) })));
    await sleep(1800);
    const rr = (await api.echo(COURSE, item.contentId)).rightRate;
    return { ...item, r: rr === 100 ? 'ok' : rr === -1 ? 'subjective' : 'partial', rr };
  };
}

async function main() {
  if (!COURSE) { console.error('缺少 --course <courseId>'); process.exit(1); }

  let token = arg('token', process.env.COURSE_TOKEN || '');
  if (!token && TOKEN_FILE && fs.existsSync(TOKEN_FILE)) token = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  if (!token && has('from-browser')) token = await tokenFromBrowser();
  if (!token) { console.error('缺少登录态：--token / --token-file / --from-browser / COURSE_TOKEN'); process.exit(1); }

  const api = new Api(token, { verbose: true });
  const log = (m) => console.log(m);
  const solveOne = makeSolver(api, log);

  fs.mkdirSync(WORK, { recursive: true });
  const me = await api.me();
  log(`账号 ${me.name || '?'} ${me.mobile || ''} | 课程 ${COURSE}`);

  const leavesAll = Api.flatten(await api.tree(COURSE));
  const pending = leavesAll.filter((n) => n.progress !== 100);
  const todo = pending.filter((_, i) => i % OF === SHARD);
  log(`叶子 ${leavesAll.length} 个，未完成 ${pending.length} 个；本分片 ${SHARD}/${OF} 负责 ${todo.length} 个`);

  const rows = [];
  for (const node of todo) {
    const contents = (await api.contents(COURSE, node.id)).filter((i) => i.type === QUIZ_TYPE);
    for (const c of contents) {
      let r;
      try {
        r = await solveOne({ catalogId: node.id, title: node.title, contentId: c.id });
      } catch (e) {
        if (e instanceof TokenExpired) { log('！！ 登录态过期，重新登录后重跑'); process.exit(2); }
        r = { catalogId: node.id, title: node.title, contentId: c.id, r: 'err:' + e.message };
      }
      rows.push(r);
      log(`${node.id}/${node.title} c=${c.id} -> ${r.r}${r.rr !== undefined ? ' rr=' + r.rr : ''}`);
      fs.writeFileSync(path.join(WORK, `progress-${SHARD}.json`), JSON.stringify(rows, null, 0), 'utf8');
      await sleep(500);
    }
  }

  const count = (k) => rows.filter((x) => x.r === k).length;
  log(`\n== 本片：满分 ${count('ok')} / 主观 ${count('subjective')} / 部分 ${count('partial')} / 需真人 ${count('skip')} / 其他 ${rows.length - count('ok') - count('subjective') - count('partial') - count('skip')} ==`);
  if (count('skip')) log('提示：口语/写作节点用 complete.js 补齐');
}

main().catch((e) => {
  if (e instanceof TokenExpired || String(e.message).includes('TOKEN_EXPIRED')) {
    console.error('登录态过期，重新登录后重跑'); process.exit(2);
  }
  console.error('FATAL ' + e.message); process.exit(1);
});