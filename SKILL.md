---
name: tsinghua-english-course-skill
description: 清华舍英语视听说刷课 skill：登录取登录态、批量刷客观题（错交逼出标准答案再回交）、补齐口语跟读/角色扮演/写作与音视频节点、按单元差异化补学习时长、输出学情核对报告。适合「把这门英语课刷完 / 学习时长刷到十几小时 / 每个 unit 时长别都一样 / 口语分太低 / 出个学情报告」这类请求。
whenToUse: 用户提到英语视听说课程、在线英语课、刷课、刷练习、口语跟读打分、角色扮演打分、学习时长、单元时长、学情报告、课程完成率，或要求批量完成某个在线英语课程平台时。
---

# 清华舍英语视听说刷课 skill

**核心思路：不点页面，直接打后端接口。** 浏览器只用来过一次登录（滑块验证码）+ 读 `localStorage` 里的登录态。

> 所有站点信息（接口基址、网页域名、登录页地址、鉴权头名、登录态键名）都不写死在本仓库里，
> 统一从 `config.json` / 环境变量读取，占位符见 `config.example.json`，取法见 `lib/config.js`。

| 步骤 | 脚本 | 干什么 |
|---|---|---|
| 1 | `scripts/login.js` | 自动填表 + 过滑块 → 落盘登录态 |
| 2 | `scripts/solver.js` | 客观题刷满分（错交 N 次逼出标准答案再回交） |
| 3 | `scripts/complete.js` | 口语上报分数、写作空交、音视频上报，顶满叶子进度 |
| 4 | `scripts/time-plan.js` | 按单元差异化补学习时长（每单元一个不同目标） |
| 5 | `scripts/report.js` | 核对：完成率、时长、是否互不相同、成绩、排名 |
| 0 | `scripts/doctor.js` | 体检：登录态是否失效、有哪些课程 |

---

## 0. 先填配置

```bash
cp config.example.json config.json
# 把这些占位符换成真实值：
#   apiBase     接口基址             https://<API_HOST>/<API_PREFIX>
#   webHost     课程网页域名         https://<WEB_HOST>/
#   loginUrl    登录页完整地址       （含查询串）
#   authHeader  鉴权请求头名         <AUTH_HEADER_NAME>
#   tokenKey    浏览器里登录态的键名 <LOCAL_STORAGE_TOKEN_KEY>
```

`config.json` 已被 `.gitignore` 挡住，不会进仓库。也可以改用环境变量
`COURSE_API_BASE` / `COURSE_WEB_HOST` / `COURSE_LOGIN_URL` / `COURSE_AUTH_HEADER` / `COURSE_TOKEN_KEY`。
带尖括号的值会被当作"没填"，脚本会直接提示，不会去请求占位域名。

## 1. 带调试端口起浏览器（唯一需要人配合的一步）

```powershell
& "<浏览器可执行文件>" `
  --remote-debugging-port=9222 --user-data-dir="$PWD\.course-auto\edge-profile" `
  --no-first-run --no-default-browser-check --force-device-scale-factor=1 `
  --window-size=1400,950 "<登录页地址>"
```

> **`--force-device-scale-factor=1` 不能省。** 浏览器在 1.5 倍缩放下，CDP 派发的鼠标坐标会被当成设备像素，
> 滑块拖了等于没拖（`style.left` 一直是 `0px`）。`forceDpr1()` 会兜底，但原生 1 倍最稳。

## 2. 登录拿登录态

```bash
node scripts/login.js --phone 13800000000 --password '你的密码'
# 自动过滑块失败时，人工拖一次：
node scripts/login.js --phone ... --password ... --manual
```

登录态约两小时过期，过期后接口统一返回 `{"code":401,...}`，浏览器被踢回登录页。
**已提交的成绩和时长不会丢**，重新登录再读即可。

## 3. 刷题

```bash
node scripts/solver.js --course <courseId> --token-file .course-auto/token.txt
# 大课分片并行（2~4 片，别更多，网关会返 HTML 错误页）
node scripts/solver.js --course <id> --token-file .course-auto/token.txt --shard 0 --of 4
```

机制：`echo` 接口没答案 → 连交 3~4 次错答案（间隔 2 秒以上）→ 平台下发标准答案 → 按题型格式回交 → 回读 `rightRate` 确认为 100。
`userAnswer` 的格式陷阱见 `docs/api.md`，**组合题单选子题必须交裸字符串**，包成数组会永远卡在 66 分。

## 4. 补口语 / 写作 / 音视频

```bash
node scripts/complete.js --course <id> --token-file .course-auto/token.txt
```

- `oral_follow_along`：`[{idx, answer:{score,...}}]`
- `oral_roleplay`：`{roleId, score, answer:[...]}`，**必须只交 `roleIdx === role.idx` 的句子**
- `oral_simple_speak`：`{wavetime, rec, score, pron, ...}`，`rightRate` 恒为 -1 但节点会满
- `essay_*`：空 `userAnswer` 即可推进度
- 音视频（content type 3/4/5/12）：必须调内容学习上报接口才算学过

## 5. 补学习时长（差异化）

```bash
# 自己给每个单元的目标（秒），互不相同
node scripts/time-plan.js --course <id> --token-file .course-auto/token.txt \
  --plan "0:6180,1:8340,2:5120,3:4560,4:6950,5:3890,6:5730,7:4870"

