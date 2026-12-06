#!/usr/bin/env node
/**
 * 学情核对报告：节点完成率、单元时长、是否互不相同、成绩、排名
 *
 *   node scripts/report.js --course <id> --token-file .course-auto/token.txt
 *   node scripts/report.js --course <id> --token-file .course-auto/token.txt --md report.md
 */
const fs = require('fs');
const path = require('path');
const { Api } = require('../lib/api');

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const TOKEN_FILE = arg('token-file', process.env.COURSE_TOKEN_FILE || '');
const TOKEN = arg('token', process.env.COURSE_TOKEN || '') || (TOKEN_FILE ? fs.readFileSync(TOKEN_FILE, 'utf8').trim() : '');
const COURSE = arg('course', process.env.COURSE_ID || '');
const MD = arg('md', '');

if (!TOKEN || !COURSE) { console.error('需要 --token(--token-file) 和 --course'); process.exit(1); }
const api = new Api(TOKEN, { verbose: true });

(async () => {
  const me = await api.me();
  const tree = await api.tree(COURSE);
  const leaves = Api.flatten(tree);
  const done = leaves.filter((n) => n.progress === 100).length;
  const units = await api.units(COURSE);
  const ov = await api.overview(COURSE);

  const durations = units.map((u) => u.duration || 0);
  const total = durations.reduce((a, b) => a + b, 0);
  const sorted = [...durations].sort((a, b) => a - b);
  const distinct = new Set(durations).size === durations.length;
  const gaps = sorted.slice(1).map((v, i) => v - sorted[i]);

  const lines = [];
  lines.push(`# 学情核对 · 课程 ${COURSE}`);
  lines.push('');
  lines.push(`- 账号：${me.name || '?'} ${me.mobile || ''}`);
  lines.push(`- 节点完成：**${done}/${leaves.length}**（${((done / leaves.length) * 100).toFixed(1)}%）`);
  lines.push(`- 学习时长：**${total}s = ${(total / 3600).toFixed(2)} 小时**`);
  lines.push(`- 课程学习成绩：${ov.score ?? '?'}　学习时长得分排名：${ov.courseStudyUseTimeCourseRank ?? '?'}/${ov.courseNum ?? '?'}`);
  lines.push(`- 八个单元时长互不相同：${distinct ? '✅ 是' : '❌ 否（有重复值）'}`);
  lines.push('');
  lines.push('| # | 单元 | 时长(s) | 分钟 | 得分 | 进度 |');
  lines.push('|---|---|---|---|---|---|');
  units.forEach((u, i) => {
    lines.push(`| ${i + 1} | ${u.title} | ${u.duration} | ${(u.duration / 60).toFixed(1)} | ${u.score ?? '-'} | ${u.progress}% |`);
  });
  lines.push('');
  lines.push(`相邻差值（排序后）：${gaps.join(', ')}`);
  if (!distinct) lines.push('\n> 有重复时长，需要再用 time-plan.js 把其中一个往上顶一点。');

  const text = lines.join('\n');
  console.log(text);
  if (MD) {
    fs.mkdirSync(path.dirname(path.resolve(MD)), { recursive: true });
    fs.writeFileSync(MD, text + '\n', 'utf8');
    console.log(`\n已写入 ${path.resolve(MD)}`);
  }
})().catch((e) => { console.error('ERR ' + e.message); process.exit(1); });