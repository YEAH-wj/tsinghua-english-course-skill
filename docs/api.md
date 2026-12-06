# 接口与数据格式

- 基址：`{API_BASE}`（`config.json` 的 `apiBase`，形如 `https://<API_HOST>/<API_PREFIX>`）
- 请求头：`{AUTH_HEADER}: <登录态>`（`authHeader`）+ `Content-Type: application/json`

下面所有路径都相对 `apiBase`。`{id}` / `{catalogId}` / `{contentId}` 是课程、目录节点、内容的 id。

## 1. 接口清单

| 用途 | 方法 | 路径 | 备注 |
|---|---|---|---|
| 当前用户 | GET | `/user/info?time={ms}` | `data.name` / `data.mobile` / `data.id` |
| 我的课程 | GET | `/student/school/course` | 有时同一门课出现两次 |
| 目录树带进度 | GET | `/course/{id}/catalog/list/with/progress?user_id=0&type=1` | 叶子 `progress` 0~100 |
| 节点内容列表 | GET | `/textbook/course/{id}/content/{catalogId}/list?content_type=2` | `type=14` 是练习题 |
| 题目 + 作答 + 标准答案 | GET | `/question/echo/content/{contentId}/answer?content_type=2&biz_id={id}` | 核心 |
| 提交答案 | POST | `/question/submit/answer` | 见下 |
| 上报内容已学 | POST | `/user/study/course/content/record` | 音视频必调 |
| 叶子阅读上报 | POST | `/user/study/read/record` | `contentId: 0` |
| 学习时长心跳 | POST | `/user/study/time/record` | **每次 +10 秒** |
| 单元时长 | GET | `/course/{id}/study/situation/unit/list?user_id=0` | 每单元 `{id,title,duration,score,progress}` |
| 学情概览 | GET | `/course/{id}/study/situation/overview?user_id=0` | `duration`、`score`、各类排名 |
| 退出课程 | POST | `/student/course/{id}/quit` | 存在（GET 返回 405），会清进度成绩，别乱用 |

> 课程/目录/内容 id 都是 19 位量级的整数，**一律用字符串传**：用 JS number 会超 2^53 被四舍五入，接口会返回空树。

## 2. 提交体

```json
{
  "bizId": "<courseId 字符串>",
  "contentType": 2,
  "catalogId": 10916,
  "contentId": 20137,
  "questionItemList": [
    { "questionId": 20324, "userAnswer": "<按题型拼，见下表>" }
  ]
}
```

## 3. 标准答案 → userAnswer（最容易翻车的地方）

`echo` 返回里 `questionAnswerItemVOList[].answer` 是**字符串形式的 JSON**，按结构分派：

| 题型 | `answer` 实际形态 | 提交的 `userAnswer` |
|---|---|---|
| 多选 `choice_multiple` | `"[\"A\",\"C\"]"` | 原样字符串 `["A","C"]` |
| **单选（组合题子题）** `choice_single` | `"\"B\""` | **裸字符串 `B`，不要包数组**（包了就永远 66 分） |
| 填空 `fill_*` | `[{"idx","standardAnswer","val"}]` | `[{"idx","answer":val首值}]` |
| 多值填空 | `val: "a; b; c"` | `val.split(';')[0]`，整串交判部分正确 |
| 拖拽匹配 `matching_*` | `[{"idx","answer":[...]}]` | 原样 |
| 判断 `judge_advanced` | `[{"idx","answer":"optIdx"}]` | 原样 |
| 组合题 `combined_basic` | 父题带 `children` | **展开 children，用子题 id 提交**，父题 id 会 601 |
| 口语 / 写作 | 无 | 交给 `scripts/complete.js` |

## 4. 拿答案的机制

平台规则：**答错 3 次后下发标准答案与解析**。因此：

1. `echo` 看 `questionAnswerItemVOList[i].answer`
2. 空 → 连交 3~4 次错答（间隔 ≥ 2 秒，太快 429/500）
3. 第 3 次后 `answer` 被填上
4. 用它拼 `userAnswer` 回交 → `rightRate` 变 100
5. 回读 `echo` 确认（`rightRate === 100`）

`answerCount` 是已提交次数；`rightRate === -1` 表示主观题（Answers will vary），不算零分。

## 5. 学习时长的真相

- 学习时长心跳 body 只认 `{bizId, contentType:2, catalogId}`，一次 **+10 秒**，实测无速率限制
- 塞 `duration` / 负值 → 忽略
- 单元时长 = 该单元累计秒数，所以一定是 10 的倍数（别指望"1351 秒"这种数字）
- 时长项得分 ≈ `min(1, Σ单元时长 / 满分时长) × 100`，满分时长与课程配置有关（常见 44000 秒上下 = 12.3 小时）
- 概览里的 `duration` 与单元求和可能短暂不一致（缓存），以单元列表为准

## 6. 状态码

| 码 | 含义 | 处理 |
|---|---|---|
| 200 | 正常 | — |
| 401 | 登录态失效 | 重新登录 |
| 404 | 路径不存在（很多"看起来该有"的接口都没有） | 换思路 |
| 405 | 路径存在但方法不对（例如 quit 要 POST） | 换方法 |
| 429 / 500 / 502 | 限流或抖动 | 退避重试，降并发 |
| 601 | 组合题用父题 id，或提交次数超限 | 用叶子 id |
| `rightRate` 66~88 | 多值答案只填了一个 | 取 `val` 首个可接受值重交 |

另外：网关被压狠了会直接返回 **HTML 错误页**（`<html>...`），不是 JSON。客户端的 `Api` 会识别并重试。

## 7. 进度与完成判定

- 课程页「完成进度」= Σ(叶子 `progress === 100`) / 叶子总数
- 叶子满 100 的条件：该节点下**每一条内容**都有记录（练习题有 `rightRate`、音视频有内容学习上报、口语有分数上报）
- `/student/course/{id}/detail` 里的 `rightRate` 是另一套统计口径，不随单题变化，别拿它判断成功与否