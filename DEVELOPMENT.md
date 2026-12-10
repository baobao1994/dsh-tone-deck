# 提色台 · Tone Deck — 二次开发说明

面向协作者的内部实现文档：状态结构、渲染管线、关键函数、GPU 通道与常见扩展点。使用方法见 [README.md](./README.md)，验收基线见 [TESTING.md](./TESTING.md)。

> 代码全部集中在 `app.js` 一个 IIFE 内，无模块打包、无框架。下文函数名均可在 `app.js` 内直接检索定位。

---

## 一、技术约束

- **纯静态**：`index.html` + `styles.css` + `app.js` + `sample-data.js`，无依赖、无构建步骤，`file://` 可直接打开。
- **本地计算**：像素处理全部在浏览器内完成，不上传图片；导出走 `canvas.toBlob`，不经过网络。
- **双渲染通道**：默认 CPU 逐像素计算；勾选 GPU 预览后走 WebGL2。两条通道必须产出一致结果，改算法时需两边同步。
- **单文件结构**：`app.js` 用分区注释（`/* ---------------- xxx ---------------- */`）划分模块，新增功能优先归入对应分区。

---

## 二、文件分工

| 文件 | 职责 |
|---|---|
| `index.html` | 页面骨架、工具栏 / 面板 / 画布 / 控件静态结构；控件 id 是 JS 绑定锚点 |
| `styles.css` | 布局、主题色、滑块 / 图层列表 / 画布样式 |
| `app.js` | 状态、渲染管线、蒙版、UI 构建与同步、历史、序列化、CPU/GPU 通道、事件绑定 |
| `sample-data.js` | 内置示例照片（base64 字符串，挂在 `window.SAMPLE_IMAGE`） |
| `TESTING.md` | 测试清单与回归基线数值 |

---

## 三、顶层结构（`app.js` IIFE 内）

按出现顺序大致为：

1. **常量定义**：`CONTROLS` / `COLOR_CONTROLS` / `LOCAL_CONTROLS`、混合模式、预设、默认值、权重曲线、颜色表。
2. **全局状态 `state`** 与离屏画布 / 缓存变量。
3. **历史**：快照、入栈、撤销 / 重做。
4. **工具函数**：clamp、亮度、sRGB↔线性转换、曲线插值、LUT、直方图、模糊。
5. **归一化**：`normalizeCurves` / `normalizeLocals` / `normalizeGroups`（兼容旧版与脏数据）。
6. **局部蒙版**：画笔光栅化、蒙版数组、缓存。
7. **处理管线**：`processImage`（CPU）、`buildOutputLUTs`、`computeStats`。
8. **GPU 通道**：着色器源码、`initGL`、`gpuProcess`。
9. **绘制**：`drawView` / `drawLocalStage` / `buildOverlay` / `drawHist` / `drawWeights` / `drawCurve` / `drawLevels` / `drawLocalCurve`。
10. **UI 构建与同步**：`build*` 生成控件，`sync*` 把状态回填到控件。
11. **局部业务**：图层 / 组 / 蒙版交互。
12. **事件绑定**：`initEvents` 及各 `*InitEvents`。
13. **启动**：URL 参数解析 → 构建 UI → 绑定事件 → 暴露控制台 API → 载入示例图。

---

## 四、核心状态 `state`

```js
const state = {
  params:   { exposure, contrast, highlights, shadows, whites, blacks }, // 影调 −100~100
  color:    { temp, tint, saturation, vibrance },                      // 色彩 −100~100
  levels:   { inBlack, inWhite, gamma, outBlack, outWhite },
  curves:   { rgb: [[x,y]…], r: […], g: […], b: […] },
  enabled:  { exposure, contrast, …, wb, levels, curves, color },      // 逐段旁路开关
  space:    'linear' | 'srgb',
  view:     'before' | 'split' | 'after',
  overlay:  'none' | 'zones' | 'weight' | 'clip',
  split:    0.02~0.98,
  active:   当前权重 / 探针关注的影调滑块键名,
  probeOn, showOrigHist, gpu,
  curveChannel: 'rgb'|'r'|'g'|'b',
  zoom:     'fit' | 数字,
  tab:      'tone'|'color'|'levels'|'curve'|'local',
  locals:   [/* 局部图层 */],
  localSeq, groups: [/* 组 */], groupSeq,
  selectedLocal, localCurveOpen,
  brush:    { size, hardness, erase },
};
```

### 局部图层对象（`state.locals[]`）

