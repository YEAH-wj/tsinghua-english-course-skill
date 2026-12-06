# 清华舍英语视听说刷课 skill

在线英语视听说课程（教材练习 + 口语打分 + 学习时长）的自动化工具集。
不点页面、不模拟播放，直接调后端接口把一门课刷完：

- 客观题刷满分（错交 3 次逼出标准答案，再按题型格式回交）
- 口语跟读 / 角色扮演 / 简答上报分数，写作空交，音视频上报学习记录 → 叶子进度顶到 100
- 按**每个单元不同**的目标补学习时长（避免八个 unit 整整齐齐一样长）
- 输出学情核对报告（完成率、单元时长、是否互不相同、成绩、排名）
- 附带滑块拼图验证码的自动求解（两个独立求解器交替尝试）

零第三方依赖，只需要 Node ≥ 22（用到内置 `fetch` 和 `WebSocket`）。

## 站点信息不写死

接口基址、网页域名、登录页地址、鉴权请求头名、登录态键名**全部来自配置**，仓库里只有占位符：

```bash
cp config.example.json config.json
# 编辑 config.json，把 <API_HOST> / <LOGIN_HOST> / <AUTH_HEADER_NAME> … 换成真实值
```

也可以用环境变量覆盖：`COURSE_API_BASE` `COURSE_WEB_HOST` `COURSE_LOGIN_URL` `COURSE_AUTH_HEADER` `COURSE_TOKEN_KEY` `COURSE_PORT` `COURSE_TOKEN_FILE`。

`config.json`、`.env`、`.course-auto/`（登录态与进度）、`reports/`、`*.log` 都在 `.gitignore` 里 —— 跑完不会把隐私带进 git。

## 快速开始

```bash
# 1) 带调试端口起浏览器（--force-device-scale-factor=1 必须有，见 SKILL.md）
# 2) 登录拿登录态
node scripts/login.js --phone 13800000000 --password '你的密码'

# 3) 体检：看登录态是否有效、有哪些课程
node scripts/doctor.js --token-file .course-auto/token.txt

# 4) 刷题（大课用 --shard/--of 开 2~4 个进程）
node scripts/solver.js    --course <courseId> --token-file .course-auto/token.txt

# 5) 补口语/写作/音视频
node scripts/complete.js  --course <courseId> --token-file .course-auto/token.txt

# 6) 差异化补时长（先 --dry 看方案）
node scripts/time-plan.js --course <courseId> --token-file .course-auto/token.txt --total 46400 --dry
node scripts/time-plan.js --course <courseId> --token-file .course-auto/token.txt --total 46400

# 7) 出报告
node scripts/report.js    --course <courseId> --token-file .course-auto/token.txt --md reports/check.md
```

`courseId` 在课程学习页 URL 里：`/course_center/my_course/<courseId>/manage/1`。

## 为什么时长只能加不能减

学习时长心跳接口**每次调用固定 +10 秒**。以下全部实测无效：

- 请求体里塞 `duration: 4700` → 被忽略，仍然 +10
- 塞 `duration: -600` → 被忽略，仍然 +10
- `/user/study/time/list`、`/course/{id}/study/situation/content/list` → 404
- 内容学习上报带 `duration` → 单元时长变化 0
- `/user/study/reset`、`/course/{id}/study/reset` 之类 → 全部 404
- `/student/course/{id}/quit`（退出课程）存在（405 而非 404），但会连进度成绩一起清

所以 `time-plan.js` 的策略是：**小批量投递 + 每批回读核对 + `--max-total` 硬天花板 + 目标必须 ≥ 现值**。
把 `--batch` 调到 3~5 可以把超调压到 30~50 秒以内。

## 目录结构

```
lib/config.js    站点相关字符串的唯一入口（占位符视为未填）
lib/api.js       接口客户端：重试、HTML 错误页识别、401 识别、业务方法
lib/cdp.js       CDP：连浏览器、取页面、执行 JS、强推 1 倍缩放、读登录态
lib/captcha.js   滑块：NCC 求解器 + 缺口明暗求解器 + 拟人拖动 + 自动重试
lib/png.js       零依赖 PNG 解码（只服务验证码）
lib/quiz.js      题型解析、错答构造、标准答案 → 提交格式
scripts/login.js     登录 + 过滑块 → 登录态落盘（支持 --manual 人工拖）
scripts/solver.js    客观题刷满（分片并行）
scripts/complete.js  口语/写作/音视频补齐
scripts/time-plan.js 差异化学习时长（安全阀齐全）
scripts/report.js    学情核对报告
scripts/doctor.js    体检
docs/api.md          接口清单、提交体、userAnswer 格式陷阱、状态码
docs/captcha.md      验证码机制与解决方案（含 DPR 那个坑）
examples/plan.txt    差异化时长方案示例
```

## 已知限制

- 登录态约两小时过期，长任务中途 `401` 需要重新登录再续跑（进度落盘在 `.course-auto/work/`）
- 网关对并发敏感：超过 4 个并行进程会开始返 HTML 错误页，脚本会退避重试但会变慢
- 滑块求解器不是 100%：单次成功率大约三成到五成，`passCaptcha` 交替两种策略重试 10 次，仍失败就用 `--manual` 人工拖
- 时长无法回退，见上

## 免责声明

本项目仅用于**自己账号的学习记录整理与批量复习**。请遵守所在学校与平台的使用条款；因使用本工具产生的一切后果由使用者自行承担。

## License

MIT