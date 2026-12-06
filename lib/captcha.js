// 阿里云滑块拼图（FeiLin）求解与拟人拖动
//
// 两个求解器，答案坐标系不同，passCaptcha 会交替使用：
//   solveNcc   —— 拼图块亮度与背景亮度做 NCC（相关系数），再叠轮廓梯度    → 更靠"色块吻合"
//   solveShape —— 背景缺口比周围更暗 + 拼图轮廓落在强梯度上                → 更靠"缺口明暗"
// 两者都不是 100% 准，所以策略是「失败刷新重来，多试几次并交替策略」。
const { decode } = require('./png');
const { cfg } = require('./config');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.random() * (b - a);
const D = (v) => Math.round(v * 100) / 100 + 0.003; // CDP 的 double 参数必须写成小数形式

// ---------------- 取图 ----------------
/** 验证码图片是 http URL（不是 data URI），必须真的下载 */
async function bytesOf(src) {
  if (!src) throw new Error('图片地址为空');
  if (String(src).startsWith('data:')) return Buffer.from(String(src).split(',')[1] || '', 'base64');
  const res = await fetch(src, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error('取验证码图失败 HTTP ' + res.status);
  return Buffer.from(await res.arrayBuffer());
}

// ---------------- 求解器 1：NCC ----------------
function solveNcc(bgBuf, slBuf) {
  const bg = decode(bgBuf), sl = decode(slBuf);
  const W = bg.w, H = bg.h;
  const lum = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const p = i * 4;
    lum[i] = 0.299 * bg.data[p] + 0.587 * bg.data[p + 1] + 0.114 * bg.data[p + 2];
  }
  const Lb = (x, y) => lum[y * W + x];
  const grad = new Float32Array(W * H);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    grad[y * W + x] = Math.hypot(lum[y * W + x + 1] - lum[y * W + x - 1], lum[(y + 1) * W + x] - lum[(y - 1) * W + x]);
  }
  const A = (x, y) => (x < 0 || y < 0 || x >= sl.w || y >= sl.h) ? 0 : sl.data[(y * sl.w + x) * 4 + 3];
  const mask = [], contour = [];
  for (let y = 0; y < sl.h; y++) for (let x = 0; x < sl.w; x++) {
    if (A(x, y) <= 128) continue;
    const i = (y * sl.w + x) * 4;
    mask.push([x, y, 0.299 * sl.data[i] + 0.587 * sl.data[i + 1] + 0.114 * sl.data[i + 2]]);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (A(x + dx, y + dy) <= 128) { contour.push([x, y]); break; }
  }
  if (!mask.length) throw new Error('拼图块为空（alpha 全透明）');
  const pieceX0 = Math.min(...mask.map((m) => m[0]));
  const n = mask.length;
  const pm = mask.reduce((a, m) => a + m[2], 0) / n;
  const pstd = Math.sqrt(mask.reduce((a, m) => a + (m[2] - pm) ** 2, 0));
  const cands = [];
  for (let d = 0; d <= W - sl.w; d++) {
    let sb = 0;
    for (const m of mask) sb += Lb(d + m[0], m[1]);
    const bm = sb / n;
    let cov = 0, bv = 0;
    for (const m of mask) { const b = Lb(d + m[0], m[1]); cov += (m[2] - pm) * (b - bm); bv += (b - bm) ** 2; }
    const ncc = cov / (pstd * Math.sqrt(bv) || 1e-6);
    let e = 0;
    for (const [px, py] of contour) { const bx = d + px; if (bx < 1 || bx >= W - 1) continue; e += grad[py * W + bx]; }
    e /= Math.max(contour.length, 1);
    cands.push({ d, ncc, edge: e });
  }
  const maxN = Math.max(...cands.map((c) => c.ncc)) || 1;
  const maxE = Math.max(...cands.map((c) => c.edge)) || 1;
  cands.forEach((c) => { c.score = (c.ncc / maxN) * 0.6 + (c.edge / maxE) * 0.4; });
  cands.sort((a, b) => b.score - a.score);
  return { mode: 'ncc', d: cands[0].d, pieceX0, top: cands.slice(0, 5).map((c) => ({ d: c.d, s: +c.score.toFixed(2) })), sizes: { bg: [bg.w, bg.h], sl: [sl.w, sl.h] } };
}

