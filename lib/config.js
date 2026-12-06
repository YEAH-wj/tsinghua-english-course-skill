// 统一配置：所有"具体站点/字段名"都从这里取，代码与文档里只出现占位符。
//
// 取值优先级：环境变量 > 项目根目录 config.json > 内置空值
//
// 需要的键（config.example.json 里有样例）：
//   apiBase     接口基址，形如 https://<接口域名>/<接口前缀>
//   webHost     课程网页域名，形如 https://<网页域名>/
//   loginUrl    登录页完整地址（含查询串）
//   authHeader  鉴权请求头名
//   tokenKey    浏览器 localStorage 里存 token 的键名
//   debugPort   浏览器远程调试端口
//   tokenFile   token 落盘路径
const fs = require('fs');
const path = require('path');

const CONFIG_FILE = process.env.COURSE_CONFIG || path.join(process.cwd(), 'config.json');

function readFile() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch (e) {
    return {};
  }
}

const file = readFile();
const pick = (envKey, fileKey, dflt) => {
  if (process.env[envKey] !== undefined && process.env[envKey] !== '') return process.env[envKey];
  if (file[fileKey] !== undefined && file[fileKey] !== '') return file[fileKey];
  return dflt;
};

const cfg = {
  apiBase: String(pick('COURSE_API_BASE', 'apiBase', '')).replace(/\/+$/, ''),
  webHost: pick('COURSE_WEB_HOST', 'webHost', ''),
  loginUrl: pick('COURSE_LOGIN_URL', 'loginUrl', ''),
  authHeader: pick('COURSE_AUTH_HEADER', 'authHeader', ''),
  tokenKey: pick('COURSE_TOKEN_KEY', 'tokenKey', ''),
  tokenParam: pick('COURSE_TOKEN_PARAM', 'tokenParam', ''),   // 少数接口把 token 放查询串
  debugPort: Number(pick('COURSE_PORT', 'debugPort', 9222)),
  tokenFile: pick('COURSE_TOKEN_FILE', 'tokenFile', path.join(process.cwd(), '.course-auto', 'token.txt')),
  configFile: CONFIG_FILE,
};

// 配置里可能出现 <API_HOST> 这种占位符 —— 一律当成"没填"，避免真的去请求占位域名
const isPlaceholder = (v) => typeof v === 'string' && /[<>]/.test(v);
for (const k of Object.keys(cfg)) {
  if (isPlaceholder(cfg[k])) cfg[k] = '';
}

const MISSING_HINT = `
缺少站点配置。任选一种方式补齐（不要把真实值提交进仓库）：

  1) 复制 config.example.json 为 config.json，把 <...> 占位符换成真实值
     —— config.json 已被 .gitignore 挡掉
  2) 或者用环境变量：
     COURSE_API_BASE   接口基址
     COURSE_WEB_HOST   课程网页域名
     COURSE_LOGIN_URL  登录页地址
     COURSE_AUTH_HEADER 鉴权请求头名
     COURSE_TOKEN_KEY   浏览器里存 token 的 localStorage 键名
`;

/** 取一个必须存在的配置，没有就给清晰提示 */
function need(key) {
  const v = cfg[key];
  if (!v) {
    console.error(`配置项 ${key} 为空。${MISSING_HINT}`);
    process.exit(10);
  }
  return v;
}

module.exports = { cfg, need, CONFIG_FILE };