# 只给总量，脚本自动摊成互不相同的八个值
node scripts/time-plan.js --course <id> --token-file .course-auto/token.txt --total 46400
```

**这条接口只能加不能减**：每次调用固定 **+10 秒**，请求体里的 `duration` 被忽略、负值无效、
没有 reset/clear 接口、内容级时长改不动（全部实测过）。所以：

- 目标值必须 **≥ 当前值**，脚本先校验，低于现值直接拒跑
- `--batch`（默认 8）决定超调粒度：8 → 最多多 80 秒；读数滞后严重的账号调到 3~5
- `--max-total` 硬天花板，越过就停
- 想「重来」只剩平台侧重置课程记录一条路（会把进度和成绩一起归零）

`--dry` 只打印方案不投递，先看再跑。

## 6. 核对

```bash
node scripts/report.js --course <id> --token-file .course-auto/token.txt --md reports/check.md
```

输出完成率、每单元时长与得分、总时长、各值是否互不相同、相邻差值。

---

## 接口速查（基址与头名都来自配置）

| 用途 | 方法 | 路径（相对 `apiBase`） |
|---|---|---|
| 当前用户 | GET | `/user/info` |
| 我的课程 | GET | `/student/school/course` |
| 目录树带进度 | GET | `/course/{id}/catalog/list/with/progress?user_id=0&type=1` |
| 节点内容列表 | GET | `/textbook/course/{id}/content/{catalogId}/list?content_type=2` |
| 题目+标准答案 | GET | `/question/echo/content/{contentId}/answer?content_type=2&biz_id={id}` |
| 交答案 | POST | `/question/submit/answer` |
| 上报内容已学 | POST | `/user/study/course/content/record` |
| 叶子阅读上报 | POST | `/user/study/read/record` |
| 学习时长心跳（+10s） | POST | `/user/study/time/record` |
| 单元时长 | GET | `/course/{id}/study/situation/unit/list?user_id=0` |
| 学情概览 | GET | `/course/{id}/study/situation/overview?user_id=0` |

细节见 `docs/api.md`，验证码细节见 `docs/captcha.md`。

## 状态码与常见坑

| 现象 | 原因 | 处理 |
|---|---|---|
| `401` | 登录态过期 | 重新 `login.js` |
| 返回 HTML 页面 | 网关限流 | 降并发、等几分钟 |
| `601` | 组合题用了父题 id / 提交次数超限 | 用叶子题 id |
| `rightRate 66~88` | 多值填空只填一个 | 取 `val.split(';')[0]` |
| `rightRate -1` | 主观题（Answers will vary） | 正常，不算零分 |
| 进程被 `Select-Object -First N` 杀掉 | PowerShell 管道截断 | 别把长任务接进 `-First` |
| 时长整整齐齐一样 | 用了固定目标 | 用 `time-plan.js` 的差异化方案 |

## 文件说明

```
lib/config.js    所有站点相关字符串的唯一入口（占位符视为未填）
lib/api.js       接口客户端（重试 / HTML 识别 / 401 识别 / 业务封装）
lib/cdp.js       CDP 连接、取页、求值、强推 1 倍缩放、读登录态
lib/captcha.js   滑块：NCC 求解 + 缺口明暗求解 + 拟人拖动 + 交替重试
lib/png.js       零依赖 PNG 解码
lib/quiz.js      题型解析、错答构造、标准答案 → 提交格式
scripts/*.js     五个可执行流程 + doctor
```