// ---------------- 求解器 2：缺口明暗 + 轮廓梯度 ----------------
function boxBlur(L, w, h, r) {
  const t = new Float32Array(w * h), o = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let a = 0, c = 0;
    for (let x = -r; x < w + r; x++) {
      if (x - r - 1 >= 0) { a -= L[y * w + x - r - 1]; c--; }
      if (x + r < w) { a += L[y * w + x + r]; c++; }
      if (x >= 0 && x < w) t[y * w + x] = a / Math.max(c, 1);
    }
  }
  for (let x = 0; x < w; x++) {
    let a = 0, c = 0;
    for (let y = -r; y < h + r; y++) {
      if (y - r - 1 >= 0) { a -= t[(y - r - 1) * w + x]; c--; }
      if (y + r < h) { a += t[(y + r) * w + x]; c++; }
      if (y >= 0 && y < h) o[y * w + x] = a / Math.max(c, 1);
    }
  }
  return o;
}

function solveShape(bgBuf, slBuf, metric = 'mix') {
  const bg = decode(bgBuf), sl = decode(slBuf);
  const W = bg.w, H = bg.h, SW = sl.w, SH = sl.h;
  const L = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) { const p = i * 4; L[i] = 0.299 * bg.data[p] + 0.587 * bg.data[p + 1] + 0.114 * bg.data[p + 2]; }
  const B = boxBlur(L, W, H, 9);
  const Dk = new Float32Array(W * H), grad = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) Dk[i] = B[i] - L[i];
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) grad[y * W + x] = Math.hypot(L[y * W + x + 1] - L[y * W + x - 1], L[(y + 1) * W + x] - L[(y - 1) * W + x]);

  const al = (x, y) => (x < 0 || y < 0 || x >= SW || y >= SH) ? 0 : sl.data[(y * SW + x) * 4 + 3];
  const contour = [], ring = [], inside = [];
  for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) {
    if (al(x, y) > 140) {
      inside.push([x, y]);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (al(x + dx, y + dy) <= 140) { contour.push([x, y]); break; }
    }
  }
  for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) {
    if (al(x, y) > 140) continue;
    let near = false;
    for (let dy = -5; dy <= 5 && !near; dy++) for (let dx = -5; dx <= 5; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= SW || ny >= SH) continue;
      if (al(nx, ny) > 140) { near = true; break; }
    }
    if (near) ring.push([x, y]);
  }
  if (!inside.length) throw new Error('拼图块为空');
  const px0 = Math.min(...inside.map((p) => p[0]));
  const cands = [];
  for (let d = 0; d <= W - SW; d++) {
    let eg = 0, ng = 0;
    for (const [x, y] of contour) { const bx = d + x; if (bx < 1 || bx >= W - 1) continue; eg += grad[y * W + bx]; ng++; }
    const edge = ng ? eg / ng : 0;
    let si = 0, ni = 0, sr = 0, nr = 0;
    for (const [x, y] of ring) { const bx = d + x; if (bx < 0 || bx >= W) continue; sr += Dk[y * W + bx]; nr++; }
    for (const [x, y] of inside) { const bx = d + x; if (bx >= 0 && bx < W) { si += Dk[y * W + bx]; ni++; } }
    const contrast = (ni && nr) ? si / ni - sr / nr : 0;
    const s = metric === 'edge' ? edge : metric === 'contrast' ? contrast : edge / 40 + contrast;
    cands.push({ d, s });
  }
  cands.sort((a, b) => b.s - a.s);
  return { mode: 'shape', metric, d: cands[0].d, pieceX0: px0, top: cands.slice(0, 5).map((c) => ({ d: c.d, s: +c.s.toFixed(2) })), sizes: { bg: [W, H], sl: [SW, SH] } };
}

// ---------------- 拖动 ----------------
async function drag(c, from, toX, dur) {
  const [x0, y0] = from;
  const send = (p) => c.send('Input.dispatchMouseEvent', p);
  await send({ type: 'mouseMoved', x: D(x0), y: D(y0), buttons: 0 });
  await sleep(rnd(40, 110));
  await send({ type: 'mousePressed', x: D(x0), y: D(y0), button: 'left', buttons: 1, clickCount: 1 });
  await sleep(rnd(60, 130));
  const steps = Math.max(28, Math.min(70, Math.round(dur / 14)));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const ease = t < 0.15 ? (t / 0.15) * 0.12 : 0.12 + 0.88 * (1 - Math.pow(Math.max(0, 1 - (t - 0.15) / 0.85), 2.2));
    let x = x0 + (toX - x0) * ease;
    const y = y0 + Math.sin(t * Math.PI) * rnd(-1.2, 1.2) + rnd(-0.4, 0.4);
    if (i === steps) x = toX;
    await send({ type: 'mouseMoved', x: D(x), y: D(y), button: 'left', buttons: 1 });
    await sleep((dur / steps) * rnd(0.75, 1.35));
  }
  await sleep(rnd(90, 220));
  await send({ type: 'mouseMoved', x: D(toX - rnd(0.5, 1.5)), y: D(y0 + rnd(-0.5, 0.5)), button: 'left', buttons: 1 });
  await sleep(rnd(60, 140));
  await send({ type: 'mouseReleased', x: D(toX), y: D(y0), button: 'left', buttons: 0, clickCount: 1 });
}