| 字段 | 类型 / 取值 | 说明 |
|---|---|---|
| `id` | number | 递增，`localSeq` 维护 |
| `name` | string | 列表显示名 |
| `type` | `linear` / `radial` / `brush` | 蒙版类型 |
| `adj` | `{ exposure, contrast, highlights, shadows, saturation, temp }` | 局部参数，−100~100 |
| `opacity` | 0~100 | 不透明度 |
| `invert` | bool | 蒙版反相 |
| `blend` | 8 种混合模式之一 | 缺省 `normal` |
| `visible` | bool | 图层显隐 |
| `strokes` | `[{ radius, hardness, erase, points:[[x,y]…] }]` | 仅画笔；归一化后只保留有点的笔迹 |
| `curve` | `[[x,y]…]` | 局部独立 RGB 曲线 |
| `groupId` | number \| null | 所属组 |
| `x1,y1,x2,y2` | 0~1 | 线性端点 |
| `cx,cy,rx,ry,angle,feather` | 0~1 / 弧度 | 径向几何；`rx/ry` 兼容旧版 `r` |

### 组对象（`state.groups[]`）

`{ id, name, visible, collapsed }`。组只做组织与整组显隐，不做隔离混合。

---

## 五、渲染管线（CPU：`processImage`）

### 5.1 阶段顺序

全局调整按下列顺序逐像素作用，局部蒙版最后叠加（与界面底部提示一致）：

```
白平衡 → 曝光 → 对比度 → 高光 → 阴影 → 白色 → 黑色 → 色阶 → 曲线 → 饱和度 → 局部蒙版
```

每个阶段都受 `state.enabled` 旁路开关与参数是否为 0 双重判断，跳过的阶段不参与计算。

### 5.2 单像素数据流

1. 原始 RGB 归一化到 0~1；`space === 'linear'` 时先转线性光。
2. **白平衡**：`wbGains()` 按色温 / 色调给 R/G/B 通道增益。
3. **曝光**：`2^(exposure/100*2)` 等比缩放 RGB 与亮度。
4. **对比度 / 高光 / 阴影 / 白色 / 黑色**：在感知亮度域处理；高光 / 阴影 / 白色 / 黑色通过 `WEIGHT` 曲线按亮度段加权。
5. 按亮度比例缩放 RGB 保留色相，纯黑像素用加性偏移抬起。
6. **全局 LUT**：`buildOutputLUTs()` 先套色阶 LUT，再叠 RGB 曲线与分通道曲线（浮点 256 长数组）。
7. **饱和度 / 自然饱和度**：显示域按亮度混合。
8. **局部图层**：从栈底向上叠加（列表第一条 = 最上层），每层取蒙版 → 局部参数 → 局部曲线 → 按混合模式与不透明度合成。
9. 写回 `procImageData`，最后 `computeStats()` 统计平均亮度与剪切比例。

### 5.3 拖动性能

- **色彩空间查表**：`LIN_256` 用于 0~255 输入的精确解码；`TO_LIN_LUT` / `TO_SRGB_LUT` 为 4096 项 + 线性插值，误差 < 0.005/255，替代逐像素 `Math.pow`。
- **局部层预处理**：每帧先把 `ev2 / gc / hi / sh / tempR / tempB / satK / blendFn` 算好，像素循环内只做乘加与查表，不再重复 `Math.pow` 或按字符串切混合模式。
- **临时 GPU**：`noteInteractiveGpu()` 在长边 ≥900px 且用户未手动切过 GPU 时，把 `interactiveGpu` 设为 true；滑杆 / 曲线 / 色阶拖动期间 `processImage` 走 `gpuProcess`，停手 180ms 或 `change` 时回 CPU。`gpuUserSet` 记录用户手动选择，之后不再自动接管。
- **导出固定 CPU**：`exportImage` 先临时关闭 GPU 并同步 `processImage()`，`toBlob` 后再恢复原开关状态，保证成片不受 GPU ±5/255 精度差影响。
- **滑杆 UI**：`input` 事件只更新当前行的 `output` / `changed`，不再每帧 `syncAllUI()` 重建图层面板。

### 5.4 蒙版与缓存

- `getMaskArray(a)`：按类型生成 0~255 蒙版数组，结果存入 `maskCache`，图层参数 / 几何变化后用 `invalidateMask(id)` 失效。
- 画笔笔迹光栅化到单个全局 `brushCanvas`，`brushOwner` 记录当前归属图层；`resetLocalCaches()` 清空蒙版缓存与画笔归属。
- 局部可见性过滤：图层未隐藏、所属组未隐藏、`localHasEffect` 判定有实际效果。

### 5.4 调度：`render()`

`render()` 用 `requestAnimationFrame` 合并高频输入为一帧；帧内依次：`processImage` → `drawView` → `drawHist` → `drawWeights` → `updateReadouts` → `updateProbe`，再按当前标签重绘色阶 / 曲线。改完状态后调用 `render()` 即可，不要直接逐帧手动调绘制函数。

---

## 六、关键函数索引

