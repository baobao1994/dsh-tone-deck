<div align="center">

<img src="icon.svg" width="88" height="88" alt="Tone Deck" />

# 提色台 · Tone Deck

**调色之前，先看见滑杆会动哪段亮度。**

纯前端照片调色台：影调 / 色彩 / 色阶 / 曲线 / 局部蒙版，配直方图、区域权重与像素探针。
无构建、无依赖、无后端，像素不出本机。

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![npm](https://img.shields.io/badge/npm-dsh--tone--deck-cb3837)](https://www.npmjs.com/package/dsh-tone-deck)
[![node](https://img.shields.io/badge/node-%3E%3D20-green.svg)](https://nodejs.org)

[功能](#功能) · [快速开始](#快速开始) · [DSH 插件](#deepseek-harness-插件) · [快捷键](#快捷键与交互手势) · [API](#控制台-api) · [开发](#开发与构建) · [许可](#许可)

</div>

![提色台界面：左侧原图与处理后的分割对比，右侧直方图、影调滑杆与区域权重](docs/screenshot.jpg)

---

## 这是什么

把照片拖进浏览器就能调色的小工具。和你用过的滑块不同，**悬停任意影调滑杆时，画面会压暗「不受影响」的区域、保留「受影响」的区域**，直方图同步标出对应的亮度区间——拉之前就知道这一下拉的是什么。

在浏览器里算像素，不联网、不上传、不上传原图。可以作为网页直接用，也可以作为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件装在侧边栏里，带一个能对话给数值的「建议」页。

---

## 功能

### 影响范围预览（核心）

- 悬停或键盘聚焦影调滑杆：画面压暗不受影响区、保留受影响区；
- 直方图高亮对应亮度带，右侧「区域权重」显示具体占比；
- 按下拖动时自动关闭高亮，只显示真实调整效果；
- 移开即恢复，**不改图片、不改参数**。

### 调整

| 模块 | 内容 |
|---|---|
| 影调 | 曝光 / 对比度 / 高光 / 阴影 / 白色 / 黑色，−100 ~ 100，四个影片调参预设 |
| 色彩 | 色温 / 色调 / 饱和度 / 自然饱和度 |
| 色阶 | 输入黑场 / Gamma / 输入白场 + 输出黑白，直方图上直接拖 |
| 曲线 | RGB / R / G / B 四通道，点击加点、拖动、双击删点，Hermite 平滑 |
| 局部 | 线性渐变 / 径向 / 画笔三种蒙版，每层独立曲线，8 种混合模式，支持图层组 |

### 观察与对比

- 视图：原图 / 分割（中线左右对比）/ 处理后；适应视图下双击快速切换；
- 叠加层：亮度分区、滑块权重、高光/暗部剪切警告（只辅助观察，不改像素）；
- 直方图：处理后曲线 + 原图虚线，平均亮度与剪切比例；
- 像素探针：坐标、原/后 RGB、亮度、ΔL、当前滑块权重。

### 其它

- 撤销 / 重做，参数、曲线、局部、组、混合模式、处理空间都会入栈；
- 参数保存 / 载入为 JSON（v3，兼容 v2），或复制到剪贴板；
- 导出 PNG（无损）或 JPG（质量 92），**始终按源分辨率**，不跟界面缩放；
- 大图拖动自动临时走 WebGL2，停手回 CPU 精确预览，导出固定用 CPU。

---

## 快速开始

### 直接打开

双击 `index.html`（`file://` 已验证可用）。

### 本地静态服务

```bash
python3 -m http.server 8123
# 浏览器访问 http://localhost:8123/index.html
```

### 载入图片

点左上角「载入图片」选择文件，或直接把图片拖进画布。支持浏览器可解码的 JPG / PNG / WebP；HEIC 等无法解码的格式会明确提示换图，不会静默失败。

未载入图片时页面内置一张 AI 生成的示例照片（1024 × 683，编辑时缩至长边 1000px）用于熟悉界面，素材与提示词见 [`demo-kit/`](demo-kit/)。

> 载入新图后会先做一轮保守的基础校正（曝光 / 阴影 / 高光 / 白平衡等）并记入历史，不满意按 `⌘Z` 撤销。
>
> 大图在本地按长边 1000px 参与编辑，**导出仍按源分辨率**。

---

## DeepSeek Harness 插件

`dsh-tone-deck` 把同一个调色台装进 DSH 的侧边栏，并多一个「建议」页。

### 安装

```bash
dsh plugin --profile <你的 profile> add dsh-tone-deck
```

装好后在「设置 → 插件」里启用（或把 `dsh-tone-deck` 加进 profile 的 `dsh.profile.bundles`），刷新面板，侧边栏出现「提色台」。

### 外观

面板的 chrome **跟随 DSH 主题**：宿主是浅色就是浅色，切到深色跟着变，插件没有自己的主题开关。
图像井、直方图、区域权重这三块**始终是深色**——调色时背景亮度会影响你对明暗的判断，跟 Lightroom 一个道理。

![浅色主题下的插件面板：白色 chrome，图像区保持深色](docs/screenshot-light.jpg)

<sub>上图是同一套皮肤在浅色宿主令牌下的渲染；图像区不随主题走。</sub>

### 建议页

- **画面诊断**：读取处理后画面的统计，给出平均亮度、反差、剪切、饱和度、色偏等标签和一句结论；
- **常见问题**：曝光要不要调、要不要更通透、高光是否压回、暗部是否提亮、颜色是否增减、是否校正偏色，点选直接给数值；
- **对话**：描述想要的效果（「画面太灰，想要通透一点」），回复里的数值可一键应用，`⌘Z` 可撤销；带上最近 6 条上下文，支持「那暗部呢」这类追问；
- **模型**：默认跟随 DSH 当前模型，页顶下拉可切换，只作用于调色建议，不改全局默认模型；**不需要填接口地址或 API Key**；
- **降级**：不在 DSH 里或模型调用失败时，静默回退到本地规则。

### 隐私

对话只把**画面统计、当前滑块值和最近对话文字**交给 DSH 当前模型，**不发送照片像素**。所有调色计算仍在浏览器里完成。

---

## 快捷键与交互手势

| 操作 | 方式 |
|---|---|
| 撤销 | `⌘Z` / `Ctrl+Z` |
| 重做 | `⇧⌘Z` / `Ctrl+Shift+Z`；或 `Ctrl+Y` |
| 滑块归零 | 双击滑块名称或数值 |
| 滑块微调 | 聚焦滑块后按 `←` / `→`，每次 ±1 |
| 原图 / 处理后切换 | 适应视图下双击画面 |
| 曲线加点 / 删点 | 画布单击空白 / 双击节点 |
| 拖入图片 | 直接拖拽文件到画布 |

### URL 参数

便于复现某次状态，可在地址栏追加查询参数：

| 参数 | 取值 | 说明 |
|---|---|---|
| `exposure` `contrast` `highlights` `shadows` `whites` `blacks` | −100 ~ 100 | 影调 |
| `temp` `tint` `saturation` `vibrance` | −100 ~ 100 | 色彩 |
| `view` | `before` / `split` / `after` | 视图 |
| `overlay` | `none` / `zones` / `weight` / `clip` | 叠加层 |
| `space` | `linear` / `srgb` | 处理空间 |
| `tab` | `tone` / `color` / `levels` / `curve` / `local` / `advice` | 面板标签 |
| `split` | 0.02 ~ 0.98 | 分割线位置 |
| `zoom` | `fit` 或 0.25 ~ 4 | 缩放 |
| `active` | 影调滑块键名 | 区域权重 / 探针当前滑块 |

```
index.html?tab=curve&contrast=89&overlay=zones&view=after&zoom=1
```

---

## 控制台 API

调试时可在浏览器控制台直接调用：

```js
__toneDebug.state                 // 当前完整状态
__toneDebug.render()              // 强制重算并重绘
__toneDebug.setParam(key, value)  // 设置影调参数并入栈历史
__toneDebug.undo() / __toneDebug.redo()
__toneDebug.applyParamsPayload(obj) // 载入一份参数对象
__toneDebug.procPixel(x, y)       // 取处理后某像素 [r,g,b]
__toneDebug.srcPixel(x, y)        // 取原始某像素 [r,g,b]
__toneDebug.analyze()             // 当前画面的统计与诊断数据
__toneDebug.advisor               // 建议对话的会话状态
__toneDebug.gpu                   // GPU 通道内部状态
```

### 参数 JSON 结构（v3）

```json
{
  "app": "photo-tone-debugger",
  "version": 3,
  "params": { "exposure": 0, "contrast": 0, "highlights": 0, "shadows": 0, "whites": 0, "blacks": 0 },
  "color": { "temp": 0, "tint": 0, "saturation": 0, "vibrance": 0 },
  "levels": { "inBlack": 0, "inWhite": 255, "gamma": 1, "outBlack": 0, "outWhite": 255 },
  "curves": { "rgb": [[0,0],[1,1]], "r": [[0,0],[1,1]], "g": [[0,0],[1,1]], "b": [[0,0],[1,1]] },
  "locals": [ { "id": 1, "name": "径向", "type": "radial", "adj": {}, "opacity": 100, "invert": false, "blend": "normal", "visible": true, "strokes": [], "curve": [[0,0],[1,1]], "groupId": null, "cx": 0.5, "cy": 0.5, "rx": 0.28, "ry": 0.22, "angle": 0, "feather": 0.5 } ],
  "groups": [ { "id": 1, "name": "组 1", "visible": true, "collapsed": false } ],
  "space": "linear",
  "enabled": { "exposure": true, "contrast": true, "highlights": true, "shadows": true, "whites": true, "blacks": true, "wb": true, "levels": true, "curves": true, "color": true }
}
```

---

## 处理管线

全局调整按以下顺序依次作用，局部蒙版最后叠加：

```
白平衡 → 曝光 → 对比度 → 高光 → 阴影 → 白色 → 黑色 → 色阶 → 曲线 → 饱和度 → 局部蒙版
```

调试卡的「逐段旁路」开关与该顺序一一对应，取消勾选即可跳过某一步，用来定位效果来自哪一段。

---

## 技术说明

- **纯静态**：`index.html` + `styles.css` + `app.js` + `sample-data.js`，无框架、无构建步骤、无外部请求；
- **CPU / GPU 双通道**：默认 CPU 逐像素计算；GPU 预览走 WebGL2，与 CPU 基准偏差简单场景 ≤ 2/255、多层 + 曲线 ≤ 6/255；长边 ≥ 900px 的图拖动时自动临时启用 GPU，停手 180ms 回 CPU；
- **拖动性能**：sRGB ↔ 线性转换改为查表（4096 项 + 插值，误差 < 0.005/255），局部层的曝光 / 对比度 / 混合参数每帧预处理，1000×750 拖动从约 115ms/帧降到约 17ms/帧；
- **浏览器要求**：现代 Chrome / Edge / Safari / Firefox；GPU 预览需要 WebGL2，不支持时自动回退 CPU 并提示。

---

## 目录结构

```
.
├── index.html            # 页面结构与工具栏 / 面板骨架（主入口，双击即用）
├── styles.css            # 样式与布局
├── app.js                # 渲染管线、UI 交互、历史、序列化、GPU 通道
├── sample-data.js        # 内置示例照片（base64，AI 生成）
├── demo-kit/             # 示例照片原图与生图提示词
├── studio/               # v2 工作台：markup / 皮肤 / 转换与构建脚本 / 预览
├── plugin/               # DSH 插件包（dsh-tone-deck）：Host 半片、构建产物、locale、文档
├── icon.svg              # 品牌图标（与 plugin/icon.svg 同源）
├── docs/                 # README 截图与社交预览图
├── README.md             # 本文件
├── DEVELOPMENT.md        # 二次开发：状态结构、渲染管线、扩展点
├── TESTING.md            # 测试清单与回归基线
└── DESIGN-v2.md          # 页面优化设计与插件落地说明
```

`app.js` 是唯一功能源。`studio/mount.js`、`studio/preview*.html`、`plugin/client.js` 都是它的生成物，**不要手改**。

---

## 开发与构建

```bash
node studio/transform.mjs       # app.js → studio/mount.js
node studio/build-preview.mjs   # → studio/preview.html / preview-shadow.html
node plugin/build-client.mjs    # → plugin/client.js
```

三条脚本按顺序执行，改完 `app.js` 重跑一遍即可。构建只需要 Node ≥ 20，不装任何依赖。

插件里 `<video>`/画布外的部分不手改；本地调试时 DSH 通过 `link:` 指向 `plugin/`，重建后刷新面板即可。

---

## 文档

- [DEVELOPMENT.md](DEVELOPMENT.md) — 内部实现与扩展方式
- [TESTING.md](TESTING.md) — 验收步骤与数值基线
- [DESIGN-v2.md](DESIGN-v2.md) — v2 页面与插件设计

---

## 许可

[MIT](LICENSE) © 2026 baobao1994

内置示例照片为 AI 生成素材，随项目一并提供。
