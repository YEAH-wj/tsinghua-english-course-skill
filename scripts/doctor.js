#!/usr/bin/env node
/**
 * 体检：token 是否有效、能读到哪些课程、接口是否正常
 *
 *   node scripts/doctor.js --token-file .course-auto/token.txt
 *   node scripts/doctor.js --token <token>
 */
const fs = require('fs');
const { Api, TokenExpired } = require('../lib/api');
const { cfg } = require('../lib/config');

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const TOKEN_FILE = arg('token-file', cfg.tokenFile);
const TOKEN = arg('token', process.env.COURSE_TOKEN || '') || (TOKEN_FILE && fs.existsSync(TOKEN_FILE) ? fs.readFileSync(TOKEN_FILE, 'utf8').trim() : '');

if (!TOKEN) { console.error('缺少 token：--token / --token-file / COURSE_TOKEN'); process.exit(1); }
const api = new Api(TOKEN, { verbose: true, retries: 3 });

(async () => {
  console.log(`接口基址 ${api.base}（请求头 ${api.header}）`);
  console.log(`token 长度 ${TOKEN.length}，前 8 位 ${TOKEN.slice(0, 8)}…`);
  try {
    const me = await api.me();
    console.log(`✅ 登录态有效：${me.name || '?'} ${me.mobile || ''} (id ${me.id ?? '?'})`);
  } catch (e) {
    if (e instanceof TokenExpired) { console.error('❌ token 已过期，跑 scripts/login.js 重新取'); process.exit(2); }
    throw e;
  }

  const courses = await api.myCourses();
  console.log(`\n课程 ${courses.length} 门：`);
  for (const c of courses) {
    const units = await api.units(c.id);
    const leaves = Api.flatten(await api.tree(c.id));
    const done = leaves.filter((n) => n.progress === 100).length;
    const t = units.reduce((a, u) => a + (u.duration || 0), 0);
    console.log(`  ${c.id}  ${c.title}`);
    console.log(`      节点 ${done}/${leaves.length}　单元 ${units.length} 个　时长 ${t}s (${(t / 3600).toFixed(2)}h)`);
  }
  console.log('\n拿 courseId 就能跑：solver.js / complete.js / time-plan.js / report.js');
})().catch((e) => {
  if (e instanceof TokenExpired) { console.error('❌ token 已过期'); process.exit(2); }
  console.error('ERR ' + e.message); process.exit(1);
});