### 状态 / 历史
| 函数 | 职责 |
|---|---|
| `pushHistory(label)` | 快照当前状态并入栈；与上一快照相同则跳过 |
| `undo()` / `redo()` | 按历史索引回退 / 前进，`restoreSnapshot` 恢复并刷新 UI |
| `snapshotState()` / `restoreSnapshot()` | 序列化 / 反序列化历史快照 |
| `resetAll()` | 复位影调 / 色彩 / 色阶 / 曲线 / 局部 / 组 / 旁路开关 |

### 处理与 LUT
| 函数 | 职责 |
|---|---|
| `processImage()` | CPU 主管线；GPU 可用时先尝试 `gpuProcess`，失败回退 |
| `buildOutputLUTs()` | 合成色阶 + 全局 / 分通道曲线 LUT |
| `levelsLUT()` / `curveLUT(points)` / `identityLUT()` | 单段 LUT；曲线用 Fritsch–Carlson 单调三次插值，避免过冲 |
| `wbGains()` | 白平衡通道增益 |
| `computeStats()` | 平均亮度、高光 / 暗部剪切比例 |
| `buildHist(data)` | 生成亮度直方图 |
| `boxBlur(src,w,h,r)` | 平滑亮度图，用于分区叠加避免块状边界 |

### 局部
| 函数 | 职责 |
|---|---|
| `createLocal(type)` / `addLocal(type)` | 新建图层并选中、入栈历史 |
| `getMaskArray(a)` | 生成并缓存蒙版 |
| `localHasEffect(a)` | 判定图层是否有实际效果（参数 / 笔迹 / 曲线非恒等） |
| `beginBrushStroke` / `extendBrushStroke` / `drawBrushStroke` / `stampBrush` | 画笔笔迹采集与光栅化 |
| `renderLayerList()` / `syncLocalUI()` | 图层 / 组列表渲染与控件回填；列表按 `state.locals` 原顺序平铺 |
| `assignLayerToGroup` / `createGroup` / `deleteSelectedLocal` / `moveLocalLayer` | 分组、删除、排序；入组 / 出组不移动数组元素 |

### 绘制
| 函数 | 职责 |
|---|---|
| `drawView()` | 主画布：原图 / 分割 / 处理后，叠加层与局部手柄 |
| `drawLocalStage()` | 局部蒙版红色叠加与几何手柄 |
| `buildOverlay()` | 分区 / 权重 / 剪切警告叠加图 |
| `drawHist()` / `drawWeights()` | 直方图、区域权重曲线 |
| `drawCurve()` / `drawLevels()` / `drawLocalCurve()` | 曲线、色阶、局部曲线画布 |

### UI 构建 / 同步
| 函数 | 职责 |
|---|---|
| `buildSliders` / `buildColorSliders` / `buildLocalSliders` | 生成影调 / 色彩 / 局部滑块 |
| `buildPresets` / `buildStageToggles` / `buildTabs` / `buildCurveChannels` | 预设、旁路、标签页、通道按钮；预设按单项叠加，不重置其他参数 |
| `syncControls` / `syncColorSliders` / `syncLevelsUI` / `syncCurveUI` / `syncLocalUI` / `syncAllUI` | 状态回填到控件 |

### 序列化
| 函数 | 职责 |
|---|---|
| `paramsPayload()` | 导出 v3 JSON 对象 |
| `applyParamsPayload(d)` | 载入 JSON，归一化后恢复状态并入栈 |
| `saveParams()` / `copyParams()` | 下载 JSON / 写入剪贴板 |
| `normalizeLocals` / `normalizeGroups` / `normalizeCurves` / `normalizePoints` | 脏数据与旧版兼容 |

---

## 七、GPU 通道

### 7.1 结构
- `gpu` 对象持有 `gl`、程序、uniform / attribute 位置、源纹理、曲线浮点纹理、笔刷图集纹理、数组缓存。
- 着色器：`GPU_VERT`（顶点）+ `GPU_FRAG`（片元），源码以字符串内联。
- `initGL()`：懒初始化 WebGL2，编译链接程序、定位 uniform、创建纹理；失败置 `gpu.failed` 并回退。
- `gpuProcess()`：上传源纹理与 LUT / 局部参数 / 几何 / 蒙版图集 → 画全屏四边形 → `readPixels` 回写到 `procImageData`。

### 7.2 上限与回退
- 局部图层 **最多 8 个**：片元着色器 uniform 数组 `uAdj0[8] … uMeta2[8]`，笔刷图集 8 行；`state.locals.length > 8` 或过滤后层数 > 8 时 `gpuProcess` 返回 `false`，自动回退 CPU。
- `initGL` 失败、WebGL2 不可用、运行期抛异常，都会关闭 GPU 开关并回到 CPU 路径，同时弹 toast 说明原因。