// ---------------- 页面状态 ----------------
const READ_STATE = (tokenKeyJson) => `(()=>{
  const dlg=document.querySelector('#aliyunCaptcha-window-popup');
  const bg=document.querySelector('#aliyunCaptcha-img');
  const sl=document.querySelector('#aliyunCaptcha-puzzle');
  const box=document.querySelector('#aliyunCaptcha-img-box');
  const sd=document.querySelector('#aliyunCaptcha-sliding-slider');
  const tok=localStorage.getItem(${tokenKeyJson})||'';
  const vis=dlg?dlg.getBoundingClientRect().width>10:false;
  return JSON.stringify({
    token: tok && tok.length>20 ? tok : '',
    visible: vis,
    bg: bg?bg.src:null, slice: sl?sl.src:null,
    box: box?(()=>{const r=box.getBoundingClientRect();return [r.x,r.y,r.width,r.height];})():null,
    slider: sd?(()=>{const r=sd.getBoundingClientRect();return [r.x,r.y,r.width,r.height];})():null,
  });
})()`;

async function pageState(c, ev) {
  return JSON.parse(await ev(c, READ_STATE(JSON.stringify(cfg.tokenKey || ''))));
}

/**
 * 过验证码。
 * @param {object} c CDP 连接
 * @param {function} ev 求值函数
 * @param {{tries?:number, log?:function}} [opt]
 * @returns {Promise<{ok:boolean, token?:string, note:string, tried:number}>}
 */
async function passCaptcha(c, ev, opt = {}) {
  const tries = opt.tries ?? 10;
  const log = opt.log || (() => {});
  const plan = ['ncc', 'shape', 'ncc', 'shape-edge', 'ncc', 'shape', 'ncc', 'shape-edge', 'ncc', 'shape'];
  for (let k = 1; k <= tries; k++) {
    const st = await pageState(c, ev);
    if (st.token) return { ok: true, token: st.token, note: 'token-ready', tried: k - 1 };
    if (!st.visible || !st.bg) return { ok: false, note: 'captcha-closed-unexpectedly', tried: k - 1 };

    const mode = plan[(k - 1) % plan.length];
    let r;
    const bgBuf = await bytesOf(st.bg);
    const slBuf = await bytesOf(st.slice);
    try {
      if (mode === 'ncc') r = solveNcc(bgBuf, slBuf);
      else if (mode === 'shape-edge') r = solveShape(bgBuf, slBuf, 'edge');
      else r = solveShape(bgBuf, slBuf, 'mix');
    } catch (e) {
      log(`第${k}次 求解失败：${e.message}，刷新重来`);
      await ev(c, `(()=>{const b=document.querySelector('#aliyunCaptcha-btn-refresh');if(b)b.click();})()`);
      await sleep(rnd(1500, 2400));
      continue;
    }

    const scale = st.box ? st.box[2] / r.sizes.bg[0] : 1;
    const delta = mode === 'ncc'
      ? (r.d + r.pieceX0) * scale - r.pieceX0
      : (r.d - r.pieceX0) * scale;
    const sx = st.slider[0] + st.slider[2] / 2;
    const sy = st.slider[1] + st.slider[3] / 2;
    log(`第${k}次 [${mode}] d=${r.d} 拖动=${delta.toFixed(1)}px 候选=${r.top.slice(0, 3).map((x) => x.d).join('/')}`);
    await drag(c, [sx, sy], sx + delta, rnd(900, 1500));
    await sleep(2400);

    const after = await pageState(c, ev);
    if (after.token) return { ok: true, token: after.token, note: 'passed', tried: k };
    if (!after.visible) {
      const tok = await ev(c, tokenExpr());
      if (tok && tok.length > 20) return { ok: true, token: tok, note: 'passed-late', tried: k };
    }
    await ev(c, `(()=>{const b=document.querySelector('#aliyunCaptcha-btn-refresh');if(b)b.click();return 1;})()`);
    await sleep(rnd(1500, 2400));
  }
  return { ok: false, note: 'retries-exhausted', tried: tries };
}

module.exports = { bytesOf, solveNcc, solveShape, drag, passCaptcha, pageState, D };