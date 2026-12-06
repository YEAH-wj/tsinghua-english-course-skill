#!/usr/bin/env node
/**
 * 登录并落盘 token（滑块自动过；过不了可加 --manual 人工拖一次）
 *
 *   node scripts/login.js --phone 13800000000 --password 'xxx'
 *   node scripts/login.js --phone ... --password ... --out .course-auto/token.txt --manual
 *   node scripts/login.js --login-url 'https://<登录页地址>' --phone ... --password ...
 *
 * 前提：浏览器已带调试端口启动（见 SKILL.md「0. 前置」）。登录页地址来自配置 loginUrl。
 */
const fs = require('fs');
const path = require('path');
const { openPage, ev, forceDpr1, goto, waitToken, tokenExpr, sleep } = require('../lib/cdp');
const { passCaptcha } = require('../lib/captcha');
const { cfg, need } = require('../lib/config');

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const has = (k) => process.argv.includes('--' + k);

const PHONE = arg('phone', process.env.COURSE_PHONE || '');
const PASSWORD = arg('password', process.env.COURSE_PASSWORD || '');
const OUT = arg('out', cfg.tokenFile);
const PORT = Number(arg('port', cfg.debugPort));
const MANUAL = has('manual');
const LOGIN_URL = arg('login-url', cfg.loginUrl);

const FILL = (phone, pwd) => `(()=>{
  const setV=(el,v)=>{const s=Object.getOwnPropertyDescriptor(el.constructor.prototype,'value').set;s.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));};
  const tab=[...document.querySelectorAll('*')].find(e=>e.children.length===0&&e.textContent.trim()==='密码登录');
  if(tab) tab.click();
  const ins=[...document.querySelectorAll('input')];
  if(ins.length<2) return 'no-inputs';
  setV(ins[0], ${JSON.stringify(phone)});
  setV(ins[1], ${JSON.stringify(pwd)});
  if(ins[2]&&!ins[2].checked) ins[2].click();
  return JSON.stringify({a:ins[0].value, pwdLen:ins[1].value.length, agree:ins[2]?ins[2].checked:null});
})()`;

const CLICK_LOGIN = `(()=>{
  const b=[...document.querySelectorAll('button')].filter(x=>/登录/.test(x.textContent)).pop();
  if(b){b.click();return b.textContent;} return 'no-button';
})()`;

function saveToken(tok) {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(OUT, String(tok).trim(), 'utf8');
}

(async () => {
  if (!LOGIN_URL) need('loginUrl');
  const c = await openPage(PORT);
  const log = (m) => console.log(`[login] ${m}`);
  try {
    const vp = await forceDpr1(c);
    log(`页面 ${vp.w}x${vp.h} dpr=${vp.dpr}（已强制 1 倍，否则拖动坐标会错位）`);

    await goto(c, LOGIN_URL, 6500);

    if (PHONE && PASSWORD) {
      log('填表：' + await ev(c, FILL(PHONE, PASSWORD)));
      await sleep(400);
      log('点登录：' + await ev(c, CLICK_LOGIN));
      await sleep(4500);
    } else {
      log('未传账号密码，请在浏览器里手动填表并点登录');
    }

    if (MANUAL) {
      log('manual 模式：请在浏览器里拖一次滑块，最多等 10 分钟…');
      const tok = await waitToken(c, null, 200, 3000);
      if (!tok) { console.error('没等到登录'); process.exit(2); }
      saveToken(tok);
      log('token 已保存 → ' + path.resolve(OUT));
      return;
    }

    const r = await passCaptcha(c, ev, { tries: 10, log });
    if (!r.ok) {
      console.error(`自动过滑块失败（${r.note}）。两个办法：1) 重跑；2) 加 --manual 手动拖一次`);
      process.exit(3);
    }
    saveToken(r.token);
    log(`登录成功，token 已保存 → ${path.resolve(OUT)}`);
  } finally {
    c.close();
  }
})().catch((e) => { console.error('ERR ' + e.message); process.exit(1); });