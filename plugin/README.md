<div align="center">

<img src="icon.svg" width="72" height="72" alt="Tone Deck" />

# dsh-tone-deck · 提色台

**调色之前，先看见滑杆会动哪段亮度。**

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件：把照片调色台放进侧边栏，
影调 / 色彩 / 色阶 / 曲线 / 局部蒙版，配直方图、区域权重与像素探针，外加一个能对话给数值的「建议」页。
像素全程在浏览器里算，不上传。

</div>

---

## 安装

```bash
dsh plugin --profile <你的 profile> add dsh-tone-deck
```

装好后在「设置 → 插件」里启用（或把 `dsh-tone-deck` 加进 profile 的 `dsh.profile.bundles`），
刷新面板，侧边栏出现「提色台」。

> **外观**：面板跟随 DSH 主题（浅色 / 深色自动适配），没有独立主题开关；
> 图像井与直方图始终深色，避免背景亮度干扰对画面的判断。

## 使用

1. 侧边栏点「提色台」，载入一张照片（或把图片拖进画布）；
2. 载入后会先做一轮保守的基础校正，不满意按 `⌘Z` 撤销；
3. 悬停「高光」「阴影」等影调滑杆，看画面保留哪块、压暗哪块；
4. 需要建议时切到「建议」页：点常见问题，或用一句话描述想要的效果；
5. 右上「导出」→ PNG / JPG，按源分辨率输出。

## 建议页

- **画面诊断**：读取处理后画面的统计，给出平均亮度、反差、剪切、饱和度、色偏等标签；
- **常见问题**：曝光要不要调、要不要更通透、高光是否压回……点选直接给数值；
- **对话**：默认跟随 DSH 当前模型，页顶可切换，不需要填接口地址或 API Key；
- **一键应用**：回复里的数值可直接应用，`⌘Z` 可撤销；
- **降级**：不在 DSH 里或模型调用失败时，静默回退到本地规则。

对话只把**画面统计、当前滑块值和最近对话文字**交给 DSH 当前模型，**不发送照片像素**。

## 能力

| 模块 | 内容 |
|---|---|
| 影调 | 曝光 / 对比度 / 高光 / 阴影 / 白色 / 黑色 |
| 色彩 | 色温 / 色调 / 饱和度 / 自然饱和度 |
| 色阶 | 输入黑场 / Gamma / 输入白场 + 输出黑白 |
| 曲线 | RGB / R / G / B 四通道，Hermite 平滑 |
| 局部 | 线性渐变 / 径向 / 画笔蒙版，每层独立曲线，8 种混合模式，图层组 |
| 观察 | 原图 / 分割 / 处理后三种视图，亮度分区与剪切叠加，像素探针 |
| 导出 | PNG 无损 / JPG 质量 92，始终按源分辨率 |

大图拖动时自动临时走 WebGL2，停手回 CPU 精确预览；导出固定用 CPU。WebGL2 不可用时自动回退。

## 完整项目

网页版（双击 `index.html` 即用）、设计与开发文档在仓库根目录：

- [README](https://github.com/baobao1994/dsh-tone-deck#readme) — 功能、快捷键、URL 参数、控制台 API
- [DEVELOPMENT](https://github.com/baobao1994/dsh-tone-deck/blob/main/DEVELOPMENT.md)
- [TESTING](https://github.com/baobao1994/dsh-tone-deck/blob/main/TESTING.md)

## 许可

[MIT](LICENSE) © 2026 baobao1994
