// 接口客户端：统一重试、HTML 错误页识别、token 过期识别
// 站点相关的字符串（基址、请求头名）一律来自 lib/config.js，本文件不含任何真实域名。
const { cfg } = require('./config');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class TokenExpired extends Error {
  constructor() { super('TOKEN_EXPIRED: 登录态失效，请重新登录 / 换 token'); this.code = 401; }
}

class Api {
  /**
   * @param {string} token 登录态令牌
   * @param {{retries?:number, timeout?:number, verbose?:boolean, base?:string, header?:string}} [opt]
   */
  constructor(token, opt = {}) {
    if (!token) throw new Error('缺少 token');
    this.token = String(token).trim();
    this.base = (opt.base || cfg.apiBase || '').replace(/\/+$/, '');
    this.header = opt.header || cfg.authHeader || '';
    this.retries = opt.retries ?? 6;
    this.timeout = opt.timeout ?? 20000;
    this.verbose = !!opt.verbose;
    if (!this.base) { console.error('配置项 apiBase 为空，先看 config.example.json'); process.exit(10); }
    if (!this.header) { console.error('配置项 authHeader 为空，先看 config.example.json'); process.exit(10); }
  }

  headers() {
    const h = { 'Content-Type': 'application/json' };
    h[this.header] = this.token;
    return h;
  }

  /** 原始请求，返回 {status, json, text}；遇到 401 抛 TokenExpired */
  async req(method, path, body) {
    let lastErr = null;
    for (let i = 0; i < this.retries; i++) {
      let res;
      try {
        res = await fetch(this.base + path, {
          method,
          headers: this.headers(),
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(this.timeout),
        });
      } catch (e) {
        lastErr = e;
        await sleep(2000 + i * 1500);
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error('HTTP ' + res.status);
        await sleep(3000 + i * 2500);
        continue;
      }
      const text = await res.text();
      if (text.trim().startsWith('<')) {          // 网关偶发返回 HTML 错误页
        lastErr = new Error('HTML 响应（网关限流）');
        await sleep(2500 + i * 1000);
        continue;
      }
      let json;
      try { json = JSON.parse(text); } catch (e) {
        lastErr = new Error('JSON 解析失败: ' + text.slice(0, 80));
        await sleep(1500);
        continue;
      }
      if (json && json.code === 401) throw new TokenExpired();
      return { status: res.status, json, text };
    }
    if (this.verbose) console.error(`[api] ${method} ${path} 放弃: ${lastErr && lastErr.message}`);
    return { status: 0, json: {}, text: '' };
  }

  async get(path) { return (await this.req('GET', path)).json; }
  async post(path, body) { return (await this.req('POST', path, body)).json; }

  // ---------- 业务封装（路径里的 {id} 都是课程/目录/内容 id） ----------
  /** 课程目录树（带进度） */
  async tree(courseId) {
    const j = await this.get(`/course/${courseId}/catalog/list/with/progress?user_id=0&type=1`);
    return j.data || [];
  }

  /** 拍平后的叶子节点 [{id,title,progress}] */
  static flatten(tree) {
    const out = [];
    (function walk(nodes) {
      for (const n of nodes || []) {
        const kids = n.children || [];
        if (kids.length) walk(kids); else out.push(n);
      }
    })(tree);
    return out;
  }

  /** 某叶子下的内容列表 */
  async contents(courseId, catalogId) {
    const j = await this.get(`/textbook/course/${courseId}/content/${catalogId}/list?content_type=2`);
    return j.data || [];
  }

  /** 单条内容的题目 + 作答记录 + 标准答案 */
  async echo(courseId, contentId) {
    const j = await this.get(`/question/echo/content/${contentId}/answer?content_type=2&biz_id=${courseId}`);
    return j.data || {};
  }

  /** 提交答案 */
  async submit(courseId, catalogId, contentId, items) {
    return this.post('/question/submit/answer', {
      bizId: String(courseId), contentType: 2, catalogId, contentId,
      questionItemList: items,
    });
  }

  /** 标记内容已学（音视频类必调，否则叶子不满 100） */
  async recordContent(courseId, catalogId, contentId) {
    return this.post('/user/study/course/content/record', { courseId: String(courseId), catalogId, contentId });
  }

  /** 叶子级阅读上报 */
  async recordRead(courseId, catalogId) {
    return this.post('/user/study/read/record', { bizId: String(courseId), contentType: 2, catalogId, contentId: 0 });
  }

  /** 学习时长心跳：每次固定 +10 秒 */
  async beatTime(courseId, catalogId) {
    return this.post('/user/study/time/record', { bizId: String(courseId), contentType: 2, catalogId });
  }

  /** 单元级学习时长（duration 单位秒，必为 10 的倍数） */
  async units(courseId) {
    const j = await this.get(`/course/${courseId}/study/situation/unit/list?user_id=0`);
    return j.data || [];
  }

  /** 学情概览：班级/课程人数、排名、总时长、课程学习成绩 */
  async overview(courseId) {
    const j = await this.get(`/course/${courseId}/study/situation/overview?user_id=0`);
    return j.data || {};
  }

  /** 学生课程列表 */
  async myCourses() {
    const j = await this.get('/student/school/course');
    return j.data || [];
  }

  /** 当前登录用户 */
  async me() {
    const j = await this.get('/user/info?time=' + Date.now());
    return j.data || {};
  }
}

module.exports = { Api, TokenExpired, sleep };