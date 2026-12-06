# 滑块拼图验证码（阿里云 FeiLin 类组件）

登录页（`config.json` 的 `loginUrl`）上的滑块属于阿里云 `FeiLin` 系列组件。DOM 结构：

| 元素 | 作用 |
|---|---|
| `#aliyunCaptcha-img` | 背景图（**带缺口的场景图**，296×200） |
| `#aliyunCaptcha-img-box` | 背景图容器（CSS 尺寸常是 300×200，所以有 scale ≈ 1.014） |
| `#aliyunCaptcha-puzzle` | 拼图块图（`shadow.png`，约 52×200，块本体 49×50，alpha 在 x0≈2 开始） |
| `#aliyunCaptcha-sliding-slider` | 滑块手柄（40×40），拖动时 `style.left` 变化 |
| `#aliyunCaptcha-sliding-body` | 滑轨 |
| `#aliyunCaptcha-btn-refresh` | 刷新按钮（图像换一张） |
| `#aliyunCaptcha-window-popup` | 弹窗，`display:none` 或宽度 ≤10 表示已关闭/已通过 |

两张图都是 **http URL**，不是 data URI，必须真的下载（`bytesOf()` 用 `fetch`）。

## 三个真实的坑

### 坑 1：devicePixelRatio 吃掉你的拖动

CDP 的 `Input.dispatchMouseEvent` 坐标单位跟随 `devicePixelRatio`。浏览器若在 1.5 倍缩放下：

- 按 CSS 坐标派发 → 实际落点偏移 1.5 倍 → 按不到滑块
- 现象：拖完读 `#aliyunCaptcha-sliding-slider` 的 `style.left` 还是 `0px`，弹窗一直"拖动滑块完成拼图"

解决：启动浏览器加 `--force-device-scale-factor=1`，脚本里再 `Emulation.setDeviceMetricsOverride {deviceScaleFactor: 1}` 兜底（`lib/cdp.js` 的 `forceDpr1()`）。修好后 `left` 会变成 `211px` 这种真实值。

### 坑 2：拼图块图是"阴影渲染"，不是原图

`shadow.png` 里块被压暗，直接和背景做 RGB 相关，NCC 最高只有 0.4~0.6（真匹配应该 >0.9）。所以单靠颜色匹配会一直错。

### 坑 3：失败后图像不刷新

有的账号连续失败时 `#aliyunCaptcha-btn-refresh` 点了也没换图，会出现"同一张图连拖四次"的假象。`passCaptcha` 每次失败都会点刷新并重新取图，必要时重开弹窗。

## 两个求解器

### `solveNcc`（色块吻合）

1. 从 `shadow.png` 的 alpha > 128 取块掩膜，同时取轮廓点
2. 对每个候选位移 `d ∈ [0, W - 拼图宽]`：把块掩膜贴到背景上，算亮度 NCC
3. 轮廓点落在背景强梯度上的平均强度作为加分项
4. `score = 0.6 × ncc/最大 + 0.4 × edge/最大`，取最大

拖动距离：`(d + pieceX0) × scale - pieceX0`

### `solveShape`（缺口明暗）

缺口的本质是场景图里挖掉一块 —— 所以缺口区域比同一圈周围**更暗**，且形状和拼图块一致。

1. 背景亮度做半径 9 的 box blur 得 `B`，`Dk = B - L`（暗度）
2. 拼图块内部 `inside`、外侧 5 像素环 `ring`、轮廓 `contour`
3. 对每个 `d`：`contrast = mean(Dk inside) - mean(Dk ring)`，`edge = mean(grad on contour)`
4. `mix` 模式 `score = edge/40 + contrast`；另有 `edge` / `contrast` 单度量

拖动距离：`(d - pieceX0) × scale`

实测数据（296×200 图，块 49×50，1942 像素）：`d=93` 处 contrast ≈ 11.26、edge ≈ 12.4，峰均比 1.36 —— 有峰但不尖锐，说明这套特征只是"有时对"。

## 为什么是"交替重试"而不是"一次算准"

两个求解器各自的落点经常差 20~60 像素，但它们错的方式不相关 —— 交替试 10 次，命中率就上去了。

`passCaptcha` 的策略序列：

```
ncc → shape(mix) → ncc → shape(edge) → ncc → shape(mix) → ncc → shape(edge) → ncc → shape(mix)
```

每次失败：点刷新 → 等 1.5~2.4 秒 → 重新取图 → 换下一个策略。成功判定优先看 **登录态键（`tokenKey`）在浏览器里出现**（比看弹窗文本靠谱）。

10 次还不过就 `--manual`：脚本会填好账号密码、点开验证码、然后把窗口置前，等人拖一次，用 `waitToken` 轮询 10 分钟拿 token。

## 拟人拖动

`drag()` 不是把鼠标瞬移过去：

1. `mouseMoved` 先悬停 40~110ms
2. `mousePressed` 后再等 60~130ms
3. 分 28~70 步移动，前 15% 只走 12%（起步慢），之后缓出
4. 纵向叠加 `sin(t·π)` 的 ±1.2px 抖动和 ±0.4px 噪声
5. 松手前先回退 0.5~1.5px，再 `mouseReleased`

坐标全部走 `D()`：`Math.round(v*100)/100 + 0.003` —— CDP 的 double 参数得是小数写法，整数有时会被拒。

## 一句话结论

这套方案的正确率不由"算法"决定，由"重试次数"决定。别在单次精度上死磕，把窗口置前、交替策略、失败刷新，比调参划算。