### 7.3 与 CPU 对齐要点
- 全局 LUT 用浮点纹理（`RGBA32F` + `FLOAT`），避免 8bit 量化误差。
- 片元内的白平衡、曝光、对比度、高光 / 阴影、局部混合、饱和度公式须与 CPU 逐段对应；**新增全局或局部算法时，CPU 与 GPU 两边都要改**。
- 回归基线见 TESTING.md：简单场景 ≤ 2/255，多层 + 曲线 ≤ 6/255。

### 7.4 GPU 扩展点
- 增加局部层数上限：同步改着色器数组长度、图集行数、`gpuProcess` 中的阈值与数组缓存。
- 增加局部参数：CPU 在 `adj` 与混合段处理；GPU 在 `uAdj*/uMeta*` 数组布局与片元公式中对应扩展。
- 新混合模式：CPU 混合分支与 `GPU_FRAG` 混合分支成对添加。

---

## 八、常见扩展怎么做

### 8.1 新增一个全局影调滑块
1. 在 `CONTROLS` 加 `{ key, label }`；`DEFAULTS` 补默认 0。
2. `processImage` 增加对应加权与变量；`WEIGHT` 补权重曲线（如该滑块按亮度段作用）。
3. `buildSliders` 自动按 `CONTROLS` 生成；`syncControls` 回填。
4. 若需要旁路：在 `STAGE_TOGGLES` 与 `defaultEnabled()` 补键名；`buildStageToggles` 自动生成。
5. GPU：`GPU_FRAG` 增加对应 uniform 与公式；`gpuProcess` 上传参数。
6. 序列化默认走 `params`，无需额外代码；URL 解析遍历 `CONTROLS` 自动支持。

### 8.2 新增一种局部蒙版类型
1. `normalizeLocals` 白名单加类型；`createLocal` 给默认几何；`getMaskArray` 加蒙版计算分支。
2. `drawLocalStage` 加手柄绘制；`localDown/localMove` 加命中与拖拽。
3. 图层列表类型标签、工具栏按钮、`localHasEffect` 视需要补充。
4. GPU：几何封装进 `uGeo0/uGeo1`，片元加对应蒙版公式。

### 8.3 新增混合模式
1. `BLEND_MODES` 与 `BLEND_LABELS` 注册；`index.html` 局部面板的混合 `<select>` 补对应 `<option>`。
2. CPU 局部混合段加分支；`GPU_FRAG` 混合段加等价分支。
3. 确认 `normalizeLocals` 白名单允许新值。

### 8.4 新增序列化字段
1. `paramsPayload()` 导出；`applyParamsPayload()` 读取并归一化；`snapshotState()` / `restoreSnapshot()` 若需进历史则同步加入。
2. 版本号 `version` 升级时，在 `normalize*` 里保留旧字段兼容映射。

---

## 九、开发与调试建议

### 本地运行
```bash
python3 -m http.server 8123
# 浏览器访问 http://localhost:8123/index.html
```
改完 JS 后若浏览器缓存旧版本，刷新时带查询参数（如 `?v=2`）或强制刷新；`index.html` 对脚本引用带版本号。

### 控制台 API
调试时在浏览器控制台直接调用（见 README 第六节）：`__toneDebug.state / render / setParam / undo / redo / applyParamsPayload / procPixel / srcPixel / gpu`。

### 注意事项
- **渲染是异步批处理**：`render()` 只调度一帧，测试脚本里改完状态需等一帧再读 DOM 统计。
- **蒙版缓存**：改图层几何 / 笔迹后记得 `invalidateMask(id)`，换图 / 删层走 `resetLocalCaches()`。
- **画笔共用一个离屏 canvas**：多画笔图层靠 `brushOwner` 与蒙版缓存切换归属，新增画笔相关逻辑时注意不要假设当前画布就是目标层。
- **颜色空间**：线性光路径会在入口 / 出口做 sRGB↔线性转换；新增颜色运算先确认在哪一段域内进行。
- **兼容旧参数**：载入外部 JSON 一律经过 `normalize*`，不要在业务逻辑里假设字段齐全。

### 回归验证
- 功能逐项核对 `TESTING.md` 清单；基线数值（默认亮度 27.7%、预设结果、GPU/CPU 色差）在该文件第五节。
- 改完算法先在 CPU 路径验证，再开 GPU 对比偏差；超过基线阈值再排查两条通道是否对齐。

---

## 十、已知边界（约定）

- 大图按长边缩到 1000px 参与编辑；导出按处理后的源分辨率，不跟随界面缩放。
- 局部画笔只能整笔撤销或清空，不支持逐笔擦除历史。
- 组只做组织与整组显隐，不做隔离混合；组内顺序仍按全局列表应用。
- GPU 预览为实验特性，最多 8 个局部，超出自动回退 CPU。
