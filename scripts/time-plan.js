#!/usr/bin/env node
/**
 * 按单元补学习时长（差异化目标，避免八个 unit 整整齐齐一样长）
 *
 *   # 显式计划：索引:目标秒数
 *   node scripts/time-plan.js --course <id> --token-file .course-auto/token.txt --plan "0:6100,1:8340,2:5120,3:4560,4:6950,5:3890,6:5730,7:4870"
 *
 *   # 只给总量，让脚本自己排一套互不相同的目标
 *   node scripts/time-plan.js --course <id> --token-file .course-auto/token.txt --total 46400
 *
 *   # 只看不改
 *   node scripts/time-plan.js --course <id> --token-file .course-auto/token.txt --total 46400 --dry
 *
 * 硬事实：POST /user/study/time/record 每次固定 +10 秒，**没有任何办法减少**
 * （duration 字段被忽略、负值无效、没有 reset 接口、内容级时长改不动 —— 都验证过）。
 * 所以脚本做了两件事保命：小批量投递 + 每批回读核对 + --max-total 硬天花板。
 */
const fs = require('fs');
const { Api, sleep } = require('../lib/api');

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const has = (k) => process.argv.includes('--' + k);

const TOKEN_FILE = arg('token-file', process.env.COURSE_TOKEN_FILE || '');
const TOKEN = arg('token', process.env.COURSE_TOKEN || '') || (TOKEN_FILE ? fs.readFileSync(TOKEN_FILE, 'utf8').trim() : '');
const COURSE = arg('course', process.env.COURSE_ID || '');
const PLAN = arg('plan', '');
const TOTAL = Number(arg('total', 0));
const BATCH = Math.max(1, Number(arg('batch', 8)));        // 每轮投递次数，8 → 粒度 80 秒
const MAX_TOTAL = Number(arg('max-total', 0));             // 0 = 目标总量 ×1.02
const DRY = has('dry');
const r10 = (v) => Math.round(v / 10) * 10;

if (!TOKEN || !COURSE) { console.error('需要 --token(--token-file) 和 --course'); process.exit(1); }
if (!PLAN && !TOTAL) { console.error('需要 --plan "0:秒,1:秒..." 或 --total 目标总秒数'); process.exit(1); }

const api = new Api(TOKEN, { verbose: true });

/** 只给总量时，按一组"不规则权重"摊开，再消重 */
function autoPlan(units, total) {
  const w = [0.16, 0.28, 0.13, 0.11, 0.11, 0.07, 0.08, 0.06];
  const cur = units.map((u) => u.duration || 0);
  const need = total - cur.reduce((a, b) => a + b, 0);
  if (need <= 0) return cur.slice();
  const wsum = w.slice(0, units.length).reduce((a, b) => a + b, 0);
  const out = cur.map((d, i) => r10(d + (need * w[i]) / wsum));
  // 消重：撞了就往上加 20/40/60…（只能加，不能减）
  const seen = new Set();
  out.forEach((v, i) => {
    let x = v;
    while (seen.has(x)) x += 20;
    seen.add(x);
    out[i] = x;
  });
  return out;
}

(async () => {
  let units = await api.units(COURSE);
  if (!units.length) { console.error('读不到单元列表（token 过期？）'); process.exit(2); }

  const cur = units.map((u) => u.duration || 0);
  const curTotal = cur.reduce((a, b) => a + b, 0);

  let targets;
  if (PLAN) {
    targets = cur.slice();
    PLAN.split(',').forEach((p) => {
      const [i, v] = p.split(':');
      if (i !== undefined && v) targets[Number(i)] = Number(v);
    });
    const bad = targets.map((t, i) => (t < cur[i] ? i : -1)).filter((i) => i >= 0);
    if (bad.length) {
      console.error(`这些单元目标低于现值（时长只能加不能减）：${bad.map((i) => `[${i}] 现 ${cur[i]}s 目标 ${targets[i]}s`).join('，')}`);
      process.exit(3);
    }
  } else {
    targets = autoPlan(units, TOTAL);
  }

  const tgtTotal = targets.reduce((a, b) => a + b, 0);
  const ceil = MAX_TOTAL > 0 ? MAX_TOTAL : Math.round(tgtTotal * 1.02);
  console.log('单元现状 → 目标：');
  units.forEach((u, i) => {
    const delta = targets[i] - cur[i];
    console.log(`  [${i}] ${String(u.title).padEnd(28)} ${String(cur[i]).padStart(6)}s → ${String(targets[i]).padStart(6)}s  (+${delta}s ≈ ${(targets[i] / 60).toFixed(1)} 分)`);
  });
  console.log(`总量 ${curTotal}s (${(curTotal / 3600).toFixed(2)}h) → ${tgtTotal}s (${(tgtTotal / 3600).toFixed(2)}h)，天花板 ${ceil}s`);
  const distinct = new Set(targets).size === targets.length;
  console.log(`八个目标是否互不相同：${distinct ? '是' : '否（会被平台看出是机器排的，换一套）'}`);
  if (DRY) { console.log('dry 模式，未投递任何心跳'); return; }
  if (!distinct) { console.error('拒绝执行：目标里有重复值'); process.exit(4); }

  const totalNow = async () => (await api.units(COURSE)).reduce((a, x) => a + (x.duration || 0), 0);
  const filled = [];
  for (let i = 0; i < units.length; i++) {
    const target = targets[i];
    let d = cur[i];
    let sent = 0;
    while (d < target) {
      const need = target - d;
      const n = Math.min(BATCH, Math.max(1, Math.ceil(need / 10)));
      for (let k = 0; k < n; k++) { await api.beatTime(COURSE, units[i].id); sent++; }
      const now = (await api.units(COURSE)).find((x) => String(x.id) === String(units[i].id));
      if (!now) break;
      if (now.duration === d && sent > 200) { console.log(`  ! ${units[i].title} 时长没涨，可能被限流，跳过`); break; }
      d = now.duration;
      if ((await totalNow()) > ceil) { console.log(`  ! 总量已到天花板 ${ceil}s，停止`); break; }
      if (sent > 40000) break;
    }
    filled.push(d);
    console.log(`  ✔ ${units[i].title}: ${d}s（目标 ${target}s，心跳 ${sent}）`);
  }

  units = await api.units(COURSE);
  const fin = units.map((u) => u.duration || 0);
  const t = fin.reduce((a, b) => a + b, 0);
  console.log('\n最终：');
  units.forEach((u, i) => console.log(`  [${i}] ${String(u.title).padEnd(28)} ${String(fin[i]).padStart(6)}s  ${(fin[i] / 60).toFixed(1)} 分`));
  console.log(`总时长 ${t}s = ${(t / 3600).toFixed(2)} 小时`);
  console.log(`互不相同：${new Set(fin).size === fin.length ? '是' : '否'}`);
  const sorted = [...fin].sort((a, b) => a - b);
  console.log(`相邻差值：${sorted.slice(1).map((v, i) => v - sorted[i]).join(', ')}（全是 10 的倍数很正常，平台本身就按 10 秒记）`);
  if (t > ceil) console.log(`⚠ 总时长超出天花板 ${ceil}s —— 说明平台读数滞后，下次把 --batch 调小到 3~5`);
})().catch((e) => { console.error('ERR ' + e.message); process.exit(1); });