// Chrome DevTools Protocol 小工具：连浏览器、取页面、执行 JS、修正 DPR
// 不写死任何域名：页面选择交给调用方（默认取第一个 page 目标）。
const http = require('http');
const { cfg } = require('./config');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getJSON(port, path) {
  return new Promise((res, rej) => {
    const req = http.get({ host: '127.0.0.1', port, path }, (r) => {
      let d = '';
      r.on('data', (c) => (d += c));
      r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { rej(new Error('调试端口返回非 JSON，确认端口是否正确')); } });
    });
    req.on('error', rej);
    req.setTimeout(8000, () => req.destroy(new Error('调试端口超时')));
  });
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.id && pending.has(m.id)) {
        const { res, rej } = pending.get(m.id);
        pending.delete(m.id);
        m.error ? rej(new Error(JSON.stringify(m.error).slice(0, 200))) : res(m.result);
      }
    };
    ws.onopen = () => resolve({
      send(method, params = {}) {
        return new Promise((r, rj) => {
          const mid = ++id;
          pending.set(mid, { res: r, rej: rj });
          ws.send(JSON.stringify({ id: mid, method, params }));
        });
      },
      close() { try { ws.close(); } catch (e) { /* ignore */ } },
    });
    ws.onerror = () => reject(new Error('WebSocket 连接失败（浏览器没带 --remote-debugging-port 启动？）'));
  });
}

/** 找页面：优先 url 命中 pattern（正则或字符串），否则取第一个 page 目标 */
async function findPage(port, pattern) {
  const list = await getJSON(port, '/json');
  const pages = list.filter((x) => x.type === 'page');
  if (!pages.length) return null;
  if (pattern) {
    const re = pattern instanceof RegExp ? pattern : new RegExp(pattern);
    const hit = pages.find((x) => re.test(x.url || ''));
    if (hit) return hit;
  }
  return pages.find((x) => (x.url || '').startsWith('http')) || pages[0];
}

async function openPage(port = cfg.debugPort, pattern) {
  const p = await findPage(port, pattern);
  if (!p) throw new Error('浏览器里没有可用标签页');
  return connect(p.webSocketDebuggerUrl);
}

/** 在页面里求值并取回值 */
async function ev(c, expression) {
  const r = await c.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error('页面执行异常: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails).slice(0, 300));
  return r.result.value;
}

/**
 * 把页面强制成 1 倍缩放。
 * 关键坑：CDP 的 Input.dispatchMouseEvent 坐标单位跟随 devicePixelRatio，
 * 浏览器若在 1.5 倍缩放下，按 CSS 坐标派发的事件会落空（滑块纹丝不动）。
 */
async function forceDpr1(c) {
  const vp = JSON.parse(await ev(c, 'JSON.stringify({w:innerWidth,h:innerHeight,dpr:devicePixelRatio})'));
  if (Math.abs(vp.dpr - 1) > 0.01) {
    await c.send('Emulation.setDeviceMetricsOverride', { width: vp.w, height: vp.h, deviceScaleFactor: 1, mobile: false });
  }
  return vp;
}

async function goto(c, url, waitMs = 6000) {
  await c.send('Page.enable');
  await c.send('Page.navigate', { url });
  await sleep(waitMs);
}

/** 读浏览器里存的登录态（键名来自配置 tokenKey） */
function tokenExpr() {
  const key = cfg.tokenKey || '';
  return `localStorage.getItem(${JSON.stringify(key)})||''`;
}

/** 轮询等待 token 出现 */
async function waitToken(c, cb, tries = 60, gapMs = 3000) {
  for (let i = 0; i < tries; i++) {
    const tok = await ev(c, tokenExpr()).catch(() => '');
    if (tok && tok.length > 20) { if (cb) cb(tok); return tok; }
    await sleep(gapMs);
  }
  return '';
}

module.exports = { getJSON, connect, findPage, openPage, ev, forceDpr1, goto, waitToken, tokenExpr, sleep };