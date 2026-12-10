function mountStudio(root, SAMPLE_IMAGE, options) {
  'use strict';
  options = options || {};

  const $ = (sel) => root.querySelector(sel);
  const qsa = (sel) => Array.from(root.querySelectorAll(sel));
  const activeEl = () => root.activeElement || (root.ownerDocument && root.ownerDocument.activeElement);
  const keyTarget = options.keyTarget || root;
  const query = options.query || '';
  let disposed = false;
  let resizeObserver = null;

  const CONTROLS = [
    { key: 'exposure', label: '曝光' },
    { key: 'contrast', label: '对比度' },
    { key: 'highlights', label: '高光' },
    { key: 'shadows', label: '阴影' },
    { key: 'whites', label: '白色' },
    { key: 'blacks', label: '黑色' },
  ];

  const COLOR_CONTROLS = [
    { key: 'temp', label: '色温' },
    { key: 'tint', label: '色调' },
    { key: 'saturation', label: '饱和度' },
    { key: 'vibrance', label: '自然饱和度' },
  ];

  // 局部调整可用的参数（作用在蒙版内，不再重复全套影调）
  const LOCAL_CONTROLS = [
    { key: 'exposure', label: '曝光' },
    { key: 'contrast', label: '对比度' },
    { key: 'highlights', label: '高光' },
    { key: 'shadows', label: '阴影' },
    { key: 'saturation', label: '饱和度' },
    { key: 'temp', label: '色温' },
  ];

  const BLEND_MODES = ['normal', 'multiply', 'screen', 'overlay', 'soft-light', 'hard-light', 'darken', 'lighten'];
  const BLEND_LABELS = {
    normal: '正常',
    multiply: '正片叠底',
    screen: '滤色',
    overlay: '叠加',
    'soft-light': '柔光',
    'hard-light': '强光',
    darken: '变暗',
    lighten: '变亮',
  };

  const STAGE_TOGGLES = [
    ...CONTROLS,
    { key: 'wb', label: '白平衡' },
    { key: 'levels', label: '色阶' },
    { key: 'curves', label: '曲线' },
    { key: 'color', label: '色彩' },
  ];

  const PRESETS = [
    { label: '① 黑色 +90', note: '暗部被抬起', params: { blacks: 90 } },
    { label: '② 白色 −40', note: '最亮的部分改变最多', params: { whites: -40 } },
    { label: '③ 对比度 +89', note: '以中间灰为界，亮的更亮', params: { contrast: 89 } },
    { label: '④ 曝光 −68', note: '整体画面变暗', params: { exposure: -68 } },
  ];

  const DEFAULTS = { exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0 };
  const DEFAULT_COLOR = { temp: 0, tint: 0, saturation: 0, vibrance: 0 };
  const DEFAULT_LEVELS = { inBlack: 0, inWhite: 255, gamma: 1, outBlack: 0, outWhite: 255 };
  const curvePoints = () => [[0, 0], [1, 1]];
  const defaultCurves = () => ({ rgb: curvePoints(), r: curvePoints(), g: curvePoints(), b: curvePoints() });
  const CURVE_COLORS = { rgb: '#eef4f4', r: '#d9776a', g: '#6fb8a0', b: '#6f9fe0' };
  const CURVE_LABELS = { rgb: 'RGB', r: '红', g: '绿', b: '蓝' };

  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smoothstep = (a, b, x) => {
    const t = clamp01((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  };
  const toLin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const toSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

  // 查表加速 sRGB <-> 线性转换：滑杆拖动时每像素会调用多次 Math.pow，是主要瓶颈。
  // 解码输入是 0~255 的整数，用 256 项精确表；中间值是连续量，用 4096 项 + 线性插值，误差远小于 1/255。
  const LIN_256 = new Float32Array(256);
  for (let i = 0; i < 256; i++) LIN_256[i] = toLin(i / 255);
  const COLOR_LUT_N = 4096;
  const TO_LIN_LUT = new Float32Array(COLOR_LUT_N + 1);
  const TO_SRGB_LUT = new Float32Array(COLOR_LUT_N + 1);
  for (let i = 0; i <= COLOR_LUT_N; i++) {
    const x = i / COLOR_LUT_N;
    TO_LIN_LUT[i] = toLin(x);
    TO_SRGB_LUT[i] = toSrgb(x);
  }
  const lutSample = (table, c) => {
    // 内联夹取，避免每个通道都多一次函数调用（拖动时每帧约 300 万次）
    let x = c;
    if (x < 0) x = 0;
    else if (x > 1) x = 1;
    x *= COLOR_LUT_N;
    const i = x | 0;
    const f = x - i;
    const a = table[i];
    return f === 0 ? a : a + (table[i + 1] - a) * f;
  };
  const toLinFast = (c) => lutSample(TO_LIN_LUT, c);
  const toSrgbFast = (c) => lutSample(TO_SRGB_LUT, c);
  const contrastS = (v, gamma) => {
    v = clamp01(v);
    return v < 0.5 ? 0.5 * Math.pow(v * 2, gamma) : 1 - 0.5 * Math.pow((1 - v) * 2, gamma);
  };

  // 区域权重：输入为感知亮度 y（0~1），输出该滑块对这段亮度的影响强度
  const WEIGHT = {
    exposure: () => 1,
    contrast: (y) => Math.abs(y - 0.5) * 2,
    highlights: (y) => Math.pow(smoothstep(0.42, 1.0, y), 1.15),
    shadows: (y) => 1 - smoothstep(0.02, 0.5, y),
    whites: (y) => smoothstep(0.7, 1.0, y),
    blacks: (y) => 1 - smoothstep(0.0, 0.26, y),
  };

  const WEIGHT_COLOR = {
    exposure: '#9fb3b8',
    contrast: '#d8c27a',
    highlights: '#e6b273',
    shadows: '#6f9fe0',
    whites: '#eef4f4',
    blacks: '#9a8fd6',
  };

  const defaultEnabled = () => ({
    exposure: true, contrast: true, highlights: true, shadows: true, whites: true, blacks: true,
    wb: true, levels: true, curves: true, color: true,
  });

  const state = {
    params: { ...DEFAULTS },
    color: { ...DEFAULT_COLOR },
    levels: { ...DEFAULT_LEVELS },
    curves: defaultCurves(),
    enabled: defaultEnabled(),
    space: 'linear',
    view: 'split',
    overlay: 'none',
    split: 0.5,
    active: 'exposure',
    probeOn: true,
    showOrigHist: true,
    gpu: false,
    gpuUserSet: false,
    curveChannel: 'rgb',
    zoom: 'fit',
    tab: 'tone',
    locals: [],
    localSeq: 0,
    groups: [],
    groupSeq: 0,
    selectedLocal: null,
    localCurveOpen: false,
    brush: { size: 14, hardness: 60, erase: false },
  };

  // 调色建议：优先调用 DSH 宿主的当前模型，不可用时静默回退本地统计与规则
  const HOST_ADVICE_ROUTE = (typeof options !== 'undefined' && options && typeof options.hostAdvice === 'string')
    ? options.hostAdvice
    : '';
  const HOST_MODELS_ROUTE = HOST_ADVICE_ROUTE ? HOST_ADVICE_ROUTE.replace(/\/advice$/, '/models') : '';
  const MODEL_STORE_KEY = 'tone-deck-model-v1';
  const advisor = {
    metrics: null,
    messages: [],
    seq: 0,
    thinking: false,
    token: 0,
    host: 'unknown', // unknown | ready | unavailable
    hostModel: '',
    selectedModel: null,
    baseline: null,
  };
  let pendingUserImage = false;

  const PARAM_LABELS = {
    exposure: '曝光', contrast: '对比度', highlights: '高光', shadows: '阴影', whites: '白色', blacks: '黑色',
    temp: '色温', tint: '色调', saturation: '饱和度', vibrance: '自然饱和度',
  };

  // 悬停 / 拖动影调滑杆时，临时在画面上高亮“这段亮度会被影响”
  let rangePreview = false;
  function activeToneControl() {
    return CONTROLS.find((c) => c.key === state.active) || CONTROLS[0];
  }
  function activeWeightRange() {
    const control = activeToneControl();
    const fn = WEIGHT[control.key] || WEIGHT.exposure;
    let lo = null;
    let hi = null;
    for (let i = 0; i <= 255; i++) {
      if (fn(i / 255) >= 0.15) {
        if (lo == null) lo = i;
        hi = i;
      }
    }
    return { key: control.key, label: control.label, lo: lo == null ? 0 : lo, hi: hi == null ? 255 : hi };
  }
  function rangeText(info) {
    const a = Math.round((info.lo / 255) * 100);
    const b = Math.round((info.hi / 255) * 100);
    return a === b ? `${a}%` : `${a}–${b}%`;
  }
  function redrawRangePreview() {
    if (!rangePreview || !srcW) return;
    updateOverlayLegend();
    drawView();
    drawHist();
    drawWeights();
  }
  function setRangePreview(on, force) {
    if (rangePreview === on && !force) return;
    rangePreview = on;
    if (on) {
      redrawRangePreview();
      return;
    }
    updateOverlayLegend();
    if (srcW) {
      drawView();
      drawHist();
      drawWeights();
    }
  }


  const escapeHTML = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));

  let toastEl = null;
  let toastTimer = 0;
  function toast(message) {
    const host = $('.app') || document.body;
    if (!host) return;
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'toast';
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      host.appendChild(toastEl);
    }
    toastEl.textContent = message;
    toastEl.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('on'), 2800);
  }
  const viewCanvas = $('#view');
  const viewCtx = viewCanvas.getContext('2d');
  const histCanvas = $('#hist');
  const weightsCanvas = $('#weights');
  const levelsCanvas = $('#levels');
  const curveCanvas = $('#curve');
  const probeEl = $('#probe');
  const wrap = $('#canvasWrap');
  const splitLine = $('#splitLine');
  const dimsEl = $('#dims');

  const srcCanvas = document.createElement('canvas');
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  const procCanvas = document.createElement('canvas');
  const procCtx = procCanvas.getContext('2d', { willReadFrequently: true });
  const overlayCanvas = document.createElement('canvas');
  const overlayCtx = overlayCanvas.getContext('2d');
  const localMaskCanvas = document.createElement('canvas');
  const localMaskCtx = localMaskCanvas.getContext('2d');
  const brushCanvas = document.createElement('canvas');
  const brushCtx = brushCanvas.getContext('2d', { willReadFrequently: true });
  let localMaskImageData = null;
  const maskCache = new Map();
  let brushOwner = null;
  let brushDirty = true;

  let srcW = 0, srcH = 0;
  let srcImageData = null, procImageData = null, overlayImageData = null;
  let srcLum = null;          // 原图感知亮度 0~255
  let srcLumSoft = null;      // 平滑后的亮度图，用于分区叠加，避免 JPEG 块状边界
  let origHist = null, procHist = null;
  let avgBefore = 0, avgAfter = 0, clipHi = 0, clipLo = 0;
  let lastProbe = null;
  let lastCanvasPoint = null;
  let localDrag = null;
  let brushStroke = null;
  let frame = 0;

  /* ---------------- history ---------------- */

  const history = { stack: [], index: -1, limit: 60 };

  function snapshotState() {
    return JSON.stringify({
      params: state.params,
      color: state.color,
      levels: state.levels,
      curves: state.curves,
      enabled: state.enabled,
      space: state.space,
      locals: state.locals,
      localSeq: state.localSeq,
      groups: state.groups,
      groupSeq: state.groupSeq,
    });
  }

  function pushHistory(label) {
    const snap = snapshotState();
    if (history.index >= 0 && history.stack[history.index].snap === snap) {
      updateHistoryUI();
      return;
    }
    history.stack = history.stack.slice(0, history.index + 1);
    history.stack.push({ label, snap });
    if (history.stack.length > history.limit) history.stack.shift();
    history.index = history.stack.length - 1;
    updateHistoryUI();
  }

  function updateHistoryUI() {
    const undoBtn = $('#undoBtn');
    const redoBtn = $('#redoBtn');
    if (undoBtn) undoBtn.disabled = history.index <= 0;
    if (redoBtn) redoBtn.disabled = history.index >= history.stack.length - 1;
    const info = $('#historyInfo');
    if (info) {
      const cur = history.stack[history.index];
      info.textContent = history.index < 0
        ? '历史 0 / 0'
        : `历史 ${history.index + 1} / ${history.stack.length}${cur ? ' · ' + cur.label : ''}`;
    }
  }

  function restoreSnapshot(snapStr) {
    const d = JSON.parse(snapStr);
    state.params = { ...DEFAULTS, ...(d.params || {}) };
    state.color = { ...DEFAULT_COLOR, ...(d.color || {}) };
    state.levels = { ...DEFAULT_LEVELS, ...(d.levels || {}) };
    state.curves = normalizeCurves(d.curves);
    state.enabled = { ...defaultEnabled(), ...(d.enabled || {}) };
    state.space = d.space === 'srgb' ? 'srgb' : 'linear';
    state.locals = normalizeLocals(d.locals);
    state.localSeq = Math.max(state.localSeq, 0, ...state.locals.map((a) => a.id));
    state.groups = normalizeGroups(d.groups);
    state.groupSeq = Math.max(state.groupSeq, 0, ...state.groups.map((g) => g.id));
    const groupIds = new Set(state.groups.map((g) => g.id));
    for (const a of state.locals) {
      if (a.groupId != null && !groupIds.has(a.groupId)) a.groupId = null;
    }
    if (!state.locals.some((a) => a.id === state.selectedLocal)) {
      state.selectedLocal = state.locals.length ? state.locals[0].id : null;
    }
    resetLocalCaches();
    setCurveHint();
    syncAllUI();
    render();
  }

  function setCurveHint() {
    const el = $('#curveReadout');
    if (el) el.textContent = '双击空白加点 · 双击节点删除';
  }

  function undo() {
    if (history.index <= 0) return;
    history.index--;
    restoreSnapshot(history.stack[history.index].snap);
  }

  function redo() {
    if (history.index >= history.stack.length - 1) return;
    history.index++;
    restoreSnapshot(history.stack[history.index].snap);
  }

  /* ---------------- image loading ---------------- */

  function loadImage(src) {
    const img = new Image();
    img.onerror = () => toast('无法读取这张图片，请换一张 JPG / PNG / WebP');
    img.onload = () => {
      const maxSide = 1000;
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      srcW = Math.max(1, Math.round(img.naturalWidth * scale));
      srcH = Math.max(1, Math.round(img.naturalHeight * scale));

      for (const c of [srcCanvas, procCanvas, overlayCanvas, localMaskCanvas, brushCanvas]) {
        c.width = srcW;
        c.height = srcH;
      }

      srcCtx.drawImage(img, 0, 0, srcW, srcH);
      srcImageData = srcCtx.getImageData(0, 0, srcW, srcH);
      procImageData = procCtx.createImageData(srcW, srcH);
      overlayImageData = overlayCtx.createImageData(srcW, srcH);
      localMaskImageData = localMaskCtx.createImageData(srcW, srcH);
      // 换图后清空上一张的局部图层 / 组，避免旧蒙版错位叠加到新图
      state.locals = [];
      state.groups = [];
      state.localSeq = 0;
      state.groupSeq = 0;
      state.selectedLocal = null;
      state.localCurveOpen = false;
      resetLocalCaches();
      gpu.srcDirty = true;
      interactiveGpu = false;
      clearTimeout(interactiveGpuTimer);

      srcLum = new Uint8Array(srcW * srcH);
      const d = srcImageData.data;
      for (let i = 0, p = 0; i < d.length; i += 4, p++) {
        srcLum[p] = Math.round(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]);
      }
      srcLumSoft = boxBlur(srcLum, srcW, srcH, 8);

      // 显示画布按 2 倍存储，缩放时更清晰
      viewCanvas.width = Math.min(srcW * 2, 2400);
      viewCanvas.height = Math.round(viewCanvas.width * (srcH / srcW));

      origHist = buildHist(srcImageData.data);
      dimsEl.textContent = `${srcW} × ${srcH}`;

      // 新图从干净状态开始，撤销「基础校正」时应回到中性参数，而不是上一张图的调整。
      if (pendingUserImage) applyBasicCorrection(null);

      history.stack = [];
      history.index = -1;
      pushHistory('打开图片');

      // 预编译 GPU 着色器，避免第一次拖动时才初始化造成卡顿
      if (srcW >= 900 && !state.gpuUserSet) {
        setTimeout(() => {
          if (!state.gpu && !interactiveGpu && !gpu.failed) initGL();
        }, 500);
      }
      if (pendingUserImage) {
        pendingUserImage = false;
        const base = imageMetrics(false);
        advisor.baseline = base ? baseTargets(base) : null;
        applyBasicCorrection(advisor.baseline);
        pushHistory('基础校正');
        setTimeout(onUserImageLoaded, 0);
      } else if (state.tab === 'advice') {
        setTimeout(() => {
          processImage();
          renderAdvicePanel();
        }, 0);
      }
      applyZoom();
      syncAllUI();
      render();
      if (options.onReady) {
        const ready = options.onReady;
        options.onReady = null;
        try { ready(); } catch (error) { console.warn('[tone-deck] onReady failed', error); }
      }
    };
    img.src = src;
  }

  /* ---------------- tone utilities ---------------- */

  function identityLUT() {
    const lut = new Float32Array(256);
    for (let i = 0; i < 256; i++) lut[i] = i / 255;
    return lut;
  }

  function normalizePoints(points) {
    let pts = Array.isArray(points)
      ? points
          .filter((p) => Array.isArray(p) && isFinite(p[0]) && isFinite(p[1]))
          .map((p) => [clamp01(+p[0]), clamp01(+p[1])])
      : [];
    pts.sort((a, b) => a[0] - b[0]);
    const dedup = [];
    for (const p of pts) {
      if (!dedup.length || p[0] - dedup[dedup.length - 1][0] > 0.002) dedup.push(p);
    }
    if (dedup.length < 2) return curvePoints();
    if (dedup[0][0] > 0.001) dedup.unshift([0, dedup[0][1]]);
    if (dedup[dedup.length - 1][0] < 0.999) dedup.push([1, dedup[dedup.length - 1][1]]);
    dedup[0][0] = 0;
    dedup[dedup.length - 1][0] = 1;
    return dedup;
  }

  function normalizeCurves(raw) {
    const base = defaultCurves();
    if (!raw || typeof raw !== 'object') return base;
    for (const ch of ['rgb', 'r', 'g', 'b']) {
      base[ch] = normalizePoints(raw[ch]);
    }
    return base;
  }

  function normalizeLocals(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.map((a, i) => {
      const src = a && typeof a === 'object' ? a : {};
      const type = ['linear', 'radial', 'brush'].includes(src.type) ? src.type : 'linear';
      const adj = { exposure: 0, contrast: 0, highlights: 0, shadows: 0, saturation: 0, temp: 0 };
      for (const c of LOCAL_CONTROLS) {
        adj[c.key] = Math.round(num(src.adj ? src.adj[c.key] : 0, 0, -100, 100));
      }
      const item = {
        id: Number.isFinite(src.id) ? src.id : i + 1,
        name: typeof src.name === 'string' ? src.name : `局部 ${i + 1}`,
        type,
        adj,
        opacity: Math.round(num(src.opacity, 100, 0, 100)),
        invert: !!src.invert,
        blend: BLEND_MODES.includes(src.blend) ? src.blend : 'normal',
        visible: src.visible !== false,
        strokes: [],
        curve: normalizePoints(src.curve),
        groupId: Number.isFinite(src.groupId) ? src.groupId : null,
      };
      if (Array.isArray(src.strokes)) {
        item.strokes = src.strokes
          .map((s) => {
            const st = s && typeof s === 'object' ? s : {};
            return {
              radius: clamp(num(st.radius, 0.07, 0.01, 0.3), 0.01, 0.3),
              hardness: clamp(num(st.hardness, 0.6, 0, 0.98), 0, 0.98),
              erase: !!st.erase,
              points: Array.isArray(st.points)
                ? st.points
                    .filter((p) => Array.isArray(p) && p.length >= 2)
                    .map((p) => [clamp01(Number(p[0]) || 0), clamp01(Number(p[1]) || 0)])
                : [],
            };
          })
          .filter((s) => s.points.length);
      }
      if (type === 'linear') {
        item.x1 = clamp01(num(src.x1, 0.3, -1, 2));
        item.y1 = clamp01(num(src.y1, 0.3, -1, 2));
        item.x2 = clamp01(num(src.x2, 0.7, -1, 2));
        item.y2 = clamp01(num(src.y2, 0.7, -1, 2));
      } else if (type === 'radial') {
        item.cx = clamp01(num(src.cx, 0.5, -1, 2));
        item.cy = clamp01(num(src.cy, 0.5, -1, 2));
        const legacyR = num(src.rx ?? src.r, 0.3, 0.02, 1.5);
        item.rx = clamp(num(src.rx ?? legacyR, 0.3, 0.02, 1.5), 0.02, 1.5);
        item.ry = clamp(num(src.ry ?? legacyR, 0.3, 0.02, 1.5), 0.02, 1.5);
        item.angle = num(src.angle, 0, -Math.PI * 2, Math.PI * 2);
        item.feather = clamp(num(src.feather, 0.55, 0, 1), 0, 1);
      }
      return item;
    });
  }

  function normalizeGroups(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.map((g, i) => {
      const src = g && typeof g === 'object' ? g : {};
      return {
        id: Number.isFinite(src.id) ? src.id : i + 1,
        name: typeof src.name === 'string' ? src.name : `组 ${i + 1}`,
        visible: src.visible !== false,
        collapsed: !!src.collapsed,
      };
    });
  }

  // 单调三次插值（Fritsch–Carlson），避免曲线过冲
  function curveLUT(points) {
    const pts = normalizePoints(points);
    const n = pts.length;
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const d = [];
    for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]));
    const m = new Array(n).fill(0);
    m[0] = d[0];
    m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) {
      m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    }
    for (let i = 0; i < n - 1; i++) {
      if (d[i] === 0) continue;
      const a = m[i] / d[i];
      const b = m[i + 1] / d[i];
      const s = a * a + b * b;
      if (s > 9) {
        const t = 3 / Math.sqrt(s);
        m[i] = t * a * d[i];
        m[i + 1] = t * b * d[i];
      }
    }
    const lut = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = i / 255;
      if (x <= xs[0]) { lut[i] = ys[0]; continue; }
      if (x >= xs[n - 1]) { lut[i] = ys[n - 1]; continue; }
      let k = 0;
      while (k < n - 2 && x > xs[k + 1]) k++;
      const hspan = xs[k + 1] - xs[k];
      const t = (x - xs[k]) / hspan;
      const t2 = t * t;
      const t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1;
      const h10 = t3 - 2 * t2 + t;
      const h01 = -2 * t3 + 3 * t2;
      const h11 = t3 - t2;
      lut[i] = clamp01(h00 * ys[k] + h10 * hspan * m[k] + h01 * ys[k + 1] + h11 * hspan * m[k + 1]);
    }
    return lut;
  }

  function isIdentityPoints(points) {
    const p = normalizePoints(points);
    return p.length === 2 && p[0][0] === 0 && p[0][1] === 0 && p[1][0] === 1 && p[1][1] === 1;
  }

  function localCurveLut(a) {
    return a && a.curve && !isIdentityPoints(a.curve) ? curveLUT(a.curve) : null;
  }

  function levelsLUT() {
    const lut = identityLUT();
    if (!state.enabled.levels) return lut;
    const L = state.levels;
    const black = clamp(L.inBlack, 0, 254);
    const white = clamp(L.inWhite, black + 1, 255);
    const gamma = clamp(L.gamma, 0.1, 9.99);
    const ob = clamp(L.outBlack, 0, 255);
    const ow = clamp(L.outWhite, 0, 255);
    const span = white - black;
    for (let i = 0; i < 256; i++) {
      let v = clamp01((i - black) / span);
      v = Math.pow(v, 1 / gamma);
      lut[i] = clamp01((ob + v * (ow - ob)) / 255);
    }
    return lut;
  }

  function buildOutputLUTs() {
    const base = levelsLUT();
    const rgb = state.enabled.curves ? curveLUT(state.curves.rgb) : identityLUT();
    const out = {};
    for (const ch of ['r', 'g', 'b']) {
      const chLut = state.enabled.curves ? curveLUT(state.curves[ch]) : null;
      const lut = new Float32Array(256);
      for (let i = 0; i < 256; i++) {
        let v = rgb[Math.round(base[i] * 255)];
        if (chLut) v = chLut[Math.round(v * 255)];
        lut[i] = v;
      }
      out[ch] = lut;
    }
    return out;
  }

  function wbGains() {
    if (!state.enabled.wb) return { r: 1, g: 1, b: 1 };
    const t = state.color.temp / 100;
    const m = state.color.tint / 100;
    return {
      r: 1 + 0.35 * t + 0.10 * m,
      g: 1 - 0.25 * m,
      b: 1 - 0.35 * t + 0.10 * m,
    };
  }

  /* ---------------- local adjustments ---------------- */

  function getSelectedLocal() {
    return state.locals.find((a) => a.id === state.selectedLocal) || null;
  }

  function localHasEffect(a) {
    if (!a || !(a.opacity > 0)) return false;
    if (a.adj && LOCAL_CONTROLS.some((c) => a.adj[c.key])) return true;
    if (a.strokes && a.strokes.some((s) => s.points && s.points.length)) return true;
    return !!(a.curve && !isIdentityPoints(a.curve));
  }

  // 图层混合模式（sRGB 通道，接近 PS 的常用八种）
  const BLEND_FNS = {
    multiply: (base, top) => base * top,
    screen: (base, top) => base + top - base * top,
    overlay: (base, top) => (base < 0.5 ? 2 * base * top : 1 - 2 * (1 - base) * (1 - top)),
    'hard-light': (base, top) => (top < 0.5 ? 2 * top * base : 1 - 2 * (1 - top) * (1 - base)),
    'soft-light': (base, top) => {
      if (top <= 0.5) return base - (1 - 2 * top) * base * (1 - base);
      const d = base <= 0.25 ? ((16 * base - 12) * base + 4) * base : Math.sqrt(base);
      return base + (2 * top - 1) * (d - base);
    },
    darken: (base, top) => Math.min(base, top),
    lighten: (base, top) => Math.max(base, top),
  };

  function invalidateMask(id) {
    maskCache.delete(id);
  }

  function resetLocalCaches() {
    maskCache.clear();
    brushOwner = null;
    brushDirty = true;
  }

  function createLocal(type) {
    const id = ++state.localSeq;
    const item = {
      id,
      name: `局部 ${id}`,
      type,
      adj: { exposure: 0, contrast: 0, highlights: 0, shadows: 0, saturation: 0, temp: 0 },
      opacity: 100,
      invert: false,
      strokes: [],
      curve: curvePoints(),
      groupId: null,
    };
    if (type === 'linear') {
      item.x1 = 0.28; item.y1 = 0.28; item.x2 = 0.72; item.y2 = 0.72;
    } else if (type === 'radial') {
      item.cx = 0.5; item.cy = 0.5; item.rx = 0.3; item.ry = 0.3;
      item.angle = 0; item.feather = 0.55;
    }
    item.blend = 'normal';
    item.visible = true;
    return item;
  }

  // 笔刷：把笔迹光栅化成蒙版，按笔刷强度叠加
  function stampBrush(x, y, rpx, hardness, erase) {
    const inner = Math.max(0, Math.min(rpx * 0.98, rpx * hardness));
    const g = brushCtx.createRadialGradient(x, y, inner, x, y, rpx);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    brushCtx.fillStyle = g;
    brushCtx.beginPath();
    brushCtx.arc(x, y, rpx, 0, Math.PI * 2);
    brushCtx.fill();
  }

  function drawBrushStroke(stroke) {
    const minSide = Math.min(srcW, srcH);
    const rpx = Math.max(1, stroke.radius * minSide);
    brushCtx.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
    for (const pt of stroke.points) {
      stampBrush(pt[0] * srcW, pt[1] * srcH, rpx, stroke.hardness, stroke.erase);
    }
    brushCtx.globalCompositeOperation = 'source-over';
  }

  function ensureBrushCanvas(a) {
    if (brushOwner === a.id && !brushDirty) return;
    brushCtx.clearRect(0, 0, srcW, srcH);
    for (const s of a.strokes) drawBrushStroke(s);
    brushOwner = a.id;
    brushDirty = false;
  }

  function beginBrushStroke(a, x, y) {
    ensureBrushCanvas(a);
    const stroke = {
      radius: clamp(state.brush.size / 200, 0.01, 0.3),
      hardness: clamp(state.brush.hardness / 100, 0, 0.98),
      erase: !!state.brush.erase,
      points: [[x, y]],
    };
    a.strokes.push(stroke);
    brushCtx.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
    stampBrush(x * srcW, y * srcH, Math.max(1, stroke.radius * Math.min(srcW, srcH)), stroke.hardness, stroke.erase);
    brushCtx.globalCompositeOperation = 'source-over';
    invalidateMask(a.id);
    return stroke;
  }

  function extendBrushStroke(a, stroke, x, y) {
    const last = stroke.points[stroke.points.length - 1];
    if (!last) return false;
    const minSide = Math.min(srcW, srcH);
    const rpx = Math.max(1, stroke.radius * minSide);
    const dist = Math.hypot((x - last[0]) * srcW, (y - last[1]) * srcH);
    if (dist < Math.max(0.8, rpx * 0.1)) return false;
    const steps = Math.min(16, Math.max(1, Math.floor(dist / Math.max(1, rpx * 0.25))));
    brushCtx.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
    for (let i = 1; i <= steps; i++) {
      const px = last[0] + ((x - last[0]) * i) / steps;
      const py = last[1] + ((y - last[1]) * i) / steps;
      stroke.points.push([px, py]);
      stampBrush(px * srcW, py * srcH, rpx, stroke.hardness, stroke.erase);
    }
    brushCtx.globalCompositeOperation = 'source-over';
    invalidateMask(a.id);
    return true;
  }

  function getMaskArray(a) {
    if (maskCache.has(a.id)) return maskCache.get(a.id);
    const n = srcW * srcH;
    const mask = new Uint8ClampedArray(n);

    if (a.type === 'linear') {
      const x1 = a.x1 * srcW;
      const y1 = a.y1 * srcH;
      const dx = (a.x2 - a.x1) * srcW;
      const dy = (a.y2 - a.y1) * srcH;
      const len2 = Math.max(1e-6, dx * dx + dy * dy);
      for (let y = 0; y < srcH; y++) {
        const py = y - y1;
        for (let x = 0; x < srcW; x++) {
          const t = ((x - x1) * dx + py * dy) / len2;
          mask[y * srcW + x] = smoothstep(0, 1, clamp01(t)) * 255;
        }
      }
    } else if (a.type === 'radial') {
      const minSide = Math.min(srcW, srcH);
      const cx = a.cx * srcW;
      const cy = a.cy * srcH;
      const rx = Math.max(1, (a.rx ?? a.r ?? 0.3) * minSide);
      const ry = Math.max(1, (a.ry ?? a.rx ?? a.r ?? 0.3) * minSide);
      const ang = a.angle || 0;
      const cosA = Math.cos(ang);
      const sinA = Math.sin(ang);
      const inner = 1 - clamp01(a.feather);
      for (let y = 0; y < srcH; y++) {
        const dy = y - cy;
        for (let x = 0; x < srcW; x++) {
          const dx = x - cx;
          const u = (dx * cosA + dy * sinA) / rx;
          const v = (-dx * sinA + dy * cosA) / ry;
          const d = Math.sqrt(u * u + v * v);
          mask[y * srcW + x] = (1 - smoothstep(inner, 1, d)) * 255;
        }
      }
    } else {
      ensureBrushCanvas(a);
      const data = brushCtx.getImageData(0, 0, srcW, srcH).data;
      for (let p = 0; p < n; p++) mask[p] = data[p * 4 + 3];
    }

    maskCache.set(a.id, mask);
    return mask;
  }

  /* ---------------- processing ---------------- */

  // 大图拖动滑杆时临时走 GPU，松手后再回到 CPU 精确渲染并导出
  let interactiveGpu = false;
  let interactiveGpuTimer = 0;

  function stopInteractiveGpu() {
    if (!interactiveGpu) return;
    interactiveGpu = false;
    clearTimeout(interactiveGpuTimer);
    render();
  }

  function noteInteractiveGpu() {
    if (state.gpu || state.gpuUserSet || !srcW || srcW < 900 || state.locals.length > 8) return;
    if (!interactiveGpu) {
      if (!initGL()) return;
      interactiveGpu = true;
    }
    clearTimeout(interactiveGpuTimer);
    interactiveGpuTimer = setTimeout(() => {
      interactiveGpu = false;
      render();
    }, 180);
  }

  function switchToCpu(message) {
    state.gpu = false;
    interactiveGpu = false;
    clearTimeout(interactiveGpuTimer);
    const t = $('#gpuToggle');
    if (t) t.checked = false;
    toast(message);
  }

  function processImage() {
    if (!srcImageData) return;
    if (state.gpu || interactiveGpu) {
      try {
        if (gpuProcess()) return;
        switchToCpu('局部图层超过 8 个或 GPU 不可用，已切回 CPU 预览');
      } catch (e) {
        switchToCpu('GPU 预览不可用，已切回 CPU 预览');
      }
    }
    const src = srcImageData.data;
    const out = procImageData.data;
    const p = state.params;
    const on = state.enabled;
    const linear = state.space === 'linear';
    const ev = Math.pow(2, (p.exposure / 100) * 2);
    const hAmt = p.highlights / 100;
    const sAmt = p.shadows / 100;
    const wAmt = p.whites / 100;
    const bAmt = p.blacks / 100;
    const useExposure = on.exposure && p.exposure !== 0;
    const useContrast = on.contrast && p.contrast !== 0;
    const useHighlights = on.highlights && p.highlights !== 0;
    const useShadows = on.shadows && p.shadows !== 0;
    const useWhites = on.whites && p.whites !== 0;
    const useBlacks = on.blacks && p.blacks !== 0;
    const wb = wbGains();
    const useWB = on.wb && (state.color.temp !== 0 || state.color.tint !== 0);
    const useLUT = on.levels || on.curves;
    const lut = useLUT ? buildOutputLUTs() : null;
    const satAmt = state.color.saturation / 100;
    const vibAmt = state.color.vibrance / 100;
    const useColor = on.color && (satAmt !== 0 || vibAmt !== 0);
    const contrastGamma = Math.pow(2, (p.contrast / 100) * 1.2);
    const groupVisible = new Map(state.groups.map((g) => [g.id, g.visible !== false]));
    const locals = state.locals
      .filter((a) => a.visible !== false && (a.groupId == null || groupVisible.get(a.groupId) !== false) && localHasEffect(a))
      .map((a) => {
        const A = a.adj;
        return {
          adj: A,
          mask: getMaskArray(a),
          w: a.opacity / 100,
          inv: !!a.invert,
          blend: a.blend || 'normal',
          blendFn: BLEND_FNS[a.blend] || null,
          curveLut: localCurveLut(a),
          id: a.id,
          // 每层只算一次，避免逐像素重复 Math.pow
          ev2: A.exposure ? Math.pow(2, (A.exposure / 100) * 1.6) : 1,
          gc: A.contrast ? Math.pow(2, (A.contrast / 100) * 0.9) : 1,
          hi: A.highlights ? 0.15 * (A.highlights / 100) : 0,
          sh: A.shadows ? 0.15 * (A.shadows / 100) : 0,
          tempR: 1 + 0.3 * (A.temp / 100),
          tempB: 1 - 0.3 * (A.temp / 100),
          satK: 1 + A.saturation / 100,
        };
      });

    for (let i = 0; i < src.length; i += 4) {
      let r, g, b;
      if (linear) {
        r = LIN_256[src[i]];
        g = LIN_256[src[i + 1]];
        b = LIN_256[src[i + 2]];
      } else {
        r = src[i] / 255;
        g = src[i + 1] / 255;
        b = src[i + 2] / 255;
      }

      if (useWB) {
        r *= wb.r;
        g *= wb.g;
        b *= wb.b;
      }

      let l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const l0 = l;

      if (useExposure) {
        r *= ev;
        g *= ev;
        b *= ev;
        l *= ev;
      }

      let y = linear ? toSrgbFast(l) : clamp01(l);

      if (useContrast) {
        // 以 0.5 中间灰为界的柔和 S 曲线，端点不动，避免硬剪切
        y = contrastS(y, contrastGamma);
      }
      if (useHighlights) y = clamp01(y + 0.15 * hAmt * WEIGHT.highlights(y));
      if (useShadows) y = clamp01(y + 0.15 * sAmt * WEIGHT.shadows(y));
      if (useWhites) y = clamp01(y + 0.10 * wAmt * WEIGHT.whites(y));
      if (useBlacks) y = clamp01(y + 0.10 * bAmt * WEIGHT.blacks(y));

      const l2 = linear ? toLinFast(y) : y;

      // 按亮度比例缩放 RGB，保留色相；纯黑像素用加性偏移抬起
      const k = l0 > 1e-5 ? Math.min(l2 / l0, 8) : 0;
      const residual = l2 - l0 * k;

      let rr = r * k + residual;
      let gg = g * k + residual;
      let bb = b * k + residual;

      if (linear) {
        rr = toSrgbFast(rr);
        gg = toSrgbFast(gg);
        bb = toSrgbFast(bb);
      }

      rr = clamp01(rr);
      gg = clamp01(gg);
      bb = clamp01(bb);

      if (lut) {
        rr = lut.r[Math.round(rr * 255)];
        gg = lut.g[Math.round(gg * 255)];
        bb = lut.b[Math.round(bb * 255)];
      }

      if (useColor) {
        const lum = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
        let f = 1 + satAmt;
        if (vibAmt !== 0) {
          const mx = Math.max(rr, gg, bb);
          const mn = Math.min(rr, gg, bb);
          const chroma = mx > 0.001 ? (mx - mn) / mx : 0;
          f *= 1 + vibAmt * (1 - chroma) * 0.9;
        }
        rr = clamp01(lum + (rr - lum) * f);
        gg = clamp01(lum + (gg - lum) * f);
        bb = clamp01(lum + (bb - lum) * f);
      }

      // 局部调整：从栈底向上叠加（列表第一条 = 最上层，与被压住的图层混合）
      for (let li = locals.length - 1; li >= 0; li--) {
        const L = locals[li];
        let m = L.mask[i >> 2] / 255;
        if (L.inv) m = 1 - m;
        m *= L.w;
        if (m <= 0.003) continue;

        const A = L.adj;
        let lr = rr;
        let lg = gg;
        let lb = bb;

        if (A.exposure) {
          lr *= L.ev2; lg *= L.ev2; lb *= L.ev2;
        }
        if (A.contrast) {
          lr = contrastS(lr, L.gc);
          lg = contrastS(lg, L.gc);
          lb = contrastS(lb, L.gc);
        }
        if (L.hi || L.sh) {
          const lum0 = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
          let y2 = clamp01(lum0);
          if (L.hi) y2 = clamp01(y2 + L.hi * WEIGHT.highlights(y2));
          if (L.sh) y2 = clamp01(y2 + L.sh * WEIGHT.shadows(y2));
          const k2 = lum0 > 1e-5 ? Math.min(y2 / lum0, 8) : 0;
          lr *= k2; lg *= k2; lb *= k2;
        }
        if (A.temp) {
          lr *= L.tempR;
          lb *= L.tempB;
        }
        if (A.saturation) {
          const lum2 = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
          lr = lum2 + (lr - lum2) * L.satK;
          lg = lum2 + (lg - lum2) * L.satK;
          lb = lum2 + (lb - lum2) * L.satK;
        }

        let nr = clamp01(lr);
        let ng2 = clamp01(lg);
        let nb2 = clamp01(lb);
        if (L.curveLut) {
          nr = L.curveLut[Math.round(nr * 255)];
          ng2 = L.curveLut[Math.round(ng2 * 255)];
          nb2 = L.curveLut[Math.round(nb2 * 255)];
        }
        if (L.blendFn) {
          rr += (clamp01(L.blendFn(rr, nr)) - rr) * m;
          gg += (clamp01(L.blendFn(gg, ng2)) - gg) * m;
          bb += (clamp01(L.blendFn(bb, nb2)) - bb) * m;
        } else {
          rr += (nr - rr) * m;
          gg += (ng2 - gg) * m;
          bb += (nb2 - bb) * m;
        }
      }

      out[i] = rr * 255;
      out[i + 1] = gg * 255;
      out[i + 2] = bb * 255;
      out[i + 3] = 255;
    }

    procCtx.putImageData(procImageData, 0, 0);
    procHist = buildHist(out);
    computeStats();
  }

  function buildHist(data) {
    const lum = new Float32Array(256);
    const r = new Float32Array(256);
    const g = new Float32Array(256);
    const b = new Float32Array(256);
    for (let i = 0; i < data.length; i += 4) {
      const R = data[i], G = data[i + 1], B = data[i + 2];
      lum[Math.round(0.2126 * R + 0.7152 * G + 0.0722 * B)]++;
      r[R]++; g[G]++; b[B]++;
    }
    return { lum, r, g, b, count: data.length / 4 };
  }

  function boxBlur(src, w, h, r) {
    const tmp = new Float32Array(src.length);
    const out = new Uint8Array(src.length);
    const win = r * 2 + 1;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let sum = 0;
      for (let x = -r; x <= r; x++) sum += src[row + clamp(x, 0, w - 1)];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = sum / win;
        sum += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let y = -r; y <= r; y++) sum += tmp[clamp(y, 0, h - 1) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = Math.round(sum / win);
        sum += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
      }
    }
    return out;
  }

  function computeStats() {
    const h = procHist.lum;
    const n = procHist.count;
    let sumBefore = 0, sumAfter = 0;
    const oh = origHist.lum;
    for (let i = 0; i < 256; i++) {
      sumBefore += i * oh[i];
      sumAfter += i * h[i];
    }
    avgBefore = (sumBefore / n / 255) * 100;
    avgAfter = (sumAfter / n / 255) * 100;
    const hi = h[253] + h[254] + h[255];
    const lo = h[0] + h[1] + h[2];
    clipHi = (hi / n) * 100;
    clipLo = (lo / n) * 100;
  }

  /* ---------------- GPU preview (WebGL2) ---------------- */

  const gpu = {
    gl: null,
    canvas: null,
    program: null,
    uniforms: {},
    texSrc: null,
    texLut: null,
    texCurves: null,
    texBrush: null,
    srcW: 0,
    srcH: 0,
    srcDirty: true,
    failed: false,
    used: false,
  };
  let gpuArrays = null;

  const GPU_VERT = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  const GPU_FRAG = `#version 300 es
precision highp float;
out vec4 fragColor;

uniform sampler2D uSrc;
uniform sampler2D uLUT;
uniform sampler2D uLayerCurves;
uniform sampler2D uBrushAtlas;
uniform vec2 uSrcSize;
uniform int uLayerCount;
uniform int uLinearSpace;
uniform int uUseLUT;
uniform vec3 uWB;
uniform float uEv;
uniform float uContrast;
uniform float uHi;
uniform float uSh;
uniform float uWh;
uniform float uBl;
uniform float uSat;
uniform float uVib;
uniform vec4 uAdj0[8];
uniform vec4 uAdj1[8];
uniform vec4 uGeo0[8];
uniform vec4 uGeo1[8];
uniform vec4 uMeta[8];
uniform vec4 uMeta2[8];

float lum3(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float enc1(float c) { return c <= 0.0031308 ? c * 12.92 : 1.055 * pow(c, 1.0 / 2.4) - 0.055; }
float dec1(float c) { return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4); }
vec3 toLin(vec3 c) { return vec3(dec1(c.r), dec1(c.g), dec1(c.b)); }
vec3 toSrgb(vec3 c) { return vec3(enc1(c.r), enc1(c.g), enc1(c.b)); }
float smooth01(float a, float b, float x) {
  float t = clamp((x - a) / (b - a), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
float wHi(float y) { return pow(smooth01(0.42, 1.0, y), 1.15); }
float wSh(float y) { return 1.0 - smooth01(0.02, 0.5, y); }
float wWh(float y) { return smooth01(0.7, 1.0, y); }
float wBl(float y) { return 1.0 - smooth01(0.0, 0.26, y); }

vec3 blendMode(vec3 b, vec3 s, int code) {
  if (code == 1) return b * s;
  if (code == 2) return b + s - b * s;
  if (code == 3) return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(vec3(0.5), b));
  if (code == 4) {
    vec3 dLow = ((16.0 * b - 12.0) * b + 4.0) * b;
    vec3 dHigh = sqrt(max(b, vec3(0.0)));
    vec3 d = mix(dHigh, dLow, step(b, vec3(0.25)));
    vec3 high = b + (2.0 * s - 1.0) * (d - b);
    vec3 low = b - (1.0 - 2.0 * s) * b * (1.0 - b);
    return mix(high, low, step(s, vec3(0.5)));
  }
  if (code == 5) return mix(2.0 * s * b, 1.0 - 2.0 * (1.0 - s) * (1.0 - b), step(vec3(0.5), s));
  if (code == 6) return min(b, s);
  if (code == 7) return max(b, s);
  return s;
}

void main() {
  vec2 screenUV = gl_FragCoord.xy / uSrcSize;
  vec2 uv = vec2(screenUV.x, 1.0 - screenUV.y);
  vec2 px = uv * uSrcSize;

  vec3 color = texture(uSrc, uv).rgb;
  vec3 lin = uLinearSpace == 1 ? toLin(color) : color;
  lin *= uWB;
  float l0 = lum3(lin);
  lin *= uEv;
  float l = l0 * uEv;
  float y = uLinearSpace == 1 ? enc1(clamp(l, 0.0, 1.0)) : clamp(l, 0.0, 1.0);

  if (uContrast != 0.0) {
    float g = pow(2.0, (uContrast / 100.0) * 1.2);
    y = y < 0.5 ? 0.5 * pow(y * 2.0, g) : 1.0 - 0.5 * pow((1.0 - y) * 2.0, g);
  }
  y = clamp(y + 0.15 * (uHi / 100.0) * wHi(y), 0.0, 1.0);
  y = clamp(y + 0.15 * (uSh / 100.0) * wSh(y), 0.0, 1.0);
  y = clamp(y + 0.10 * (uWh / 100.0) * wWh(y), 0.0, 1.0);
  y = clamp(y + 0.10 * (uBl / 100.0) * wBl(y), 0.0, 1.0);

  float l2 = uLinearSpace == 1 ? dec1(y) : y;
  float k = l0 > 1e-5 ? min(l2 / l0, 8.0) : 0.0;
  float residual = l2 - l0 * k;
  vec3 c = lin * k + residual;
  if (uLinearSpace == 1) c = toSrgb(clamp(c, 0.0, 1.0));
  c = clamp(c, 0.0, 1.0);

  if (uUseLUT == 1) {
    c = vec3(
      texture(uLUT, vec2(c.r, 0.5)).r,
      texture(uLUT, vec2(c.g, 0.5)).g,
      texture(uLUT, vec2(c.b, 0.5)).b
    );
  }

  float lm = lum3(c);
  float f = 1.0 + uSat / 100.0;
  if (uVib != 0.0) {
    float mx = max(max(c.r, c.g), c.b);
    float mn = min(min(c.r, c.g), c.b);
    float chroma = mx > 0.001 ? (mx - mn) / mx : 0.0;
    f *= 1.0 + (uVib / 100.0) * (1.0 - chroma) * 0.9;
  }
  if (f != 1.0) c = clamp(lm + (c - lm) * f, 0.0, 1.0);

  for (int j = 0; j < 8; j++) {
    if (j >= uLayerCount) break;
    int i = uLayerCount - 1 - j;
    vec4 meta = uMeta[i];
    int type = int(meta.x + 0.5);
    float m = 0.0;

    if (type == 0) {
      vec2 p1 = uGeo0[i].xy * uSrcSize;
      vec2 d = (uGeo0[i].zw - uGeo0[i].xy) * uSrcSize;
      float t = clamp(dot(px - p1, d) / max(1e-6, dot(d, d)), 0.0, 1.0);
      m = t * t * (3.0 - 2.0 * t);
    } else if (type == 1) {
      vec2 ctr = uGeo1[i].xy * uSrcSize;
      float minSide = min(uSrcSize.x, uSrcSize.y);
      float rx = max(1.0, uGeo1[i].z * minSide);
      float ry = max(1.0, uGeo1[i].w * minSide);
      float ang = meta.y;
      vec2 dp = px - ctr;
      float cs = cos(ang);
      float sn = sin(ang);
      float du = (dp.x * cs + dp.y * sn) / rx;
      float dv = (-dp.x * sn + dp.y * cs) / ry;
      float dist = sqrt(du * du + dv * dv);
      float inner = 1.0 - meta.z;
      float t = clamp((dist - inner) / max(1e-6, 1.0 - inner), 0.0, 1.0);
      m = 1.0 - t * t * (3.0 - 2.0 * t);
    } else {
      float row = uMeta2[i].z;
      m = texture(uBrushAtlas, vec2(uv.x, (row + uv.y) / 8.0)).r;
    }

    if (uMeta2[i].y > 0.5) m = 1.0 - m;
    m *= uMeta2[i].x;
    if (m <= 0.003) continue;

    vec4 a0 = uAdj0[i];
    vec3 adj = c;
    if (a0.x != 0.0) adj *= pow(2.0, (a0.x / 100.0) * 1.6);
    if (a0.y != 0.0) {
      float g = pow(2.0, (a0.y / 100.0) * 0.9);
      vec3 lo = 0.5 * pow(clamp(adj * 2.0, 0.0, 1.0), vec3(g));
      vec3 hi = 1.0 - 0.5 * pow(clamp((1.0 - adj) * 2.0, 0.0, 1.0), vec3(g));
      adj = mix(lo, hi, step(vec3(0.5), adj));
    }
    if (a0.z != 0.0 || a0.w != 0.0) {
      float la = lum3(adj);
      float ya = clamp(la, 0.0, 1.0);
      ya = clamp(ya + 0.15 * (a0.z / 100.0) * wHi(ya), 0.0, 1.0);
      ya = clamp(ya + 0.15 * (a0.w / 100.0) * wSh(ya), 0.0, 1.0);
      float k2 = la > 1e-5 ? min(ya / la, 8.0) : 0.0;
      adj *= k2;
    }
    float temp = uAdj1[i].y / 100.0;
    if (temp != 0.0) {
      adj.r *= 1.0 + 0.3 * temp;
      adj.b *= 1.0 - 0.3 * temp;
    }
    float sat = uAdj1[i].x / 100.0;
    if (sat != 0.0) {
      float la2 = lum3(adj);
      adj = la2 + (adj - la2) * (1.0 + sat);
    }
    adj = clamp(adj, 0.0, 1.0);

    float cy = (float(i) + 0.5) / 8.0;
    if (uMeta2[i].w > 0.5) {
      adj = vec3(
        texture(uLayerCurves, vec2(adj.r, cy)).r,
        texture(uLayerCurves, vec2(adj.g, cy)).r,
        texture(uLayerCurves, vec2(adj.b, cy)).r
      );
    }

    int code = int(meta.w + 0.5);
    c = mix(c, clamp(blendMode(c, adj, code), 0.0, 1.0), m);
  }

  fragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

  function compileShader(gl, type, source) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, source);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function initGL() {
    if (gpu.gl) return true;
    if (gpu.failed) return false;
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: true,
        premultipliedAlpha: false,
      });
      if (!gl) {
        gpu.failed = true;
        return false;
      }
      const vs = compileShader(gl, gl.VERTEX_SHADER, GPU_VERT);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, GPU_FRAG);
      if (!vs || !fs) {
        gpu.failed = true;
        return false;
      }
      const program = gl.createProgram();
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        gpu.failed = true;
        return false;
      }
      gl.useProgram(program);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

      const names = [
        'uSrc', 'uLUT', 'uLayerCurves', 'uBrushAtlas', 'uSrcSize', 'uLayerCount', 'uLinearSpace', 'uUseLUT',
        'uWB', 'uEv', 'uContrast', 'uHi', 'uSh', 'uWh', 'uBl', 'uSat', 'uVib',
        'uAdj0', 'uAdj1', 'uGeo0', 'uGeo1', 'uMeta', 'uMeta2',
      ];
      const uniforms = {};
      const arrayNames = ['uAdj0', 'uAdj1', 'uGeo0', 'uGeo1', 'uMeta', 'uMeta2'];
      for (const n of names) {
        uniforms[n] = gl.getUniformLocation(program, arrayNames.includes(n) ? `${n}[0]` : n);
      }

      const makeTex = (filter) => {
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return t;
      };

      gpu.gl = gl;
      gpu.canvas = canvas;
      gpu.program = program;
      gpu.uniforms = uniforms;
      gpu.texSrc = makeTex(gl.NEAREST);
      gpu.texLut = makeTex(gl.NEAREST);
      gpu.texCurves = makeTex(gl.NEAREST);
      gpu.texBrush = makeTex(gl.NEAREST);
      gpuArrays = {
        adj0: new Float32Array(32),
        adj1: new Float32Array(32),
        geo0: new Float32Array(32),
        geo1: new Float32Array(32),
        meta: new Float32Array(32),
        meta2: new Float32Array(32),
      };
      return true;
    } catch (e) {
      gpu.failed = true;
      return false;
    }
  }

  function ensureGpuSize() {
    const gl = gpu.gl;
    if (gpu.srcW === srcW && gpu.srcH === srcH) return;
    gpu.canvas.width = srcW;
    gpu.canvas.height = srcH;
    gpu.srcW = srcW;
    gpu.srcH = srcH;
    gpu.srcDirty = true;
    gl.bindTexture(gl.TEXTURE_2D, gpu.texBrush);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, srcW, srcH * 8, 0, gl.RED, gl.UNSIGNED_BYTE, null);
  }

  function gpuProcess() {
    gpu.used = false;
    if (!initGL()) return false;
    if (!srcW || !srcImageData) return false;
    if (state.locals.length > 8) return false;

    const gl = gpu.gl;
    ensureGpuSize();

    if (gpu.srcDirty) {
      gl.bindTexture(gl.TEXTURE_2D, gpu.texSrc);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, srcImageData);
      gpu.srcDirty = false;
    }

    // 全局 LUT（浮点纹理，避免 8bit 量化误差）
    const lut = buildOutputLUTs();
    const lutData = new Float32Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      lutData[i * 4] = lut.r[i];
      lutData[i * 4 + 1] = lut.g[i];
      lutData[i * 4 + 2] = lut.b[i];
      lutData[i * 4 + 3] = 1;
    }
    gl.bindTexture(gl.TEXTURE_2D, gpu.texLut);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 256, 1, 0, gl.RGBA, gl.FLOAT, lutData);

    const groupVisible = new Map(state.groups.map((g) => [g.id, g.visible !== false]));
    const layers = state.locals.filter(
      (a) => a.visible !== false && (a.groupId == null || groupVisible.get(a.groupId) !== false) && localHasEffect(a)
    );
    if (layers.length > 8) return false;

    const g = gpuArrays;
    g.adj0.fill(0); g.adj1.fill(0); g.geo0.fill(0); g.geo1.fill(0); g.meta.fill(0); g.meta2.fill(0);
    const curveData = new Float32Array(256 * 8 * 4);
    let brushRow = 0;

    layers.forEach((a, i) => {
      const o = i * 4;
      g.adj0[o] = a.adj.exposure;
      g.adj0[o + 1] = a.adj.contrast;
      g.adj0[o + 2] = a.adj.highlights;
      g.adj0[o + 3] = a.adj.shadows;
      g.adj1[o] = a.adj.saturation;
      g.adj1[o + 1] = a.adj.temp;

      const type = a.type === 'linear' ? 0 : a.type === 'radial' ? 1 : 2;
      g.meta[o] = type;
      g.meta[o + 1] = a.angle || 0;
      g.meta[o + 2] = a.feather == null ? 0.55 : a.feather;
      g.meta[o + 3] = Math.max(0, BLEND_MODES.indexOf(a.blend || 'normal'));

      const cLut = localCurveLut(a);
      g.meta2[o] = clamp(a.opacity / 100, 0, 1);
      g.meta2[o + 1] = a.invert ? 1 : 0;
      g.meta2[o + 2] = 0;
      g.meta2[o + 3] = cLut ? 1 : 0;

      if (type === 0) {
        g.geo0[o] = a.x1;
        g.geo0[o + 1] = a.y1;
        g.geo0[o + 2] = a.x2;
        g.geo0[o + 3] = a.y2;
      } else if (type === 1) {
        g.geo1[o] = a.cx;
        g.geo1[o + 1] = a.cy;
        g.geo1[o + 2] = a.rx ?? a.r ?? 0.3;
        g.geo1[o + 3] = a.ry ?? a.rx ?? a.r ?? 0.3;
      } else {
        g.meta2[o + 2] = brushRow;
        brushRow++;
      }

      for (let x = 0; x < 256; x++) {
        const vi = cLut ? cLut[x] : x / 255;
        const idx = (i * 256 + x) * 4;
        curveData[idx] = vi;
        curveData[idx + 1] = vi;
        curveData[idx + 2] = vi;
        curveData[idx + 3] = 1;
      }
    });

    gl.bindTexture(gl.TEXTURE_2D, gpu.texCurves);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 256, 8, 0, gl.RGBA, gl.FLOAT, curveData);

    // 笔刷蒙版图集
    if (brushRow > 0) {
      gl.bindTexture(gl.TEXTURE_2D, gpu.texBrush);
      let row = 0;
      for (const a of layers) {
        if (a.type !== 'brush') continue;
        const mask = getMaskArray(a);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, row * srcH, srcW, srcH, gl.RED, gl.UNSIGNED_BYTE,
          new Uint8Array(mask.buffer, mask.byteOffset, mask.length));
        row++;
      }
    }

    // 纹理槽
    const bind = (tex, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
    };
    bind(gpu.texSrc, 0);
    bind(gpu.texLut, 1);
    bind(gpu.texCurves, 2);
    bind(gpu.texBrush, 3);

    const u = gpu.uniforms;
    gl.uniform1i(u.uSrc, 0);
    gl.uniform1i(u.uLUT, 1);
    gl.uniform1i(u.uLayerCurves, 2);
    gl.uniform1i(u.uBrushAtlas, 3);
    gl.uniform2f(u.uSrcSize, srcW, srcH);
    gl.uniform1i(u.uLayerCount, layers.length);
    gl.uniform1i(u.uLinearSpace, state.space === 'linear' ? 1 : 0);
    gl.uniform1i(u.uUseLUT, state.enabled.levels || state.enabled.curves ? 1 : 0);

    const en = state.enabled;
    const wb = wbGains();
    const p = state.params;
    gl.uniform3f(u.uWB, wb.r, wb.g, wb.b);
    gl.uniform1f(u.uEv, en.exposure ? Math.pow(2, (p.exposure / 100) * 2) : 1);
    gl.uniform1f(u.uContrast, en.contrast ? p.contrast : 0);
    gl.uniform1f(u.uHi, en.highlights ? p.highlights : 0);
    gl.uniform1f(u.uSh, en.shadows ? p.shadows : 0);
    gl.uniform1f(u.uWh, en.whites ? p.whites : 0);
    gl.uniform1f(u.uBl, en.blacks ? p.blacks : 0);
    gl.uniform1f(u.uSat, en.color ? state.color.saturation : 0);
    gl.uniform1f(u.uVib, en.color ? state.color.vibrance : 0);

    gl.uniform4fv(u.uAdj0, g.adj0);
    gl.uniform4fv(u.uAdj1, g.adj1);
    gl.uniform4fv(u.uGeo0, g.geo0);
    gl.uniform4fv(u.uGeo1, g.geo1);
    gl.uniform4fv(u.uMeta, g.meta);
    gl.uniform4fv(u.uMeta2, g.meta2);

    gl.viewport(0, 0, srcW, srcH);
    gl.useProgram(gpu.program);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    procCtx.clearRect(0, 0, srcW, srcH);
    procCtx.drawImage(gpu.canvas, 0, 0);
    procImageData = procCtx.getImageData(0, 0, srcW, srcH);
    procHist = buildHist(procImageData.data);
    computeStats();
    gpu.used = true;
    return true;
  }

  /* ---------------- rendering ---------------- */

  function render() {
    if (frame) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = 0;
      processImage();
      drawView();
      drawHist();
      drawWeights();
      updateReadouts();
      updateProbe();
      if (state.tab === 'levels') drawLevels();
      if (state.tab === 'curve') drawCurve();
    });
  }

  function drawView() {
    const W = viewCanvas.width, H = viewCanvas.height;
    viewCtx.clearRect(0, 0, W, H);
    viewCtx.imageSmoothingQuality = 'high';

    const showBefore = state.view === 'before';
    const showAfter = state.view === 'after';
    const split = state.view === 'split';

    if (showBefore) {
      viewCtx.drawImage(srcCanvas, 0, 0, W, H);
    } else if (showAfter) {
      viewCtx.drawImage(procCanvas, 0, 0, W, H);
    } else {
      viewCtx.drawImage(procCanvas, 0, 0, W, H);
      const cut = Math.round(state.split * W);
      viewCtx.save();
      viewCtx.beginPath();
      viewCtx.rect(0, 0, cut, H);
      viewCtx.clip();
      viewCtx.drawImage(srcCanvas, 0, 0, W, H);
      viewCtx.restore();
    }

    if (split && state.tab !== 'local') {
      splitLine.style.display = 'block';
      const wr = wrap.getBoundingClientRect();
      const cr = viewCanvas.getBoundingClientRect();
      splitLine.style.left = `${cr.left - wr.left + wrap.scrollLeft + state.split * cr.width}px`;
      splitLine.style.top = `${cr.top - wr.top + wrap.scrollTop}px`;
      splitLine.style.height = `${cr.height}px`;
      splitLine.style.bottom = 'auto';
    } else {
      splitLine.style.display = 'none';
    }

    $('.before-tag').style.opacity = showAfter ? '0' : '1';
    $('.after-tag').style.opacity = showBefore ? '0' : '1';

    const autoRange = rangePreview && state.overlay === 'none';
    const overlayMode = autoRange ? 'range' : state.overlay;
    if (overlayMode !== 'none' && state.view !== 'before') {
      buildOverlay(overlayMode);
      viewCtx.save();
      if (state.view === 'split') {
        const cut = Math.round(state.split * W);
        viewCtx.beginPath();
        viewCtx.rect(cut, 0, W - cut, H);
        viewCtx.clip();
      }
      viewCtx.globalAlpha = overlayMode === 'clip' ? 0.92 : overlayMode === 'range' ? 1 : 0.78;
      viewCtx.drawImage(overlayCanvas, 0, 0, W, H);
      viewCtx.restore();
    }

    if (state.tab === 'local') drawLocalStage();
  }

  function drawLocalStage() {
    const sel = getSelectedLocal();
    if (!sel || !srcW || !localMaskImageData) return;
    const mask = getMaskArray(sel);
    const data = localMaskImageData.data;
    for (let p = 0; p < mask.length; p++) {
      let m = mask[p];
      if (sel.invert) m = 255 - m;
      const i4 = p * 4;
      data[i4] = 232;
      data[i4 + 1] = 86;
      data[i4 + 2] = 74;
      data[i4 + 3] = Math.round(m * 0.42);
    }
    localMaskCtx.putImageData(localMaskImageData, 0, 0);

    const W = viewCanvas.width;
    const H = viewCanvas.height;
    viewCtx.drawImage(localMaskCanvas, 0, 0, W, H);

    const handle = (x, y, label) => {
      viewCtx.beginPath();
      viewCtx.arc(x, y, 8, 0, Math.PI * 2);
      viewCtx.fillStyle = 'rgba(18, 30, 34, 0.92)';
      viewCtx.fill();
      viewCtx.lineWidth = 2;
      viewCtx.strokeStyle = '#f2f7f7';
      viewCtx.stroke();
      if (label) {
        viewCtx.fillStyle = '#f2f7f7';
        viewCtx.font = '10px -apple-system, sans-serif';
        viewCtx.textAlign = 'center';
        viewCtx.textBaseline = 'middle';
        viewCtx.fillText(label, x, y + 0.5);
        viewCtx.textAlign = 'left';
        viewCtx.textBaseline = 'alphabetic';
      }
    };

    viewCtx.save();
    viewCtx.lineWidth = 1.5;
    viewCtx.setLineDash([6, 5]);
    viewCtx.strokeStyle = 'rgba(242, 247, 247, 0.85)';

    if (sel.type === 'linear') {
      const ax = sel.x1 * W;
      const ay = sel.y1 * H;
      const bx = sel.x2 * W;
      const by = sel.y2 * H;
      viewCtx.beginPath();
      viewCtx.moveTo(ax, ay);
      viewCtx.lineTo(bx, by);
      viewCtx.stroke();
      viewCtx.setLineDash([]);
      handle(ax, ay, 'A');
      handle(bx, by, 'B');
      handle((ax + bx) / 2, (ay + by) / 2, '');
    } else if (sel.type === 'radial') {
      const minSide = Math.min(srcW, srcH);
      const rxPx = (sel.rx ?? sel.r ?? 0.3) * minSide;
      const ryPx = (sel.ry ?? sel.rx ?? sel.r ?? 0.3) * minSide;
      const k = W / srcW;
      const cx = sel.cx * W;
      const cy = sel.cy * H;
      const ang = sel.angle || 0;
      viewCtx.beginPath();
      viewCtx.ellipse(cx, cy, rxPx * k, ryPx * k, ang, 0, Math.PI * 2);
      viewCtx.stroke();
      viewCtx.setLineDash([]);
      handle(cx, cy, '');
      handle(cx + Math.cos(ang) * rxPx * k, cy + Math.sin(ang) * rxPx * k, '');
      handle(cx - Math.sin(ang) * ryPx * k, cy + Math.cos(ang) * ryPx * k, '');
    }

    viewCtx.restore();
  }

  function updateBrushCursor(e) {
    const cursor = $('#brushCursor');
    if (!cursor) return;
    const sel = getSelectedLocal();
    if (state.tab !== 'local' || !sel || sel.type !== 'brush' || !e) {
      cursor.hidden = true;
      return;
    }
    const rect = viewCanvas.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    const d = clamp(state.brush.size / 100, 0.02, 0.6) * Math.min(rect.width, rect.height);
    cursor.hidden = false;
    cursor.style.width = `${d}px`;
    cursor.style.height = `${d}px`;
    cursor.style.left = `${e.clientX - wrapRect.left + wrap.scrollLeft}px`;
    cursor.style.top = `${e.clientY - wrapRect.top + wrap.scrollTop}px`;
    cursor.classList.toggle('erase', !!state.brush.erase);
  }

  function canvasPoint(e) {
    const rect = viewCanvas.getBoundingClientRect();
    return {
      x: clamp01((e.clientX - rect.left) / rect.width),
      y: clamp01((e.clientY - rect.top) / rect.height),
      rect,
    };
  }

  function localHandleHit(sel, pt) {
    if (!sel) return null;
    const near = (nx, ny, r = 14) => {
      const dx = (pt.x - nx) * pt.rect.width;
      const dy = (pt.y - ny) * pt.rect.height;
      return Math.sqrt(dx * dx + dy * dy) <= r;
    };
    if (sel.type === 'linear') {
      if (near(sel.x1, sel.y1)) return 'a';
      if (near(sel.x2, sel.y2)) return 'b';
      if (near((sel.x1 + sel.x2) / 2, (sel.y1 + sel.y2) / 2)) return 'move';
    } else if (sel.type === 'radial') {
      const minSide = Math.min(srcW, srcH);
      const rxPx = (sel.rx ?? sel.r ?? 0.3) * minSide;
      const ryPx = (sel.ry ?? sel.rx ?? sel.r ?? 0.3) * minSide;
      const ang = sel.angle || 0;
      const exX = sel.cx + (Math.cos(ang) * rxPx) / srcW;
      const exY = sel.cy + (Math.sin(ang) * rxPx) / srcH;
      const eyX = sel.cx - (Math.sin(ang) * ryPx) / srcW;
      const eyY = sel.cy + (Math.cos(ang) * ryPx) / srcH;
      if (near(exX, exY)) return 'edgex';
      if (near(eyX, eyY)) return 'edgey';
      if (near(sel.cx, sel.cy)) return 'center';
    }
    return null;
  }

  function buildOverlay(mode) {
    const out = overlayImageData.data;
    const data = procImageData.data;

    for (let i = 0, p = 0; i < srcLum.length; i++, p += 4) {
      const y = srcLumSoft[i] / 255;
      let r = 0, g = 0, b = 0, a = 0;

      if (mode === 'zones') {
        if (y < 0.22) { r = 74; g = 127; b = 208; }
        else if (y < 0.5) { r = 79; g = 168; b = 138; }
        else if (y < 0.78) { r = 201; g = 178; b = 95; }
        else { r = 217; g = 122; b = 74; }
        a = 120;
      } else if (mode === 'weight') {
        const w = WEIGHT[activeToneControl().key](y);
        r = 230; g = 178; b = 115;
        a = Math.round(16 + w * 190);
      } else if (mode === 'range') {
        // 自动范围预览：压暗“不受影响”的区域，受影响处保持原样
        const w = WEIGHT[activeToneControl().key](y);
        r = 8; g = 13; b = 17;
        a = Math.round((1 - w) * 168);
      } else if (mode === 'clip') {
        const hi = data[p] >= 254 && data[p + 1] >= 254 && data[p + 2] >= 254;
        const lo = data[p] <= 1 && data[p + 1] <= 1 && data[p + 2] <= 1;
        if (hi) { r = 255; g = 70; b = 60; a = 190; }
        else if (lo) { r = 70; g = 120; b = 255; a = 190; }
      }

      out[p] = r;
      out[p + 1] = g;
      out[p + 2] = b;
      out[p + 3] = a;
    }

    overlayCtx.putImageData(overlayImageData, 0, 0);
  }

  function resizeChart(canvas, cssHeight) {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, canvas.clientWidth);
    const h = cssHeight || Math.max(1, canvas.clientHeight);
    const bw = Math.round(w * dpr);
    const bh = Math.round(h * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function smooth(arr) {
    const out = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const a = arr[Math.max(0, i - 1)];
      const b = arr[i];
      const c = arr[Math.min(255, i + 1)];
      out[i] = (a + 2 * b + c) / 4;
    }
    return out;
  }

  function drawHist() {
    const { ctx, w, h } = resizeChart(histCanvas);
    ctx.clearRect(0, 0, w, h);

    const bg = ctx.createLinearGradient(0, 0, w, 0);
    bg.addColorStop(0, 'rgba(12, 22, 26, 0.92)');
    bg.addColorStop(0.55, 'rgba(58, 74, 78, 0.55)');
    bg.addColorStop(1, 'rgba(214, 226, 227, 0.16)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const x = Math.round((w * i) / 4) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 6);
      ctx.lineTo(x, h - 6);
      ctx.stroke();
    }

    const proc = smooth(procHist.lum);
    const orig = smooth(origHist.lum);
    let max = 0;
    for (let i = 1; i < 255; i++) {
      max = Math.max(max, proc[i], state.showOrigHist ? orig[i] : 0);
    }
    max = max || 1;
    const scale = (v) => Math.sqrt(v / max);
    const xAt = (i) => (i / 255) * w;
    const yAt = (v) => h - 6 - scale(v) * (h - 16);

    const path = (arr) => {
      ctx.beginPath();
      ctx.moveTo(xAt(0), yAt(arr[0]));
      for (let i = 1; i < 256; i++) {
        const x = xAt(i);
        const y = yAt(arr[i]);
        const px = xAt(i - 1);
        const py = yAt(arr[i - 1]);
        ctx.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
      }
      ctx.lineTo(xAt(255), yAt(arr[255]));
    };

    if (rangePreview) {
      const info = activeWeightRange();
      const x1 = xAt(info.lo);
      const x2 = xAt(info.hi);
      ctx.fillStyle = 'rgba(230, 178, 115, 0.18)';
      ctx.fillRect(x1, 6, Math.max(1, x2 - x1), h - 12);
      ctx.strokeStyle = 'rgba(230, 178, 115, 0.7)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x1 + 0.5, 6.5, Math.max(1, x2 - x1) - 1, h - 13);
    }

    if (state.showOrigHist) {
      path(orig);
      ctx.strokeStyle = 'rgba(214, 228, 230, 0.5)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    path(proc);
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    const fill = ctx.createLinearGradient(0, 0, 0, h);
    fill.addColorStop(0, 'rgba(238, 245, 245, 0.62)');
    fill.addColorStop(1, 'rgba(238, 245, 245, 0.05)');
    ctx.fillStyle = fill;
    ctx.fill();

    path(proc);
    ctx.strokeStyle = '#f2f8f8';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.fillStyle = 'rgba(220, 235, 236, 0.55)';
    ctx.font = '10px -apple-system, sans-serif';
    ctx.fillText('暗', 8, h - 8);
    ctx.textAlign = 'right';
    ctx.fillText('亮', w - 8, h - 8);
    ctx.textAlign = 'left';
  }

  function drawWeights() {
    const { ctx, w, h } = resizeChart(weightsCanvas);
    ctx.clearRect(0, 0, w, h);

    const bg = ctx.createLinearGradient(0, 0, w, 0);
    bg.addColorStop(0, 'rgba(13, 15, 17, 0.98)');
    bg.addColorStop(1, 'rgba(216, 166, 74, 0.07)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const plotH = h - 20;
    const base = h - 10;

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    for (let i = 0; i < 4; i++) {
      const x = Math.round((w * i) / 3) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 4);
      ctx.lineTo(x, base);
      ctx.stroke();
    }

    const activeKey = activeToneControl().key;
    const sample = (fn) => {
      const pts = [];
      for (let i = 0; i <= 128; i++) {
        const t = i / 128;
        pts.push([t * w, base - fn(t) * plotH]);
      }
      return pts;
    };

    for (const c of CONTROLS) {
      if (c.key === activeKey) continue;
      const pts = sample(WEIGHT[c.key]);
      ctx.beginPath();
      pts.forEach(([x, y], idx) => (idx ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.strokeStyle = WEIGHT_COLOR[c.key] + '55';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    const control = activeToneControl();
    const pts = sample(WEIGHT[control.key]);
    ctx.beginPath();
    pts.forEach(([x, y], idx) => (idx ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.lineTo(w, base);
    ctx.lineTo(0, base);
    ctx.closePath();
    const g = ctx.createLinearGradient(0, 0, 0, base);
    g.addColorStop(0, 'rgba(216, 166, 74, 0.16)');
    g.addColorStop(1, 'rgba(216, 166, 74, 0.01)');
    ctx.fillStyle = g;
    ctx.fill();

    ctx.beginPath();
    pts.forEach(([x, y], idx) => (idx ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.strokeStyle = WEIGHT_COLOR[activeKey];
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.fillStyle = 'rgba(220, 235, 236, 0.6)';
    ctx.font = '10px -apple-system, sans-serif';
    ctx.fillText('暗部 0', 6, h - 2);
    ctx.textAlign = 'right';
    ctx.fillText('最亮 1', w - 6, h - 2);
    ctx.textAlign = 'left';

    const info = activeWeightRange();
    const previewing = rangePreview && state.overlay === 'none' && state.view !== 'before';
    $('#weightHint').textContent = previewing
      ? `${info.label} · 影响亮度 ${rangeText(info)} · 画面已标出范围`
      : `${info.label} · 影响亮度 ${rangeText(info)}`;
  }

  /* ---------------- curve editor ---------------- */

  let curveDrag = { index: -1, dirty: false };
  let curveAddedAt = 0;
  const CPAD = 10;

  function curveCoords(e) {
    const rect = curveCanvas.getBoundingClientRect();
    const w = Math.max(1, rect.width - CPAD * 2);
    const h = Math.max(1, rect.height - CPAD * 2);
    return {
      x: clamp01((e.clientX - rect.left - CPAD) / w),
      y: clamp01(1 - (e.clientY - rect.top - CPAD) / h),
    };
  }

  function findCurvePoint(pts, x, y, radiusPx) {
    const rect = curveCanvas.getBoundingClientRect();
    const rx = radiusPx / Math.max(1, rect.width - CPAD * 2);
    const ry = radiusPx / Math.max(1, rect.height - CPAD * 2);
    let best = -1;
    let bestD = Infinity;
    pts.forEach((p, i) => {
      const dx = Math.abs(p[0] - x) / Math.max(rx, 1e-6);
      const dy = Math.abs(p[1] - y) / Math.max(ry, 1e-6);
      const d = dx * dx + dy * dy;
      if (d < 1 && d < bestD) { bestD = d; best = i; }
    });
    return best;
  }

  function drawCurve() {
    if (!curveCanvas || !curveCanvas.clientWidth) return;
    const { ctx, w, h } = resizeChart(curveCanvas, 230);
    ctx.clearRect(0, 0, w, h);

    ctx.fillStyle = 'rgba(14, 24, 28, 0.9)';
    ctx.fillRect(0, 0, w, h);

    const pad = CPAD;
    const plotW = w - pad * 2;
    const plotH = h - pad * 2;
    const X = (v) => pad + v * plotW;
    const Y = (v) => h - pad - v * plotH;

    const ch = state.curveChannel;
    const hist = origHist ? origHist[ch === 'rgb' ? 'lum' : ch] : null;
    if (hist) {
      let max = 0;
      for (let i = 1; i < 255; i++) max = Math.max(max, hist[i]);
      max = max || 1;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      const bw = Math.max(1, plotW / 256);
      for (let i = 0; i < 256; i++) {
        const bh = Math.sqrt(hist[i] / max) * plotH;
        ctx.fillRect(X(i / 255), Y(0) - bh, bw, bh);
      }
    }

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const gx = Math.round(X(i / 4)) + 0.5;
      const gy = Math.round(Y(i / 4)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(gx, pad);
      ctx.lineTo(gx, h - pad);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(pad, gy);
      ctx.lineTo(w - pad, gy);
      ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.strokeRect(pad + 0.5, pad + 0.5, plotW - 1, plotH - 1);

    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.beginPath();
    ctx.moveTo(X(0), Y(0));
    ctx.lineTo(X(1), Y(1));
    ctx.stroke();
    ctx.setLineDash([]);

    const lut = curveLUT(state.curves[ch]);
    ctx.beginPath();
    for (let i = 0; i < 256; i++) {
      const x = X(i / 255);
      const y = Y(lut[i]);
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.strokeStyle = CURVE_COLORS[ch];
    ctx.lineWidth = 1.6;
    ctx.stroke();

    const pts = state.curves[ch];
    pts.forEach((p, i) => {
      const x = X(p[0]);
      const y = Y(p[1]);
      const active = curveDrag.index === i;
      ctx.beginPath();
      ctx.arc(x, y, active ? 5.5 : 4.2, 0, Math.PI * 2);
      ctx.fillStyle = active ? CURVE_COLORS[ch] : 'rgba(18, 30, 34, 0.95)';
      ctx.fill();
      ctx.strokeStyle = CURVE_COLORS[ch];
      ctx.lineWidth = 1.4;
      ctx.stroke();
    });

    ctx.fillStyle = 'rgba(220, 235, 236, 0.5)';
    ctx.font = '10px -apple-system, sans-serif';
    ctx.fillText('0', pad + 2, h - 2);
    ctx.textAlign = 'right';
    ctx.fillText('255', w - pad - 2, h - 2);
    ctx.textAlign = 'left';
  }

  function curveInitEvents() {
    if (!curveCanvas) return;

    curveCanvas.addEventListener('pointerdown', (e) => {
      if (!srcW) return;
      const { x, y } = curveCoords(e);
      const pts = state.curves[state.curveChannel];
      let idx = findCurvePoint(pts, x, y, 11);
      if (idx < 0) {
        if (e.detail > 1) return;
        const np = [x, y];
        pts.push(np);
        pts.sort((a, b) => a[0] - b[0]);
        idx = pts.indexOf(np);
        curveAddedAt = performance.now();
        curveDrag.dirty = true;
      }
      curveDrag.index = idx;
      curveCanvas.setPointerCapture(e.pointerId);
      drawCurve();
      render();
      e.preventDefault();
    });

    curveCanvas.addEventListener('pointermove', (e) => {
      if (curveDrag.index < 0) return;
      const pts = state.curves[state.curveChannel];
      const p = pts[curveDrag.index];
      if (!p) return;
      const { x, y } = curveCoords(e);
      const prev = pts[curveDrag.index - 1];
      const next = pts[curveDrag.index + 1];
      let nx;
      if (!prev) nx = 0;
      else if (!next) nx = 1;
      else nx = clamp(x, prev[0] + 0.01, next[0] - 0.01);
      p[0] = nx;
      p[1] = y;
      curveDrag.dirty = true;
      const readout = $('#curveReadout');
      if (readout) readout.textContent = `输入 ${Math.round(nx * 255)} → 输出 ${Math.round(y * 255)}`;
      drawCurve();
      noteInteractiveGpu();
      render();
    });

    const endDrag = () => {
      if (curveDrag.index >= 0 && curveDrag.dirty) {
        pushHistory('曲线');
        curveDrag.dirty = false;
      }
      curveDrag.index = -1;
      drawCurve();
    };
    curveCanvas.addEventListener('pointerup', endDrag);
    curveCanvas.addEventListener('pointercancel', endDrag);

    curveCanvas.addEventListener('dblclick', (e) => {
      if (!srcW) return;
      if (performance.now() - curveAddedAt < 600) return;
      const { x, y } = curveCoords(e);
      const pts = state.curves[state.curveChannel];
      const idx = findCurvePoint(pts, x, y, 12);
      if (idx > 0 && idx < pts.length - 1) {
        pts.splice(idx, 1);
        drawCurve();
        render();
        pushHistory('曲线');
      }
    });
  }

  /* ---------------- levels editor ---------------- */

  let levelsDrag = null;
  let levelsDirty = false;
  const LPAD = 12;

  function levelsHandles(w) {
    const L = state.levels;
    const p = Math.pow(0.5, 1 / clamp(L.gamma, 0.1, 9.99));
    const plotW = Math.max(1, w - LPAD * 2);
    const xOf = (v) => LPAD + (clamp(v, 0, 255) / 255) * plotW;
    return {
      blackX: xOf(L.inBlack),
      whiteX: xOf(L.inWhite),
      grayX: xOf(L.inBlack + (L.inWhite - L.inBlack) * p),
      plotW,
    };
  }

  function drawLevels() {
    if (!levelsCanvas || !levelsCanvas.clientWidth) return;
    const { ctx, w, h } = resizeChart(levelsCanvas, 130);
    ctx.clearRect(0, 0, w, h);

    ctx.fillStyle = 'rgba(14, 24, 28, 0.9)';
    ctx.fillRect(0, 0, w, h);

    const histTop = 6;
    const histH = 62;
    const { blackX, whiteX, grayX, plotW } = levelsHandles(w);

    if (origHist) {
      const hist = smooth(origHist.lum);
      let max = 0;
      for (let i = 1; i < 255; i++) max = Math.max(max, hist[i]);
      max = max || 1;
      ctx.fillStyle = 'rgba(232, 240, 241, 0.5)';
      const bw = Math.max(1, plotW / 256);
      for (let i = 0; i < 256; i++) {
        const bh = Math.sqrt(hist[i] / max) * histH;
        ctx.fillRect(LPAD + (i / 255) * plotW, histTop + histH - bh, bw, bh);
      }
    }

    // 输入区间遮罩
    ctx.fillStyle = 'rgba(8, 14, 16, 0.55)';
    ctx.fillRect(LPAD, histTop, blackX - LPAD, histH);
    ctx.fillRect(whiteX, histTop, LPAD + plotW - whiteX, histH);

    ctx.strokeStyle = 'rgba(230, 178, 115, 0.75)';
    ctx.lineWidth = 1;
    [blackX, whiteX].forEach((x) => {
      ctx.beginPath();
      ctx.moveTo(x + 0.5, histTop);
      ctx.lineTo(x + 0.5, histTop + histH);
      ctx.stroke();
    });
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.beginPath();
    ctx.moveTo(grayX + 0.5, histTop);
    ctx.lineTo(grayX + 0.5, histTop + histH);
    ctx.stroke();

    // 渐变条
    const barY = 78;
    const barH = 16;
    const grad = ctx.createLinearGradient(LPAD, 0, LPAD + plotW, 0);
    grad.addColorStop(0, '#05080a');
    grad.addColorStop(1, '#f2f7f7');
    ctx.fillStyle = grad;
    ctx.fillRect(LPAD, barY, plotW, barH);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.strokeRect(LPAD + 0.5, barY + 0.5, plotW - 1, barH - 1);

    // 三角手柄
    const tri = (x, color, filled) => {
      ctx.beginPath();
      ctx.moveTo(x, barY + barH + 2);
      ctx.lineTo(x - 6, barY + barH + 14);
      ctx.lineTo(x + 6, barY + barH + 14);
      ctx.closePath();
      ctx.fillStyle = filled ? color : 'rgba(18, 30, 34, 0.9)';
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    };
    tri(blackX, '#e6b273', levelsDrag === 'black');
    tri(grayX, '#e8eef0', levelsDrag === 'gray');
    tri(whiteX, '#e6b273', levelsDrag === 'white');
  }

  function levelsInitEvents() {
    if (!levelsCanvas) return;

    const pickHandle = (x) => {
      const { blackX, whiteX, grayX } = levelsHandles(levelsCanvas.getBoundingClientRect().width);
      const cands = [['black', blackX], ['gray', grayX], ['white', whiteX]];
      let best = null;
      let bestD = 14;
      for (const [name, hx] of cands) {
        const d = Math.abs(hx - x);
        if (d < bestD) { bestD = d; best = name; }
      }
      return best;
    };

    levelsCanvas.addEventListener('pointerdown', (e) => {
      if (!srcW) return;
      const rect = levelsCanvas.getBoundingClientRect();
      levelsDrag = pickHandle(e.clientX - rect.left);
      if (!levelsDrag) return;
      levelsCanvas.setPointerCapture(e.pointerId);
      drawLevels();
      e.preventDefault();
    });

    levelsCanvas.addEventListener('pointermove', (e) => {
      if (!levelsDrag) return;
      const rect = levelsCanvas.getBoundingClientRect();
      const plotW = Math.max(1, rect.width - LPAD * 2);
      const x = clamp(e.clientX - rect.left, LPAD, LPAD + plotW);
      const v = Math.round(((x - LPAD) / plotW) * 255);
      const L = state.levels;
      if (levelsDrag === 'black') {
        L.inBlack = clamp(v, 0, L.inWhite - 1);
      } else if (levelsDrag === 'white') {
        L.inWhite = clamp(v, L.inBlack + 1, 255);
      } else {
        const p = clamp(v - L.inBlack, 1, L.inWhite - L.inBlack - 1) / (L.inWhite - L.inBlack);
        L.gamma = clamp(Math.log(0.5) / Math.log(clamp(p, 0.02, 0.98)), 0.1, 9.99);
      }
      levelsDirty = true;
      syncLevelsUI();
      noteInteractiveGpu();
      render();
    });

    const endDrag = () => {
      if (levelsDrag && levelsDirty) {
        pushHistory('色阶');
        levelsDirty = false;
      }
      levelsDrag = null;
      drawLevels();
    };
    levelsCanvas.addEventListener('pointerup', endDrag);
    levelsCanvas.addEventListener('pointercancel', endDrag);

    $('#outBlack').addEventListener('input', (e) => {
      state.levels.outBlack = clamp(Math.round(Number(e.target.value) || 0), 0, 255);
      noteInteractiveGpu();
      render();
    });
    $('#outWhite').addEventListener('input', (e) => {
      state.levels.outWhite = clamp(Math.round(Number(e.target.value) || 0), 0, 255);
      noteInteractiveGpu();
      render();
    });
    $('#outBlack').addEventListener('change', () => pushHistory('色阶'));
    $('#outWhite').addEventListener('change', () => pushHistory('色阶'));

    $('#resetLevelsBtn').addEventListener('click', () => {
      state.levels = { ...DEFAULT_LEVELS };
      syncLevelsUI();
      render();
      pushHistory('复位色阶');
    });
  }

  /* ---------------- local UI ---------------- */

  function buildLocalSliders() {
    const host = $('#localSliders');
    host.innerHTML = '';
    for (const c of LOCAL_CONTROLS) {
      makeSliderRow(host, {
        key: `local-${c.key}`,
        label: c.label,
        value: 0,
        onInput: (v) => {
          const a = getSelectedLocal();
          if (a) a.adj[c.key] = v;
        },
        onChange: () => {
          if (getSelectedLocal()) pushHistory('局部影调');
        },
      });
    }
  }

  function selectLocal(id) {
    state.selectedLocal = id;
    syncLocalUI();
    if (state.tab === 'local') drawView();
  }

  function blendLabel(mode) {
    return BLEND_LABELS[mode] || '正常';
  }

  function renderLayerList() {
    const list = $('#localList');
    if (!list) return;
    list.innerHTML = '';
    const groupMap = new Map(state.groups.map((g) => [g.id, g]));
    const renderedGroups = new Set();

    const makeLayerRow = (a, g) => {
      const row = document.createElement('button');
      row.type = 'button';
      const groupHidden = g && g.visible === false;
      row.className = 'layer-item'
        + (a.id === state.selectedLocal ? ' on' : '')
        + (a.visible === false || groupHidden ? ' muted' : '')
        + (g ? ' in-group' : '');
      const typeLabel = a.type === 'linear' ? '线性' : a.type === 'radial' ? '径向' : '画笔';
      row.innerHTML = `<span class="layer-name">${escapeHTML(a.name)}</span><i>${typeLabel}</i><em>${blendLabel(a.blend)}</em>`;
      row.addEventListener('click', () => selectLocal(a.id));
      return row;
    };

    const makeGroupHead = (g) => {
      const wrapEl = document.createElement('div');
      wrapEl.className = 'layer-group layer-group-head';
      const head = document.createElement('div');
      head.className = 'group-head';
      head.innerHTML = `
        <button class="group-collapse" type="button" title="折叠/展开">${g.collapsed ? '▸' : '▾'}</button>
        <span class="group-name">${escapeHTML(g.name)}</span>
        <button class="group-eye ${g.visible ? 'on' : ''}" type="button" title="显示/隐藏组">●</button>
        <button class="group-del" type="button" title="解散组">✕</button>`;
      head.querySelector('.group-collapse').addEventListener('click', (e) => {
        e.stopPropagation();
        g.collapsed = !g.collapsed;
        syncLocalUI();
      });
      head.querySelector('.group-eye').addEventListener('click', (e) => {
        e.stopPropagation();
        g.visible = !g.visible;
        syncLocalUI();
        render();
        pushHistory(g.visible ? '显示组' : '隐藏组');
      });
      head.querySelector('.group-del').addEventListener('click', (e) => {
        e.stopPropagation();
        state.groups = state.groups.filter((x) => x.id !== g.id);
        for (const m of state.locals) if (m.groupId === g.id) m.groupId = null;
        syncLocalUI();
        render();
        pushHistory('解散组');
      });
      wrapEl.appendChild(head);
      return wrapEl;
    };

    // 按 canvas 层级顺序平铺；组头插在该组第一层之前，成员留在原位
    for (const a of state.locals) {
      const g = a.groupId != null ? groupMap.get(a.groupId) : null;
      if (g && !renderedGroups.has(g.id)) {
        list.appendChild(makeGroupHead(g));
        renderedGroups.add(g.id);
      }
      if (g && g.collapsed) continue;
      list.appendChild(makeLayerRow(a, g));
    }
    // 空组排在最下面
    for (const g of state.groups) {
      if (!renderedGroups.has(g.id)) list.appendChild(makeGroupHead(g));
    }
  }

  function syncLocalUI() {
    const list = $('#localList');
    if (!list) return;
    renderLayerList();

    const sel = getSelectedLocal();
    const empty = $('#localEmpty');
    const controls = $('#localControls');
    const tip = $('.local-tip');
    if (tip) tip.hidden = state.locals.length === 0;
    if (empty) empty.hidden = !!sel;
    if (controls) controls.hidden = !sel;
    if (!sel || sel.type !== 'brush') {
      const cursor = $('#brushCursor');
      if (cursor) cursor.hidden = true;
    }
    if (!sel) return;

    $('#localName').textContent = sel.name;
    $('#localInvert').checked = !!sel.invert;
    $('#localVisible').checked = sel.visible !== false;
    $('#localBlend').value = sel.blend || 'normal';
    const gsel = $('#localGroupSelect');
    if (gsel) {
      gsel.innerHTML = '';
      const none = document.createElement('option');
      none.value = '';
      none.textContent = '无';
      gsel.appendChild(none);
      for (const g of state.groups) {
        const opt = document.createElement('option');
        opt.value = String(g.id);
        opt.textContent = g.name;
        gsel.appendChild(opt);
      }
      gsel.value = sel.groupId == null ? '' : String(sel.groupId);
    }
    $('#localOpacity').value = sel.opacity;
    $('#localOpacityOut').textContent = sel.opacity;

    const idx = state.locals.indexOf(sel);
    $('#layerUpBtn').disabled = idx <= 0;
    $('#layerDownBtn').disabled = idx < 0 || idx >= state.locals.length - 1;

    for (const c of LOCAL_CONTROLS) {
      const row = $(`#localSliders .slider-row[data-key="local-${c.key}"]`);
      if (!row) continue;
      const v = sel.adj[c.key] || 0;
      row.querySelector('input').value = v;
      row.querySelector('output').textContent = v;
      row.classList.toggle('changed', v !== 0);
    }

    const isRadial = sel.type === 'radial';
    const isBrush = sel.type === 'brush';
    $('#radialRow').hidden = !isRadial;
    $('#radialAngleRow').hidden = !isRadial;
    $('#brushSizeRow').hidden = !isBrush;
    $('#brushHardnessRow').hidden = !isBrush;
    $('#brushEraseWrap').hidden = !isBrush;
    $('#clearBrushBtn').hidden = !isBrush;

    if (isRadial) {
      const f = Math.round(clamp(sel.feather ?? 0.55, 0, 1) * 100);
      $('#localFeather').value = f;
      $('#localFeatherOut').textContent = f;
      const deg = Math.round((((sel.angle || 0) * 180) / Math.PI) % 360);
      const shown = deg > 180 ? deg - 360 : deg < -180 ? deg + 360 : deg;
      $('#localAngle').value = shown;
      $('#localAngleOut').textContent = shown;
    }
    $('#brushSize').value = state.brush.size;
    $('#brushSizeOut').textContent = state.brush.size;
    $('#brushHardness').value = state.brush.hardness;
    $('#brushHardnessOut').textContent = state.brush.hardness;
    $('#brushErase').checked = !!state.brush.erase;

    const lc = $('#localCurve');
    if (lc) {
      lc.hidden = !state.localCurveOpen;
      const btn = $('#localCurveToggle');
      if (btn) btn.textContent = state.localCurveOpen ? '收起' : '展开';
      if (state.localCurveOpen) drawLocalCurve();
    }
  }

  function addLocal(type) {
    const item = createLocal(type);
    state.locals.push(item);
    state.selectedLocal = item.id;
    state.tab = 'local';
    setTab('local');
    syncLocalUI();
    render();
    pushHistory('新建局部');
  }

  function assignLayerToGroup(layerId, groupId) {
    const a = state.locals.find((x) => x.id === layerId);
    if (!a) return;
    const gid = groupId != null && state.groups.some((g) => g.id === groupId) ? groupId : null;
    if (a.groupId === gid) return;
    // 组只做组织与整组显隐，不改 layers 数组顺序（数组顺序就是渲染层级）
    a.groupId = gid;
    syncLocalUI();
    render();
    pushHistory('图层分组');
  }

  function createGroup() {
    const id = ++state.groupSeq;
    state.groups.push({ id, name: `组 ${id}`, visible: true, collapsed: false });
    const sel = getSelectedLocal();
    if (sel && sel.groupId == null) {
      assignLayerToGroup(sel.id, id);
    } else {
      syncLocalUI();
      pushHistory('新建组');
    }
  }

  function deleteSelectedLocal() {
    const sel = getSelectedLocal();
    if (!sel) return;
    state.locals = state.locals.filter((a) => a.id !== sel.id);
    state.selectedLocal = state.locals.length ? state.locals[0].id : null;
    resetLocalCaches();
    syncLocalUI();
    render();
    pushHistory('删除局部');
  }

  function moveLocalLayer(delta) {
    const sel = getSelectedLocal();
    if (!sel) return;
    const i = state.locals.indexOf(sel);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= state.locals.length) return;
    state.locals.splice(i, 1);
    state.locals.splice(j, 0, sel);
    syncLocalUI();
    render();
    pushHistory('图层顺序');
  }

  function localInitEvents() {
    $('#addLinearBtn').addEventListener('click', () => addLocal('linear'));
    $('#addRadialBtn').addEventListener('click', () => addLocal('radial'));
    $('#addBrushBtn').addEventListener('click', () => addLocal('brush'));
    $('#addGroupBtn').addEventListener('click', createGroup);
    $('#deleteLocalBtn').addEventListener('click', deleteSelectedLocal);
    $('#layerUpBtn').addEventListener('click', () => moveLocalLayer(-1));
    $('#layerDownBtn').addEventListener('click', () => moveLocalLayer(1));

    $('#localGroupSelect').addEventListener('change', (e) => {
      const a = getSelectedLocal();
      if (!a) return;
      const gid = e.target.value === '' ? null : Number(e.target.value);
      assignLayerToGroup(a.id, gid);
    });

    $('#localCurveToggle').addEventListener('click', () => {
      state.localCurveOpen = !state.localCurveOpen;
      syncLocalUI();
    });
    $('#resetLocalCurveBtn').addEventListener('click', () => {
      const a = getSelectedLocal();
      if (!a) return;
      a.curve = curvePoints();
      drawLocalCurve();
      render();
      pushHistory('复位局部曲线');
    });

    $('#localVisible').addEventListener('change', (e) => {
      const a = getSelectedLocal();
      if (!a) return;
      a.visible = e.target.checked;
      syncLocalUI();
      render();
      pushHistory(a.visible ? '显示图层' : '隐藏图层');
    });

    $('#localBlend').addEventListener('change', (e) => {
      const a = getSelectedLocal();
      if (!a || !BLEND_MODES.includes(e.target.value)) return;
      a.blend = e.target.value;
      render();
      pushHistory('混合模式');
    });

    $('#localAngle').addEventListener('input', (e) => {
      const a = getSelectedLocal();
      if (!a || a.type !== 'radial') return;
      a.angle = (clamp(Number(e.target.value) || 0, -180, 180) * Math.PI) / 180;
      const out = $('#localAngleOut');
      if (out) out.textContent = e.target.value;
      invalidateMask(a.id);
      render();
    });
    $('#localAngle').addEventListener('change', () => pushHistory('局部旋转'));

    $('#localInvert').addEventListener('change', (e) => {
      const a = getSelectedLocal();
      if (!a) return;
      a.invert = e.target.checked;
      render();
      pushHistory('局部反相');
    });

    $('#localOpacity').addEventListener('input', (e) => {
      const a = getSelectedLocal();
      if (!a) return;
      a.opacity = clamp(Math.round(Number(e.target.value) || 0), 0, 100);
      $('#localOpacityOut').textContent = a.opacity;
      render();
    });
    $('#localOpacity').addEventListener('change', () => pushHistory('局部不透明度'));

    $('#localFeather').addEventListener('input', (e) => {
      const a = getSelectedLocal();
      if (!a) return;
      a.feather = clamp(Number(e.target.value) / 100, 0, 1);
      $('#localFeatherOut').textContent = Math.round(a.feather * 100);
      invalidateMask(a.id);
      render();
    });
    $('#localFeather').addEventListener('change', () => pushHistory('局部羽化'));

    $('#brushSize').addEventListener('input', (e) => {
      state.brush.size = clamp(Math.round(Number(e.target.value) || 2), 2, 40);
      $('#brushSizeOut').textContent = state.brush.size;
    });
    $('#brushHardness').addEventListener('input', (e) => {
      state.brush.hardness = clamp(Math.round(Number(e.target.value) || 0), 0, 100);
      $('#brushHardnessOut').textContent = state.brush.hardness;
    });
    $('#brushErase').addEventListener('change', (e) => {
      state.brush.erase = e.target.checked;
    });

    $('#clearBrushBtn').addEventListener('click', () => {
      const a = getSelectedLocal();
      if (!a || a.type !== 'brush') return;
      a.strokes = [];
      resetLocalCaches();
      render();
      pushHistory('清空笔迹');
    });
  }

  /* ---------------- local curve ---------------- */

  let localCurveDrag = { index: -1, dirty: false };
  let localCurveAddedAt = 0;
  const LCPAD = 8;

  function localCurveCoords(e) {
    const c = $('#localCurve');
    const rect = c.getBoundingClientRect();
    const w = Math.max(1, rect.width - LCPAD * 2);
    const h = Math.max(1, rect.height - LCPAD * 2);
    return {
      x: clamp01((e.clientX - rect.left - LCPAD) / w),
      y: clamp01(1 - (e.clientY - rect.top - LCPAD) / h),
    };
  }

  function findLocalCurvePoint(pts, x, y, radiusPx) {
    const c = $('#localCurve');
    const rect = c.getBoundingClientRect();
    const rx = radiusPx / Math.max(1, rect.width - LCPAD * 2);
    const ry = radiusPx / Math.max(1, rect.height - LCPAD * 2);
    let best = -1;
    let bestD = Infinity;
    pts.forEach((p, i) => {
      const d = Math.pow((p[0] - x) / Math.max(rx, 1e-6), 2) + Math.pow((p[1] - y) / Math.max(ry, 1e-6), 2);
      if (d < 1 && d < bestD) { bestD = d; best = i; }
    });
    return best;
  }

  function drawLocalCurve() {
    const c = $('#localCurve');
    if (!c || c.hidden || !c.clientWidth) return;
    const a = getSelectedLocal();
    if (!a) return;
    const { ctx, w, h } = resizeChart(c, 180);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(14, 24, 28, 0.9)';
    ctx.fillRect(0, 0, w, h);

    const X = (v) => LCPAD + v * (w - LCPAD * 2);
    const Y = (v) => h - LCPAD - v * (h - LCPAD * 2);

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const gx = Math.round(X(i / 4)) + 0.5;
      const gy = Math.round(Y(i / 4)) + 0.5;
      ctx.beginPath(); ctx.moveTo(gx, LCPAD); ctx.lineTo(gx, h - LCPAD); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(LCPAD, gy); ctx.lineTo(w - LCPAD, gy); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.strokeRect(LCPAD + 0.5, LCPAD + 0.5, w - LCPAD * 2 - 1, h - LCPAD * 2 - 1);

    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.beginPath();
    ctx.moveTo(X(0), Y(0));
    ctx.lineTo(X(1), Y(1));
    ctx.stroke();
    ctx.setLineDash([]);

    const lut = curveLUT(a.curve);
    ctx.beginPath();
    for (let i = 0; i < 256; i++) {
      const x = X(i / 255);
      const y = Y(lut[i]);
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.strokeStyle = '#e6b273';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    a.curve.forEach((p, i) => {
      const x = X(p[0]);
      const y = Y(p[1]);
      ctx.beginPath();
      ctx.arc(x, y, localCurveDrag.index === i ? 5.5 : 4.2, 0, Math.PI * 2);
      ctx.fillStyle = localCurveDrag.index === i ? '#e6b273' : 'rgba(18, 30, 34, 0.95)';
      ctx.fill();
      ctx.strokeStyle = '#e6b273';
      ctx.lineWidth = 1.4;
      ctx.stroke();
    });
  }

  function localCurveInit() {
    const c = $('#localCurve');
    if (!c) return;

    c.addEventListener('pointerdown', (e) => {
      const a = getSelectedLocal();
      if (!a) return;
      const { x, y } = localCurveCoords(e);
      let idx = findLocalCurvePoint(a.curve, x, y, 11);
      if (idx < 0) {
        if (e.detail > 1) return;
        const np = [x, y];
        a.curve.push(np);
        a.curve.sort((m, n) => m[0] - n[0]);
        idx = a.curve.indexOf(np);
        localCurveAddedAt = performance.now();
        localCurveDrag.dirty = true;
      }
      localCurveDrag.index = idx;
      c.setPointerCapture(e.pointerId);
      drawLocalCurve();
      render();
      e.preventDefault();
    });

    c.addEventListener('pointermove', (e) => {
      if (localCurveDrag.index < 0) return;
      const a = getSelectedLocal();
      if (!a) return;
      const p = a.curve[localCurveDrag.index];
      if (!p) return;
      const { x, y } = localCurveCoords(e);
      const prev = a.curve[localCurveDrag.index - 1];
      const next = a.curve[localCurveDrag.index + 1];
      p[0] = !prev ? 0 : !next ? 1 : clamp(x, prev[0] + 0.01, next[0] - 0.01);
      p[1] = y;
      localCurveDrag.dirty = true;
      drawLocalCurve();
      render();
    });

    const endDrag = () => {
      if (localCurveDrag.index >= 0 && localCurveDrag.dirty) {
        pushHistory('局部曲线');
        localCurveDrag.dirty = false;
      }
      localCurveDrag.index = -1;
      drawLocalCurve();
    };
    c.addEventListener('pointerup', endDrag);
    c.addEventListener('pointercancel', endDrag);

    c.addEventListener('dblclick', (e) => {
      const a = getSelectedLocal();
      if (!a) return;
      if (performance.now() - localCurveAddedAt < 600) return;
      const { x, y } = localCurveCoords(e);
      const idx = findLocalCurvePoint(a.curve, x, y, 12);
      if (idx > 0 && idx < a.curve.length - 1) {
        a.curve.splice(idx, 1);
        drawLocalCurve();
        render();
        pushHistory('局部曲线');
      }
    });
  }

  /* ---------------- readouts / probe ---------------- */

  function updateReadouts() {
    $('#statLumBefore').textContent = `${avgBefore.toFixed(1)}%`;
    $('#statLumAfter').textContent = `${avgAfter.toFixed(1)}%`;

    const hiEl = $('#statClipHi');
    const loEl = $('#statClipLo');
    hiEl.textContent = `${clipHi.toFixed(1)}%`;
    loEl.textContent = `${clipLo.toFixed(1)}%`;
    hiEl.style.color = clipHi > 0.5 ? 'var(--red)' : '';
    loEl.style.color = clipLo > 0.5 ? 'var(--red)' : '';
  }

  function updateProbe() {
    if (!state.probeOn || !lastProbe) {
      probeEl.hidden = true;
      return;
    }
    const { x, y } = lastProbe;
    const idx = (y * srcW + x) * 4;
    const s = srcImageData.data;
    const o = procImageData.data;
    const lumS = (0.2126 * s[idx] + 0.7152 * s[idx + 1] + 0.0722 * s[idx + 2]) / 255;
    const lumO = (0.2126 * o[idx] + 0.7152 * o[idx + 1] + 0.0722 * o[idx + 2]) / 255;
    const activeKey = CONTROLS.some((c) => c.key === state.active) ? state.active : 'exposure';
    const w = WEIGHT[activeKey](lumS);
    const label = CONTROLS.find((c) => c.key === activeKey).label;
    const delta = (lumO - lumS) * 100;

    probeEl.innerHTML =
      `<div>x ${x} · y ${y}</div>` +
      `<div>原 RGB <span class="pr">${s[idx]}</span> <span class="pg">${s[idx + 1]}</span> <span class="pb">${s[idx + 2]}</span> · L ${(lumS * 100).toFixed(0)}%</div>` +
      `<div>后 RGB <span class="pr">${o[idx]}</span> <span class="pg">${o[idx + 1]}</span> <span class="pb">${o[idx + 2]}</span> · L ${(lumO * 100).toFixed(0)}%</div>` +
      `<div>ΔL <b>${delta >= 0 ? '+' : ''}${delta.toFixed(0)}</b> · ${label}权重 <b>${w.toFixed(2)}</b></div>`;
    probeEl.hidden = false;

    const rect = viewCanvas.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    const px = rect.left - wrapRect.left + wrap.scrollLeft + (x / srcW) * rect.width;
    const py = rect.top - wrapRect.top + wrap.scrollTop + (y / srcH) * rect.height;
    const pw = probeEl.offsetWidth;
    const ph = probeEl.offsetHeight;
    let left = px + 14;
    let top = py + 14;
    if (left + pw > wrap.scrollWidth - 8) left = px - pw - 14;
    if (top + ph > wrap.scrollHeight - 8) top = py - ph - 14;
    probeEl.style.left = `${Math.max(8, left)}px`;
    probeEl.style.top = `${Math.max(8, top)}px`;
  }

  /* ---------------- 调色建议 ---------------- */

  const pctLum = (m) => m.mean / 2.55;

  // 新导入的照片先做一轮保守的基础校正，再基于校正后的画面给建议。
  function applyBasicCorrection(target) {
    const params = { ...DEFAULTS };
    const color = { ...DEFAULT_COLOR };
    if (target) {
      for (const k in target.params) params[k] = clamp(Math.round(target.params[k]), -100, 100);
      for (const k in target.color) color[k] = clamp(Math.round(target.color[k]), -100, 100);
    }
    state.params = params;
    state.color = color;
    state.levels = { ...DEFAULT_LEVELS };
    state.curves = defaultCurves();
    const touched = CONTROLS.find((c) => params[c.key] !== 0);
    if (touched) state.active = touched.key;
  }

  function imageMetrics(useProcessed = true) {
    if (!srcImageData || !srcW || !srcH) return null;
    const useProc = useProcessed && procImageData && procHist && procHist.count > 0;
    const data = useProc ? procImageData.data : srcImageData.data;
    const histObj = useProc ? procHist : origHist;
    if (!histObj) return null;
    const total = srcW * srcH;
    const step = Math.max(1, Math.floor(total / 120000));
    let sum = 0, sumSq = 0, satSum = 0, count = 0;
    let rSum = 0, gSum = 0, bSum = 0;
    for (let p = 0; p < total; p += step) {
      const i = p * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      sum += l;
      sumSq += l * l;
      count++;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      satSum += mx > 0 ? (mx - mn) / mx : 0;
      rSum += r; gSum += g; bSum += b;
    }
    const mean = sum / count;
    const std = Math.sqrt(Math.max(0, sumSq / count - mean * mean));
    const n = histObj.count;
    const hist = histObj.lum;
    const pct = (q) => {
      const target = n * q;
      let acc = 0;
      for (let i = 0; i < 256; i++) {
        acc += hist[i];
        if (acc >= target) return i;
      }
      return 255;
    };
    const rAvg = rSum / count, gAvg = gSum / count, bAvg = bSum / count;
    return {
      mean,
      std,
      p02: pct(0.02),
      p05: pct(0.05),
      p50: pct(0.5),
      p95: pct(0.95),
      p98: pct(0.98),
      clipHi: ((hist[253] + hist[254] + hist[255]) / n) * 100,
      clipLo: ((hist[0] + hist[1] + hist[2]) / n) * 100,
      sat: satSum / count,
      cast: (rAvg - bAvg) / 2.55,
      tint: (gAvg - (rAvg + bAvg) / 2) / 2.55,
    };
  }

  function adviceTags(m) {
    const tags = [{ label: `平均亮度 ${Math.round(pctLum(m))}%` }];
    if (pctLum(m) < 38) tags.push({ label: '偏暗', warn: true });
    else if (pctLum(m) > 66) tags.push({ label: '偏亮', warn: true });
    const spread = m.p95 - m.p05;
    if (spread < 110) tags.push({ label: '反差偏平' });
    else if (spread > 210) tags.push({ label: '反差偏硬' });
    if (m.clipHi > 0.8 || m.p98 >= 250) tags.push({ label: '高光接近溢出' });
    if (m.clipLo > 1 || m.p02 <= 6) tags.push({ label: '暗部压死', warn: true });
    if (m.sat < 0.16) tags.push({ label: '色彩偏淡' });
    else if (m.sat > 0.45) tags.push({ label: '颜色偏浓' });
    if (m.cast > 7) tags.push({ label: '整体偏暖' });
    else if (m.cast < -7) tags.push({ label: '整体偏冷' });
    if (m.tint > 5) tags.push({ label: '略偏绿' });
    else if (m.tint < -5) tags.push({ label: '略偏品红' });
    return tags;
  }

  function adviceSentence(m) {
    const lum = pctLum(m);
    const parts = [];
    if (lum < 42) parts.push('整体偏暗');
    else if (lum > 64) parts.push('整体偏亮');
    if (m.p95 - m.p05 < 110) parts.push('反差偏平');
    if (m.clipHi > 0.8) parts.push('高光有溢出');
    if (m.clipLo > 1) parts.push('暗部压死');
    if (m.sat < 0.16) parts.push('色彩偏淡');
    else if (m.sat > 0.45) parts.push('颜色偏浓');
    if (m.cast > 7) parts.push('整体偏暖');
    else if (m.cast < -7) parts.push('整体偏冷');
    return parts.length ? `${parts.join('，')}。` : '曝光和色彩比较均衡。';
  }

  // 从原图统计推出一套“从零起步”的目标值
  function baseTargets(m) {
    const lum = pctLum(m);
    const params = {};
    const color = {};
    let ev = clamp(Math.round(62.5 * Math.log2(54 / Math.max(10, lum))), -26, 30);
    const rawEv = ev;
    // 提亮前先看高光余量：有太阳 / 灯时少提一些曝光，并压回高光，避免一上来就压出死白。
    if (ev > 0) {
      const headroom = 62.5 * Math.log2(250 / Math.max(1, m.p98));
      ev = Math.min(ev, Math.max(0, Math.round(headroom)));
      if (rawEv > ev) {
        params.highlights = -clamp(Math.round((rawEv - ev) * 2.5), 10, 32);
        params.whites = -6;
      }
    }
    if (Math.abs(ev) >= 4) params.exposure = ev;
    const spread = m.p95 - m.p05;
    if (spread < 125) params.contrast = clamp(Math.round((130 - spread) * 0.4), 4, 24);
    else if (spread > 210) params.contrast = -clamp(Math.round((spread - 200) * 0.3), 4, 16);
    if (m.clipHi > 0.7 || m.p98 >= 248) {
      params.highlights = -clamp(Math.round(16 + m.clipHi * 4), 12, 38);
      params.whites = -clamp(Math.round(6 + m.clipHi * 2), 4, 14);
    } else if (m.p95 < 170) {
      params.whites = 8;
    }
    if (m.clipLo > 0.8 || m.p02 <= 10) {
      params.shadows = clamp(Math.round(12 + m.clipLo * 3.5), 10, 30);
      params.blacks = clamp(Math.round(6 + (12 - m.p02) * 0.7), 4, 16);
    } else if (m.p50 < 95) {
      params.shadows = 8;
    }
    // 曝光被高光余量限制住时，用阴影 / 黑场补回暗部层次。
    if (rawEv - ev >= 6 && lum < 52) {
      params.shadows = clamp((params.shadows || 0) + 10, 8, 26);
      params.blacks = clamp((params.blacks || 0) + 5, 4, 16);
    }
    const temp = clamp(Math.round(-m.cast * 1.1), -14, 14);
    if (Math.abs(temp) >= 4) color.temp = temp;
    const tint = clamp(Math.round(-m.tint), -10, 10);
    if (Math.abs(tint) >= 3) color.tint = tint;
    if (m.sat < 0.16) {
      color.vibrance = 16;
      color.saturation = 4;
    } else if (m.sat > 0.42) {
      color.vibrance = -10;
      color.saturation = -4;
    }
    return { params, color };
  }

  // 目标值减去当前值，得到可叠加的增量
  function recommendationDeltas(m) {
    const target = baseTargets(m);
    const params = {};
    const color = {};
    for (const k in target.params) {
      const d = clamp(Math.round(target.params[k] - (state.params[k] || 0)), -80, 80);
      if (d) params[k] = d;
    }
    for (const k in target.color) {
      const d = clamp(Math.round(target.color[k] - (state.color[k] || 0)), -80, 80);
      if (d) color[k] = d;
    }
    return { params, color };
  }

  function describeAdj(adj) {
    const rows = [];
    if (!adj) return rows;
    for (const k in (adj.params || {})) {
      const v = Math.round(adj.params[k]);
      if (v) rows.push({ label: PARAM_LABELS[k] || k, value: v });
    }
    for (const k in (adj.color || {})) {
      const v = Math.round(adj.color[k]);
      if (v) rows.push({ label: PARAM_LABELS[k] || k, value: v });
    }
    return rows;
  }

  function formatAdj(adj) {
    const rows = describeAdj(adj);
    return rows.map((r) => `${r.label} ${r.value > 0 ? '+' : ''}${r.value}`).join(' · ');
  }

  function quickIntents(m) {
    const lum = pctLum(m);
    const spread = m.p95 - m.p05;
    return [
      {
        id: 'exposure',
        label: lum < 46 ? '需要提亮曝光吗？' : lum > 62 ? '需要压暗一点吗？' : '曝光要不要微调？',
        hint: `平均亮度 ${Math.round(lum)}%`,
        build() {
          if (lum < 46) {
            const v = clamp(Math.round(62.5 * Math.log2(54 / Math.max(10, lum))), 6, 26);
            return { params: { exposure: v }, color: {}, reply: '画面偏暗，先把整体亮度抬起来；如果天空发白，再用高光压回去。' };
          }
          if (lum > 62) {
            const v = -clamp(Math.round(62.5 * Math.log2(Math.max(10, lum) / 54)), 4, 20);
            return { params: { exposure: v }, color: {}, reply: '画面偏亮，压低整体曝光，保住皮肤和天空的高光。' };
          }
          return { params: { exposure: 4, contrast: 3 }, color: {}, reply: '曝光基本正常，轻微提一点就够，不需要大动。' };
        },
      },
      {
        id: 'clarity',
        label: '想去掉灰雾、更通透吗？',
        hint: '对比度 + 暗部',
        build() {
          return {
            params: { contrast: clamp(Math.round((132 - spread) * 0.35), 6, 20), shadows: -6, blacks: -8 },
            color: {},
            reply: '用对比度拉开层次，再把暗部压一点，灰雾感会明显减少。',
          };
        },
      },
      {
        id: 'highlights',
        label: m.clipHi > 0.8 ? '高光有点溢出，压回来吗？' : '要不要保护一下高光？',
        hint: `高光剪切 ${m.clipHi.toFixed(1)}%`,
        build() {
          return {
            params: { highlights: -clamp(Math.round(14 + m.clipHi * 4), 10, 34), whites: -6 },
            color: {},
            reply: '压回高光和白场，天空、白衣服上的细节会回来一些。',
          };
        },
      },
      {
        id: 'shadows',
        label: m.clipLo > 0.8 ? '暗部死黑，要提亮吗？' : '暗部需要提亮吗？',
        hint: `暗部剪切 ${m.clipLo.toFixed(1)}%`,
        build() {
          return {
            params: { shadows: clamp(Math.round(12 + m.clipLo * 3), 8, 26), blacks: 7 },
            color: {},
            reply: '提阴影、抬一点黑场，暗部会更有层次，但要小心发灰。',
          };
        },
      },
      {
        id: 'color',
        label: m.sat < 0.16 ? '颜色偏淡，加一点饱和？' : m.sat > 0.42 ? '颜色偏浓，收一点？' : '让颜色更自然？',
        hint: `平均饱和度 ${m.sat.toFixed(2)}`,
        build() {
          if (m.sat < 0.16) return { params: {}, color: { vibrance: 16, saturation: 4 }, reply: '用自然饱和度提色，饱和度只加一点，避免皮肤先变红。' };
          if (m.sat > 0.42) return { params: {}, color: { vibrance: -10, saturation: -4 }, reply: '整体颜色偏浓，收一点饱和度，画面会更耐看。' };
          return { params: {}, color: { vibrance: 10 }, reply: '颜色基本正常，用自然饱和度轻轻推一下就够了。' };
        },
      },
      {
        id: 'cast',
        label: Math.abs(m.cast) > 7 ? (m.cast > 0 ? '画面偏暖，要校正吗？' : '画面偏冷，要校正吗？') : '需要校正偏色吗？',
        hint: `色偏 ${m.cast > 0 ? '+' : ''}${m.cast.toFixed(1)}`,
        build() {
          const temp = clamp(Math.round(-m.cast * 1.1), -12, 12);
          const tint = clamp(Math.round(-m.tint), -8, 8);
          const color = {};
          if (temp) color.temp = temp;
          if (tint) color.tint = tint;
          return {
            params: {},
            color,
            reply: Object.keys(color).length ? '按整体色偏反向修正色温和色调，先小幅调整，避免把现场光氛围洗掉。' : '色偏不明显，暂时不用动色温和色调。',
          };
        },
      },
    ];
  }

  function hostStats(m) {
    if (!m) return null;
    return {
      lum: Math.round(pctLum(m)),
      p05: m.p05,
      p50: m.p50,
      p95: m.p95,
      clipHi: Number(m.clipHi.toFixed(1)),
      clipLo: Number(m.clipLo.toFixed(1)),
      sat: Number(m.sat.toFixed(2)),
      cast: Number(m.cast.toFixed(1)),
      tint: Number(m.tint.toFixed(1)),
    };
  }

  function parseHostAdvice(data) {
    const params = {};
    const color = {};
    for (const c of CONTROLS) {
      const v = Number(data && data.params && data.params[c.key]);
      if (isFinite(v) && v) params[c.key] = clamp(Math.round(v), -100, 100);
    }
    for (const c of COLOR_CONTROLS) {
      const v = Number(data && data.color && data.color[c.key]);
      if (isFinite(v) && v) color[c.key] = clamp(Math.round(v), -100, 100);
    }
    const adj = { params, color };
    const hasAdj = describeAdj(adj).length > 0;
    const reply = data && typeof data.reply === 'string' ? data.reply.trim() : '';
    if (!reply && !hasAdj) return null;
    return {
      reply: reply || '按 DSH 模型的判断，建议这样调整：',
      adj: hasAdj ? adj : null,
      note: data && data.model ? `DSH 模型：${data.model}` : '来自 DSH 当前模型',
    };
  }

  function readSavedModel() {
    try {
      const raw = localStorage.getItem(MODEL_STORE_KEY);
      const data = raw ? JSON.parse(raw) : null;
      if (data && typeof data.provider === 'string' && typeof data.model === 'string') return data;
    } catch (e) {
      /* 忽略存储限制 */
    }
    return null;
  }

  function saveModelChoice(choice) {
    try {
      if (choice && choice.provider && choice.model) localStorage.setItem(MODEL_STORE_KEY, JSON.stringify(choice));
      else localStorage.removeItem(MODEL_STORE_KEY);
    } catch (e) {
      /* 忽略存储限制 */
    }
  }

  function renderModelOptions(data) {
    const select = $('#adviceModel');
    const row = $('#adviceModelRow');
    if (!select) return;
    if (row) row.hidden = false;
    const current = data && data.current ? data.current : null;
    const groups = data && Array.isArray(data.groups) ? data.groups : [];
    const saved = readSavedModel();
    select.innerHTML = '';

    const fallback = document.createElement('option');
    fallback.value = '';
    fallback.textContent = current && current.model ? `跟随 DSH 默认（${current.model}）` : '跟随 DSH 默认';
    select.appendChild(fallback);

    let restored = '';
    for (const group of groups) {
      if (!group || !Array.isArray(group.models) || !group.models.length) continue;
      const optgroup = document.createElement('optgroup');
      optgroup.label = group.name || group.provider;
      for (const model of group.models) {
        const option = document.createElement('option');
        const value = JSON.stringify({ provider: group.provider, model: model.id });
        option.value = value;
        option.textContent = model.badge ? `${model.name} · ${model.badge}` : model.name;
        if (model.description) option.title = model.description;
        optgroup.appendChild(option);
        if (saved && saved.provider === group.provider && saved.model === model.id) restored = value;
      }
      select.appendChild(optgroup);
    }

    select.value = restored;
    advisor.selectedModel = restored ? JSON.parse(restored) : null;
    const chosen = select.options[select.selectedIndex];
    select.title = chosen ? chosen.textContent : '';
    if (saved && !restored) saveModelChoice(null);
  }

  async function loadAdvisorModels() {
    const select = $('#adviceModel');
    if (!select) return;
    if (!HOST_MODELS_ROUTE) {
      const row = $('#adviceModelRow');
      if (row) row.hidden = true;
      return;
    }
    const row = $('#adviceModelRow');
    if (row) row.hidden = false;
    if (!select.options.length) {
      const loading = document.createElement('option');
      loading.value = '';
      loading.textContent = '跟随 DSH 默认（正在读取模型…）';
      select.appendChild(loading);
    }
    try {
      const res = await fetch(HOST_MODELS_ROUTE, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      renderModelOptions(await res.json());
    } catch (e) {
      // 目录暂时取不到也不影响：下拉里保留“跟随 DSH 默认”。
      const row = $('#adviceModelRow');
      if (row) row.hidden = false;
    }
  }

  async function askHostModel(text) {
    const m = advisor.metrics || imageMetrics();
    // 带上最近几条对话，让“再亮一点”“那暗部呢”这类追问能接上前文。
    const history = advisor.messages
      .slice(0, -1)
      .slice(-6)
      .map((msg) => ({ role: msg.role === 'user' ? 'user' : 'assistant', text: msg.text }));
    const res = await fetch(HOST_ADVICE_ROUTE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        history,
        stats: hostStats(m),
        params: { ...state.params },
        color: { ...state.color },
        model: advisor.selectedModel || null,
      }),
    });
    const raw = await res.text();
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch (e) {
      data = null;
    }
    if (!data) throw new Error(res.ok ? '宿主返回的不是 JSON' : `HTTP ${res.status}`);
    if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
    const parsed = parseHostAdvice(data);
    if (!parsed) throw new Error('模型没有给出可用的调整');
    advisor.host = 'ready';
    if (typeof data.model === 'string' && data.model) advisor.hostModel = data.model;
    return parsed;
  }

  function localAdvice(text) {
    const m = advisor.metrics || imageMetrics();
    if (!m) return { reply: '先载入一张照片，我才能分析。', adj: null, note: '' };
    const raw = String(text || '').toLowerCase();
    // 本地规则也能接住“那暗部呢”这类追问：句子里有指代词时把上一句一起解析。
    const previous = advisor.messages
      .slice(0, -1)
      .reverse()
      .find((msg) => msg.role === 'user');
    const followUp = /那|呢|这个|刚才|继续|再/.test(raw);
    const t = followUp && previous ? `${previous.text.toLowerCase()} ${raw}` : raw;
    const params = {};
    const color = {};
    const notes = [];
    const addP = (key, v, why) => {
      const n = Math.round(v);
      if (!n) return;
      params[key] = (params[key] || 0) + n;
      if (why && notes.indexOf(why) < 0) notes.push(why);
    };
    const addC = (key, v, why) => {
      const n = Math.round(v);
      if (!n) return;
      color[key] = (color[key] || 0) + n;
      if (why && notes.indexOf(why) < 0) notes.push(why);
    };
    const hit = (...words) => words.some((w) => t.indexOf(w) >= 0);
    const lum = pctLum(m);
    const brighter = hit('提亮', '亮一点', '亮些', '太暗', '偏暗', '不够亮', '加曝光', '增加曝光');
    const darker = hit('压暗', '暗一点', '太亮', '偏亮', '过曝', '曝光过度', '减少曝光', '降曝光');

    if (brighter && !darker) {
      addP('exposure', lum < 48 ? clamp(Math.round(62.5 * Math.log2(54 / Math.max(10, lum))), 6, 24) : 7, '整体亮度');
      if (lum < 35) addP('shadows', 8, '暗部');
    } else if (darker) {
      addP('exposure', -clamp(Math.round(62.5 * Math.log2(Math.max(10, lum) / 54)), 4, 20), '整体亮度');
      if (m.clipHi > 0.5) addP('highlights', -12, '高光');
    }
    if (hit('通透', '灰', '雾', '层次', '反差', '对比')) {
      addP('contrast', clamp(Math.round((128 - (m.p95 - m.p05)) * 0.35), 6, 20), '拉开层次');
      if (!brighter) addP('shadows', -5, '压住暗部');
      addP('blacks', -6, '压住暗部');
    }
    if (hit('高光', '天空', '白云', '白掉')) {
      addP('highlights', -clamp(Math.round(12 + m.clipHi * 4), 10, 32), '保护高光');
      addP('whites', -6, '保护高光');
    }
    if (hit('暗部', '阴影', '死黑', '黑乎乎', '太黑')) {
      addP('shadows', clamp(Math.round(12 + m.clipLo * 3), 8, 26), '提亮暗部');
      addP('blacks', 7, '提亮暗部');
    }
    if (hit('暖', '黄昏', '夕阳', '阳光', '金黄')) addC('temp', 12, '偏暖');
    if (hit('冷', '蓝调', '清冷', '冷色', '雪')) addC('temp', -12, '偏冷');
    if (hit('偏黄', '发黄', '黄了')) { addC('temp', -8, '校正偏黄'); addC('tint', 3, '校正偏黄'); }
    if (hit('偏蓝', '发蓝', '蓝了')) addC('temp', 8, '校正偏蓝');
    if (hit('偏绿', '发绿')) addC('tint', 8, '校正偏绿');
    if (hit('偏品', '偏紫', '洋红')) addC('tint', -8, '校正偏品红');
    if (hit('鲜艳', '浓郁', '浓一点', '饱和', '色彩强')) {
      addC('vibrance', 17, '提高色彩');
      addC('saturation', 7, '提高色彩');
    }
    if (hit('自然', '肤色', '淡一点', '清淡', '不要那么艳', '降低饱和')) {
      addC('saturation', -7, '收敛色彩');
      addC('vibrance', 9, '保护肤色');
    }
    if (hit('电影', '氛围', '黑金', '质感', '戏剧')) {
      addP('contrast', 13, '电影感');
      addP('shadows', -8, '电影感');
      addP('blacks', -9, '电影感');
      addC('vibrance', -7, '电影感');
      addC('temp', 6, '电影感');
    }
    if (hit('清新', '日系', '干净', '明亮')) {
      addP('exposure', 7, '清新感');
      addP('shadows', 9, '清新感');
      addP('contrast', -5, '清新感');
      addC('temp', -4, '清新感');
    }
    if (hit('黑白', '去色')) addC('saturation', -100, '去色');

    const adj = { params, color };
    if (!Object.keys(params).length && !Object.keys(color).length) {
      const auto = recommendationDeltas(m);
      return {
        reply: `没太识别出具体方向。按这张图的统计，先给一套保守调整：${formatAdj(auto) || '暂时不需要改动'}。`,
        adj: auto,
        note: adviceSentence(m),
      };
    }
    return {
      reply: `我建议 ${formatAdj(adj)}。数值会叠加在当前状态上，先应用看看，不合适可以撤销。`,
      adj,
      note: notes.length ? notes.join(' · ') : '',
    };
  }

  function applySuggestion(adj) {
    const changed = [];
    for (const k in (adj && adj.params) || {}) {
      const d = Math.round(adj.params[k]);
      if (!d) continue;
      state.params[k] = clamp((state.params[k] || 0) + d, -100, 100);
      changed.push(k);
    }
    for (const k in (adj && adj.color) || {}) {
      const d = Math.round(adj.color[k]);
      if (!d) continue;
      state.color[k] = clamp((state.color[k] || 0) + d, -100, 100);
      changed.push(k);
    }
    if (!changed.length) return false;
    const touched = CONTROLS.find((c) => state.params[c.key] !== 0);
    if (touched) state.active = touched.key;
    syncAllUI();
    render();
    pushHistory('应用建议');
    return true;
  }

  function addUserMessage(text) {
    advisor.messages.push({ id: ++advisor.seq, role: 'user', text: String(text) });
    renderAdviceThread();
  }

  function addBotMessage(text, adj, note) {
    advisor.messages.push({ id: ++advisor.seq, role: 'bot', text: String(text || ''), adj: adj || null, note: note || '', applied: false });
    renderAdviceThread();
  }

  function renderAdviceSummary() {
    const host = $('#adviceSummary');
    if (!host) return;
    advisor.metrics = imageMetrics();
    const m = advisor.metrics;
    if (!m) {
      host.innerHTML = '<p class="advice-empty">还没有照片。载入一张后，这里会给出诊断和可以一键应用的数值。</p>';
      return;
    }
    const tags = adviceTags(m).map((t) => `<span class="advice-tag${t.warn ? ' warn' : ''}">${escapeHTML(t.label)}</span>`).join('');
    const source = HOST_ADVICE_ROUTE ? '' : ' 对话使用本地规则。';
    host.innerHTML = `
      <div class="advice-tags">${tags}</div>
      <p class="advice-line">${escapeHTML(adviceSentence(m))}${escapeHTML(source)}</p>
      <button class="btn small advice-auto" type="button" data-advice-auto>一键给出起步数值</button>`;
  }

  function renderAdviceQuick() {
    const host = $('#adviceQuick');
    if (!host) return;
    const m = advisor.metrics || imageMetrics();
    if (!m) {
      host.innerHTML = '';
      return;
    }
    host.innerHTML = quickIntents(m).map((it) => (
      `<button class="advice-chip" type="button" data-intent="${it.id}"><b>${escapeHTML(it.label)}</b><small>${escapeHTML(it.hint)}</small></button>`
    )).join('');
  }

  function renderAdviceThread() {
    const host = $('#adviceThread');
    if (!host) return;
    const nodes = [];
    if (!advisor.messages.length && !advisor.thinking) {
      nodes.push('<p class="advice-empty">点上面的问题，或者直接描述想要的效果，例如“画面太灰，想要通透一点”。</p>');
    }
    for (const msg of advisor.messages) {
      if (msg.role === 'user') {
        nodes.push(`<div class="advice-msg user">${escapeHTML(msg.text)}</div>`);
        continue;
      }
      const rows = describeAdj(msg.adj);
      const card = rows.length ? `
        <div class="advice-sugg">
          <div class="advice-values">${rows.map((r) => `<span>${escapeHTML(r.label)} <b>${r.value > 0 ? '+' : ''}${r.value}</b></span>`).join('')}</div>
          ${msg.note ? `<p class="advice-note">${escapeHTML(msg.note)}</p>` : ''}
          <button class="btn small advice-apply" type="button" data-apply="${msg.id}"${msg.applied ? ' disabled' : ''}>${msg.applied ? '已应用 · 可撤销' : '应用这些数值'}</button>
        </div>` : '';
      nodes.push(`<div class="advice-msg bot">${escapeHTML(msg.text)}${card}</div>`);
    }
    if (advisor.thinking) nodes.push('<div class="advice-msg bot thinking">正在看这张图…</div>');
    host.innerHTML = nodes.join('');
    host.scrollTop = host.scrollHeight;
  }

  function renderAdvicePanel() {
    renderAdviceSummary();
    renderAdviceQuick();
    renderAdviceThread();
  }

  function beginThinking() {
    const token = ++advisor.token;
    advisor.thinking = true;
    renderAdviceThread();
    return token;
  }

  function askAdvice(text) {
    const clean = String(text || '').trim();
    if (!clean) return;
    if (!advisor.metrics) {
      addUserMessage(clean);
      addBotMessage('先载入一张照片，我才能根据画面给建议。');
      return;
    }
    addUserMessage(clean);
    const token = beginThinking();
    if (!HOST_ADVICE_ROUTE) {
      setTimeout(() => {
        if (token !== advisor.token) return;
        advisor.thinking = false;
        const res = localAdvice(clean);
        addBotMessage(res.reply, res.adj, res.note);
      }, 220);
      return;
    }
    askHostModel(clean).then((res) => {
      if (token !== advisor.token) return;
      advisor.thinking = false;
      addBotMessage(res.reply, res.adj, res.note);
      renderAdviceSummary();
    }).catch(() => {
      if (token !== advisor.token) return;
      advisor.thinking = false;
      const fallback = localAdvice(clean);
      addBotMessage(`DSH 模型暂时不可用，先用本地规则。${fallback.reply}`, fallback.adj, fallback.note);
    });
  }

  function runAutoAdvice() {
    const m = advisor.metrics || imageMetrics();
    if (!m) return;
    addUserMessage('给我一套起步数值');
    const token = beginThinking();
    setTimeout(() => {
      if (token !== advisor.token) return;
      advisor.thinking = false;
      const adj = recommendationDeltas(m);
      if (!describeAdj(adj).length) {
        addBotMessage('当前参数已经接近这张图的推荐起点，不需要再叠加了。', null, adviceSentence(m));
        return;
      }
      addBotMessage('这是一套保守的起点：先定曝光，再补反差和暗部，最后轻微校正色彩。', adj, adviceSentence(m));
    }, 220);
  }

  function handleIntent(id) {
    const m = advisor.metrics || imageMetrics();
    if (!m) return;
    const intent = quickIntents(m).find((it) => it.id === id);
    if (!intent) return;
    addUserMessage(intent.label);
    const token = beginThinking();
    setTimeout(() => {
      if (token !== advisor.token) return;
      advisor.thinking = false;
      const res = intent.build();
      addBotMessage(res.reply, { params: res.params || {}, color: res.color || {} }, '');
    }, 200);
  }

  function buildAdvisor() {
    const pane = $('#advicePane');
    if (!pane) return;
    // 旧版本把 API Key 存在这里；现在改用 DSH 当前模型，顺手清掉遗留的密钥。
    try {
      localStorage.removeItem('tone-deck-llm-v1');
    } catch (e) {
      /* 忽略沙箱或隐私模式下的存储限制 */
    }

    const form = $('#adviceForm');
    if (form) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const input = $('#adviceInput');
        if (!input) return;
        const value = input.value;
        input.value = '';
        askAdvice(value);
      });
    }

    const summary = $('#adviceSummary');
    if (summary) {
      summary.addEventListener('click', (e) => {
        if (e.target.closest('[data-advice-auto]')) runAutoAdvice();
      });
    }

    const modelSelect = $('#adviceModel');
    if (modelSelect) {
      modelSelect.addEventListener('change', () => {
        const value = modelSelect.value;
        if (!value) {
          advisor.selectedModel = null;
          saveModelChoice(null);
          toast('已改为跟随 DSH 默认模型');
          return;
        }
        try {
          const choice = JSON.parse(value);
          if (!choice || !choice.provider || !choice.model) return;
          advisor.selectedModel = { provider: choice.provider, model: choice.model };
          saveModelChoice(advisor.selectedModel);
          const label = modelSelect.options[modelSelect.selectedIndex].textContent;
          modelSelect.title = label;
          toast(`建议使用 ${label}`);
        } catch (e) {
          /* 忽略异常值 */
        }
      });
      loadAdvisorModels();
    }

    const quick = $('#adviceQuick');
    if (quick) {
      quick.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-intent]');
        if (btn) handleIntent(btn.dataset.intent);
      });
    }

    const thread = $('#adviceThread');
    if (thread) {
      thread.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-apply]');
        if (!btn || btn.disabled) return;
        const msg = advisor.messages.find((x) => String(x.id) === btn.dataset.apply);
        if (!msg || !msg.adj || msg.applied) return;
        const ok = applySuggestion(msg.adj);
        msg.applied = ok;
        renderAdviceThread();
        toast(ok ? '已应用建议数值，⌘Z 可撤销' : '没有可应用的数值');
      });
    }

    renderAdvicePanel();
  }

  function onUserImageLoaded() {
    advisor.token++;
    advisor.thinking = false;
    advisor.messages = [];
    // 基础校正刚写进参数，先同步算一遍处理结果，避免建议读到上一张图的统计。
    processImage();
    advisor.metrics = imageMetrics();
    renderAdvicePanel();
    const m = advisor.metrics;
    const nameEl = $('#photoName');
    const name = nameEl && nameEl.textContent.trim() && nameEl.textContent.trim() !== '示例照片'
      ? nameEl.textContent.trim()
      : '这张照片';
    const baseline = advisor.baseline;
    advisor.baseline = null;
    const fix = baseline ? formatAdj({ params: baseline.params, color: baseline.color }) : '';
    const fixText = fix
      ? `先做了一轮基础校正：${fix}，可以 ⌘Z 撤销。`
      : '基础校正没有需要强改的项目。';
    addBotMessage(`已载入${name}。${fixText}下面的建议基于校正后的画面。${m ? adviceSentence(m) : ''}想先从哪方面调整？点上面的问题，或直接说想要的感觉。`);
    setTab('advice');
  }

  /* ---------------- UI builders ---------------- */

  function makeSliderRow(host, opts) {
    const { key, label, value, onInput, onChange, range } = opts;
    const row = document.createElement('div');
    row.className = 'slider-row';
    row.dataset.key = key;
    row.innerHTML = `
      <button class="name" type="button" title="双击归零">${label}</button>
      <input type="range" min="-100" max="100" step="1" value="${value}" aria-label="${label}" />
      <output>${value}</output>`;
    host.appendChild(row);

    const input = row.querySelector('input');
    const name = row.querySelector('.name');
    const out = row.querySelector('output');

    let hovered = false;
    let dragging = false;
    // 拖动过滑块后，指针还停在行内时不再恢复影响范围高亮，
    // 否则会把画面盖住，看不出参数改动本身的效果。
    let suppressPreview = false;
    let hideTimer = 0;
    const scheduleHide = (ms) => {
      if (!range) return;
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        if (state.active === key && !hovered && !dragging) setRangePreview(false);
      }, ms);
    };
    const showRange = () => {
      if (!range || suppressPreview) return;
      state.active = key;
      syncControls();
      setRangePreview(true, true);
    };
    const hideRange = () => {
      clearTimeout(hideTimer);
      if (rangePreview) setRangePreview(false);
    };

    if (range) {
      row.title = '悬停查看影响范围；拖动时只显示调整效果';
      row.addEventListener('pointerenter', () => {
        hovered = true;
        if (!suppressPreview) showRange();
      });
      row.addEventListener('pointerleave', () => {
        hovered = false;
        suppressPreview = false;
        if (!dragging) scheduleHide(180);
      });
      input.addEventListener('pointerdown', () => {
        dragging = true;
        suppressPreview = true;
        state.active = key;
        syncControls();
        hideRange();
      });
      input.addEventListener('pointerup', () => {
        dragging = false;
        hideRange();
      });
      input.addEventListener('pointercancel', () => {
        dragging = false;
        suppressPreview = false;
        scheduleHide(0);
      });
      input.addEventListener('focus', () => {
        if (!suppressPreview) showRange();
      });
      input.addEventListener('blur', () => {
        suppressPreview = false;
        scheduleHide(120);
      });
    }

    input.addEventListener('input', () => {
      const v = Number(input.value);
      onInput(v);
      // 拖动时只更新当前行，避免每帧重建整个图层面板和全部控件
      out.textContent = v;
      row.classList.toggle('changed', v !== 0);
      noteInteractiveGpu();
      render();
    });
    input.addEventListener('change', () => {
      stopInteractiveGpu();
      scheduleHide(360);
      if (onChange) onChange();
    });
    name.addEventListener('dblclick', () => {
      onInput(0);
      syncAllUI();
      render();
      pushHistory('归零');
    });
    out.addEventListener('dblclick', () => {
      onInput(0);
      syncAllUI();
      render();
      pushHistory('归零');
    });
    return row;
  }

  function buildSliders() {
    const host = $('#sliders');
    host.innerHTML = '';
    for (const c of CONTROLS) {
      makeSliderRow(host, {
        key: c.key,
        label: c.label,
        value: state.params[c.key],
        range: true,
        onInput: (v) => {
          state.params[c.key] = v;
          state.active = c.key;
        },
        onChange: () => pushHistory('影调'),
      });
      const row = host.lastElementChild;
      const input = row.querySelector('input');
      input.addEventListener('pointerdown', () => {
        state.active = c.key;
        syncControls();
        drawWeights();
      });
      input.addEventListener('focus', () => {
        state.active = c.key;
        syncControls();
        drawWeights();
      });
    }
  }

  function buildColorSliders() {
    const host = $('#colorSliders');
    host.innerHTML = '';
    for (const c of COLOR_CONTROLS) {
      makeSliderRow(host, {
        key: c.key,
        label: c.label,
        value: state.color[c.key],
        onInput: (v) => { state.color[c.key] = v; },
        onChange: () => pushHistory('色彩'),
      });
    }
  }

  function buildPresets() {
    const host = $('#presets');
    host.innerHTML = '';
    for (const preset of PRESETS) {
      const btn = document.createElement('button');
      btn.className = 'preset';
      btn.type = 'button';
      btn.innerHTML = `${preset.label}<small>${preset.note}</small>`;
      btn.addEventListener('click', () => {
        // 单项叠加：只推这一档参数，不清掉其他滑块
        state.params = { ...state.params, ...preset.params };
        state.active = Object.keys(preset.params)[0] || state.active;
        syncAllUI();
        render();
        pushHistory(preset.label);
      });
      host.appendChild(btn);
    }
    const reset = document.createElement('button');
    reset.className = 'preset reset';
    reset.type = 'button';
    reset.textContent = '复位全部调整';
    reset.addEventListener('click', resetAll);
    host.appendChild(reset);
  }

  function buildStageToggles() {
    const host = $('#stageToggles');
    host.innerHTML = '';
    for (const c of STAGE_TOGGLES) {
      const label = document.createElement('label');
      label.className = 'check';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = state.enabled[c.key] !== false;
      box.dataset.stage = c.key;
      box.addEventListener('change', () => {
        state.enabled[c.key] = box.checked;
        render();
        pushHistory(box.checked ? `启用${c.label}` : `旁路${c.label}`);
      });
      label.appendChild(box);
      label.appendChild(document.createTextNode(c.label));
      host.appendChild(label);
    }
  }

  function buildTabs() {
    qsa('#adjustTabs button').forEach((btn) => {
      btn.addEventListener('click', () => setTab(btn.dataset.tab));
    });
  }

  function setTab(tab) {
    state.tab = tab;
    if (tab !== 'tone') setRangePreview(false);
    qsa('#adjustTabs button').forEach((b) => {
      const on = b.dataset.tab === tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    qsa('.pane').forEach((p) => { p.hidden = p.dataset.pane !== tab; });
    if (tab === 'levels') drawLevels();
    if (tab === 'curve') { setCurveHint(); drawCurve(); }
    if (tab === 'tone') drawWeights();
    if (tab === 'advice') {
      renderAdvicePanel();
      const pane = $('.pane[data-pane="advice"]');
      if (pane && pane.scrollIntoView) pane.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    if (tab === 'local') {
      $('#overlayLegend').textContent = '红色 = 当前局部蒙版 · 拖动画面上的手柄调整范围';
      syncLocalUI();
    } else {
      updateOverlayLegend();
      const cursor = $('#brushCursor');
      if (cursor) cursor.hidden = true;
    }
    if (srcW) drawView();
  }

  function buildCurveChannels() {
    qsa('#curveChannels button').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.curveChannel = btn.dataset.ch;
        qsa('#curveChannels button').forEach((b) => b.classList.toggle('on', b === btn));
        setCurveHint();
        drawCurve();
      });
    });
  }

  function syncControls() {
    for (const c of CONTROLS) {
      const row = $(`.slider-row[data-key="${c.key}"]`);
      if (!row) continue;
      const v = state.params[c.key];
      row.querySelector('input').value = v;
      row.querySelector('output').textContent = v;
      row.classList.toggle('changed', v !== 0);
      row.classList.toggle('active', state.active === c.key);
    }
  }

  function syncColorSliders() {
    for (const c of COLOR_CONTROLS) {
      const row = $(`#colorSliders .slider-row[data-key="${c.key}"]`);
      if (!row) continue;
      const v = state.color[c.key];
      row.querySelector('input').value = v;
      row.querySelector('output').textContent = v;
      row.classList.toggle('changed', v !== 0);
    }
  }

  function syncLevelsUI() {
    const L = state.levels;
    const inBlack = clamp(Math.round(L.inBlack), 0, 254);
    const inWhite = clamp(Math.round(L.inWhite), inBlack + 1, 255);
    const outBlack = clamp(Math.round(L.outBlack), 0, 255);
    const outWhite = clamp(Math.round(L.outWhite), 0, 255);
    const readout = $('#levelsReadout');
    if (readout) readout.textContent = `输入 ${inBlack} · ${clamp(L.gamma, 0.1, 9.99).toFixed(2)} · ${inWhite}`;
    const ob = $('#outBlack');
    const ow = $('#outWhite');
    if (ob && activeEl() !== ob) ob.value = outBlack;
    if (ow && activeEl() !== ow) ow.value = outWhite;
    if (state.tab === 'levels') drawLevels();
  }

  function syncCurveUI() {
    qsa('#curveChannels button').forEach((b) => b.classList.toggle('on', b.dataset.ch === state.curveChannel));
    if (state.tab === 'curve') drawCurve();
  }

  function syncAllUI() {
    syncControls();
    syncColorSliders();
    syncLevelsUI();
    syncCurveUI();
    syncLocalUI();
    qsa('#spaceSeg button').forEach((b) => b.classList.toggle('on', b.dataset.space === state.space));
    qsa('#stageToggles input').forEach((box) => {
      box.checked = state.enabled[box.dataset.stage] !== false;
    });
    updateHistoryUI();
  }

  function setParam(key, value) {
    state.params[key] = value;
    syncAllUI();
    render();
    pushHistory('控制台');
  }

  function resetAll() {
    state.params = { ...DEFAULTS };
    state.color = { ...DEFAULT_COLOR };
    state.levels = { ...DEFAULT_LEVELS };
    state.curves = defaultCurves();
    state.enabled = defaultEnabled();
    state.locals = [];
    state.localSeq = 0;
    state.selectedLocal = null;
    state.groups = [];
    state.groupSeq = 0;
    resetLocalCaches();
    syncAllUI();
    render();
    pushHistory('复位全部');
  }

  function setView(v) {
    state.view = v;
    qsa('#viewSeg button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
    drawView();
  }

  function setOverlay(v) {
    state.overlay = v;
    qsa('#overlaySeg button').forEach((b) => b.classList.toggle('on', b.dataset.overlay === v));
    updateOverlayLegend();
    drawView();
  }

  function updateOverlayLegend() {
    if (rangePreview && state.overlay === 'none' && state.view !== 'before') {
      const info = activeWeightRange();
      $('#overlayLegend').textContent = `暗区 = 不受影响 · 亮区 = 受「${info.label}」影响 · ${rangeText(info)}`;
      return;
    }
    const legend = {
      none: '',
      zones: '蓝 = 暗部 · 青 = 中低调 · 黄 = 亮部 · 橙 = 最亮部',
      weight: '越亮的地方，越受当前滑块影响',
      clip: '红 = 高光溢出 · 蓝 = 暗部死黑',
    };
    $('#overlayLegend').textContent = legend[state.overlay] || '';
  }

  function setSpace(v) {
    state.space = v;
    qsa('#spaceSeg button').forEach((b) => b.classList.toggle('on', b.dataset.space === v));
    render();
    pushHistory(v === 'linear' ? '线性光' : 'sRGB 感知');
  }

  /* ---------------- zoom / pan ---------------- */

  function applyZoom() {
    const zoomed = state.zoom !== 'fit';
    wrap.classList.toggle('zoomed', zoomed);
    viewCanvas.classList.toggle('zoomed', zoomed);
    if (zoomed) {
      viewCanvas.style.width = `${srcW * Number(state.zoom)}px`;
      viewCanvas.style.height = `${srcH * Number(state.zoom)}px`;
    } else {
      viewCanvas.style.width = '';
      viewCanvas.style.height = '';
    }
    qsa('#zoomSeg button').forEach((b) => {
      b.classList.toggle('on', b.dataset.zoom === String(state.zoom));
    });
    drawView();
  }

  function setZoom(z) {
    state.zoom = z;
    applyZoom();
  }

  /* ---------------- export / params ---------------- */

  function stamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }

  function exportImage(type) {
    if (!srcW) return;
    const mime = type === 'jpeg' ? 'image/jpeg' : 'image/png';
    const btn = type === 'jpeg' ? $('#exportJpgBtn') : $('#exportPngBtn');
    const old = btn.textContent;

    // 导出始终用 CPU 逐像素结果：GPU 预览有 ±5/255 的精度差，不能写进成片
    const wasGpu = state.gpu;
    const wasInteractive = interactiveGpu;
    const restore = () => {
      if (!wasGpu && !wasInteractive) return;
      state.gpu = wasGpu;
      // 交互 GPU 不恢复：导出后保持 CPU 精确画面，下次拖动会重新启用
      interactiveGpu = false;
      render();
    };
    if (wasGpu || wasInteractive) {
      state.gpu = false;
      interactiveGpu = false;
      clearTimeout(interactiveGpuTimer);
      processImage();
    }

    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (!ok) {
        btn.textContent = '导出失败';
        setTimeout(() => (btn.textContent = old), 1500);
      }
      restore();
    };
    try {
      procCanvas.toBlob((blob) => {
        if (!blob) return finish(false);
        downloadBlob(blob, `photo-tone-${stamp()}.${type === 'jpeg' ? 'jpg' : 'png'}`);
        btn.textContent = '已导出';
        setTimeout(() => (btn.textContent = old), 1200);
        finish(true);
      }, mime, 0.92);
    } catch (e) {
      finish(false);
    }
  }

  function paramsPayload() {
    return {
      app: 'photo-tone-debugger',
      version: 3,
      params: { ...state.params },
      color: { ...state.color },
      levels: { ...state.levels },
      curves: JSON.parse(JSON.stringify(state.curves)),
      locals: JSON.parse(JSON.stringify(state.locals)),
      groups: JSON.parse(JSON.stringify(state.groups)),
      space: state.space,
      enabled: { ...state.enabled },
    };
  }

  function saveParams() {
    downloadBlob(new Blob([JSON.stringify(paramsPayload(), null, 2)], { type: 'application/json' }), `tone-params-${stamp()}.json`);
  }

  function num(v, fallback, min, max) {
    const n = Number(v);
    if (!isFinite(n)) return fallback;
    return clamp(n, min, max);
  }

  function applyParamsPayload(d) {
    if (!d || typeof d !== 'object') return;
    const p = d.params || {};
    const next = { ...DEFAULTS };
    for (const c of CONTROLS) next[c.key] = Math.round(num(p[c.key], 0, -100, 100));
    state.params = next;

    const col = d.color || {};
    const nextColor = { ...DEFAULT_COLOR };
    for (const c of COLOR_CONTROLS) nextColor[c.key] = Math.round(num(col[c.key], 0, -100, 100));
    state.color = nextColor;

    const lv = d.levels || {};
    const levels = {
      inBlack: Math.round(num(lv.inBlack, 0, 0, 254)),
      inWhite: Math.round(num(lv.inWhite, 255, 1, 255)),
      gamma: num(lv.gamma, 1, 0.1, 9.99),
      outBlack: Math.round(num(lv.outBlack, 0, 0, 255)),
      outWhite: Math.round(num(lv.outWhite, 255, 0, 255)),
    };
    if (levels.inWhite <= levels.inBlack) levels.inWhite = Math.min(255, levels.inBlack + 1);
    state.levels = levels;

    if (d.curves) state.curves = normalizeCurves(d.curves);
    if (d.space === 'srgb' || d.space === 'linear') state.space = d.space;
    if (d.enabled && typeof d.enabled === 'object') {
      const en = defaultEnabled();
      for (const c of STAGE_TOGGLES) if (typeof d.enabled[c.key] === 'boolean') en[c.key] = d.enabled[c.key];
      state.enabled = en;
    }
    if (Array.isArray(d.locals)) {
      state.locals = normalizeLocals(d.locals);
      state.localSeq = Math.max(0, ...state.locals.map((a) => a.id));
      state.selectedLocal = state.locals.length ? state.locals[0].id : null;
      resetLocalCaches();
    }
    if (Array.isArray(d.groups)) {
      state.groups = normalizeGroups(d.groups);
      state.groupSeq = Math.max(0, ...state.groups.map((g) => g.id));
      const gids = new Set(state.groups.map((g) => g.id));
      for (const a of state.locals) {
        if (a.groupId != null && !gids.has(a.groupId)) a.groupId = null;
      }
    }

    const touched = CONTROLS.find((c) => state.params[c.key] !== 0);
    if (touched) state.active = touched.key;

    syncAllUI();
    render();
    pushHistory('载入参数');
  }

  function copyParams() {
    const text = JSON.stringify(paramsPayload(), null, 2);
    const done = () => {
      const btn = $('#copyBtn');
      if (!btn) return;
      const old = btn.textContent;
      btn.textContent = '已复制';
      setTimeout(() => (btn.textContent = old), 1200);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(fallback);
    } else {
      fallback();
    }
    function fallback() {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { /* ignore */ }
      document.body.removeChild(ta);
    }
  }

  /* ---------------- events ---------------- */

  function initEvents() {
    // 让画布可聚焦：插件 Shadow DOM 里的撤销快捷键依赖焦点留在面板内
    wrap.addEventListener('pointerdown', (e) => {
      const t = e.target;
      if (t && t.closest && t.closest('button, input, select, textarea, a, label')) return;
      try { viewCanvas.focus({ preventScroll: true }); } catch (err) { viewCanvas.focus(); }
    }, true);
    qsa('#viewSeg button').forEach((b) => {
      b.addEventListener('click', () => setView(b.dataset.view));
    });
    qsa('#overlaySeg button').forEach((b) => {
      b.addEventListener('click', () => setOverlay(b.dataset.overlay));
    });
    qsa('#zoomSeg button').forEach((b) => {
      b.addEventListener('click', () => {
        setZoom(b.dataset.zoom === 'fit' ? 'fit' : Number(b.dataset.zoom));
      });
    });
    qsa('#spaceSeg button').forEach((b) => {
      b.addEventListener('click', () => setSpace(b.dataset.space));
    });

    $('#undoBtn').addEventListener('click', undo);
    $('#redoBtn').addEventListener('click', redo);
    const adviceBtn = $('#adviceBtn');
    if (adviceBtn) adviceBtn.addEventListener('click', () => setTab('advice'));

    const exportBtn = $('#exportBtn');
    const exportMenu = $('#exportMenu');
    if (exportBtn && exportMenu) {
      let exportOpen = false;
      const setExportOpen = (open) => {
        exportOpen = open;
        exportMenu.hidden = !open;
        exportBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      };
      const onDocDown = (e) => {
        if (!exportOpen) return;
        const path = e.composedPath ? e.composedPath() : [];
        if (path.indexOf(exportBtn) >= 0 || path.indexOf(exportMenu) >= 0) return;
        setExportOpen(false);
      };
      exportBtn.addEventListener('click', () => setExportOpen(!exportOpen));
      exportMenu.addEventListener('click', (e) => {
        const item = e.target.closest('[data-format]');
        if (!item) return;
        setExportOpen(false);
        exportImage(item.dataset.format === 'png' ? 'png' : 'jpeg');
      });
      document.addEventListener('pointerdown', onDocDown, true);
    }

    $('#saveParamsBtn').addEventListener('click', saveParams);
    $('#loadParamsBtn').addEventListener('click', () => $('#paramsFile').click());
    $('#copyBtn').addEventListener('click', copyParams);

    $('#paramsFile').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          applyParamsPayload(JSON.parse(String(reader.result)));
        } catch (err) {
          toast('参数文件读取失败，请检查 JSON 格式');
        }
      };
      reader.readAsText(file);
    });

    $('#resetCurveBtn').addEventListener('click', () => {
      state.curves[state.curveChannel] = curvePoints();
      setCurveHint();
      drawCurve();
      render();
      pushHistory('复位曲线');
    });

    $('#showOrigHist').addEventListener('change', (e) => {
      state.showOrigHist = e.target.checked;
      drawHist();
    });

    $('#probeOn').addEventListener('change', (e) => {
      state.probeOn = e.target.checked;
      if (!state.probeOn) lastProbe = null;
      updateProbe();
    });

    window.addEventListener('blur', () => setRangePreview(false));

    $('#gpuToggle').addEventListener('change', (e) => {
      state.gpuUserSet = true;
      if (e.target.checked && !initGL()) {
        e.target.checked = false;
        state.gpu = false;
        toast('当前环境不支持 WebGL2，继续用 CPU 预览');
        return;
      }
      state.gpu = e.target.checked;
      render();
    });

    // 分割线拖动
    let dragging = false;
    const updateSplit = (clientX) => {
      const rect = viewCanvas.getBoundingClientRect();
      state.split = clamp((clientX - rect.left) / rect.width, 0.02, 0.98);
      drawView();
    };
    splitLine.addEventListener('pointerdown', (e) => {
      dragging = true;
      splitLine.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    splitLine.addEventListener('pointermove', (e) => {
      if (dragging) updateSplit(e.clientX);
    });
    splitLine.addEventListener('pointerup', () => { dragging = false; });
    splitLine.addEventListener('pointercancel', () => { dragging = false; });

    // 局部手柄 / 画笔 + 探针 + 放大后拖拽平移
    let pan = null;

    const localDown = (e) => {
      if (state.tab !== 'local' || e.button !== 0) return false;
      const sel = getSelectedLocal();
      if (!sel) return false;
      const pt = canvasPoint(e);
      lastCanvasPoint = { x: pt.x, y: pt.y };
      if (sel.type === 'brush') {
        brushStroke = { adjId: sel.id, stroke: beginBrushStroke(sel, pt.x, pt.y) };
        viewCanvas.setPointerCapture(e.pointerId);
        render();
        return true;
      }
      const hit = localHandleHit(sel, pt);
      if (!hit) return false;
      localDrag = { id: sel.id, mode: hit, last: { x: pt.x, y: pt.y } };
      viewCanvas.setPointerCapture(e.pointerId);
      return true;
    };

    const localMove = (e) => {
      if (!localDrag) return;
      const a = state.locals.find((x) => x.id === localDrag.id);
      if (!a) return;
      const pt = canvasPoint(e);
      if (a.type === 'linear') {
        if (localDrag.mode === 'a') {
          a.x1 = pt.x;
          a.y1 = pt.y;
        } else if (localDrag.mode === 'b') {
          a.x2 = pt.x;
          a.y2 = pt.y;
        } else {
          const dx = pt.x - localDrag.last.x;
          const dy = pt.y - localDrag.last.y;
          a.x1 = clamp01(a.x1 + dx);
          a.x2 = clamp01(a.x2 + dx);
          a.y1 = clamp01(a.y1 + dy);
          a.y2 = clamp01(a.y2 + dy);
          localDrag.last = { x: pt.x, y: pt.y };
        }
      } else if (a.type === 'radial') {
        if (localDrag.mode === 'center') {
          a.cx = pt.x;
          a.cy = pt.y;
        } else {
          const minSide = Math.min(srcW, srcH);
          const ang = a.angle || 0;
          const dx = (pt.x - a.cx) * srcW;
          const dy = (pt.y - a.cy) * srcH;
          if (localDrag.mode === 'edgex') {
            const u = dx * Math.cos(ang) + dy * Math.sin(ang);
            a.rx = clamp(Math.abs(u) / minSide, 0.02, 1.5);
          } else if (localDrag.mode === 'edgey') {
            const v = -dx * Math.sin(ang) + dy * Math.cos(ang);
            a.ry = clamp(Math.abs(v) / minSide, 0.02, 1.5);
          }
        }
      }
      invalidateMask(a.id);
      render();
    };

    viewCanvas.addEventListener('pointerdown', (e) => {
      if (localDown(e)) {
        e.preventDefault();
        return;
      }
      if (state.zoom === 'fit') return;
      pan = { x: e.clientX, y: e.clientY, sl: wrap.scrollLeft, st: wrap.scrollTop };
      viewCanvas.setPointerCapture(e.pointerId);
    });

    viewCanvas.addEventListener('pointermove', (e) => {
      const pt = canvasPoint(e);
      lastCanvasPoint = { x: pt.x, y: pt.y };
      if (localDrag) {
        localMove(e);
        e.preventDefault();
        return;
      }
      if (brushStroke) {
        const a = state.locals.find((x) => x.id === brushStroke.adjId);
        if (a && extendBrushStroke(a, brushStroke.stroke, pt.x, pt.y)) render();
        updateBrushCursor(e);
        return;
      }
      if (pan) {
        wrap.scrollLeft = pan.sl - (e.clientX - pan.x);
        wrap.scrollTop = pan.st - (e.clientY - pan.y);
        return;
      }
      updateBrushCursor(e);
      if (state.tab === 'local') return;
      if (!state.probeOn) return;
      const rect = viewCanvas.getBoundingClientRect();
      const x = clamp(Math.floor(((e.clientX - rect.left) / rect.width) * srcW), 0, srcW - 1);
      const y = clamp(Math.floor(((e.clientY - rect.top) / rect.height) * srcH), 0, srcH - 1);
      lastProbe = { x, y };
      updateProbe();
    });

    const endGesture = () => {
      if (localDrag) {
        localDrag = null;
        pushHistory('局部范围');
      }
      if (brushStroke) {
        brushStroke = null;
        pushHistory('画笔');
      }
      pan = null;
    };
    viewCanvas.addEventListener('pointerup', endGesture);
    viewCanvas.addEventListener('pointercancel', endGesture);
    viewCanvas.addEventListener('pointerleave', () => {
      lastProbe = null;
      probeEl.hidden = true;
      const cursor = $('#brushCursor');
      if (cursor) cursor.hidden = true;
    });

    // 载入图片
    const fileInput = $('#fileInput');
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) {
        pendingUserImage = true;
        loadFile(file);
      }
      fileInput.value = '';
    });

    wrap.addEventListener('dragover', (e) => {
      e.preventDefault();
      wrap.classList.add('dragover');
    });
    wrap.addEventListener('dragleave', () => wrap.classList.remove('dragover'));
    wrap.addEventListener('drop', (e) => {
      e.preventDefault();
      wrap.classList.remove('dragover');
      const file = e.dataTransfer.files && e.dataTransfer.files[0];
      if (file && file.type.startsWith('image/')) {
        pendingUserImage = true;
        loadFile(file);
      }
    });

    resizeObserver = new ResizeObserver(() => {
      if (disposed || !srcW) return;
      drawHist();
      drawWeights();
      if (state.tab === 'levels') drawLevels();
      if (state.tab === 'curve') drawCurve();
      if (state.tab === 'local' && state.localCurveOpen) drawLocalCurve();
      drawView();
    });
    resizeObserver.observe(root);

    // 双击画面快速切换原图 / 处理后
    viewCanvas.addEventListener('dblclick', () => {
      if (state.zoom !== 'fit') return;
      setView(state.view === 'after' ? 'before' : 'after');
    });

    // 撤销 / 重做
    keyTarget.addEventListener('keydown', (e) => {
      const meta = e.metaKey || e.ctrlKey;
      if (!meta) return;
      const key = e.key.toLowerCase();
      if (key === 'z') {
        e.preventDefault();
        e.shiftKey ? redo() : undo();
      } else if (key === 'y') {
        e.preventDefault();
        redo();
      }
    });
  }

  function loadFile(file) {
    const nameEl = $('#photoName');
    if (nameEl && file.name) nameEl.textContent = file.name;
    const reader = new FileReader();
    reader.onerror = () => toast('图片读取失败，请换一张试试');
    reader.onload = () => {
      const src = String(reader.result);
      if (options.onImage) {
        try { options.onImage(src, file.name); } catch (error) { console.warn('[tone-deck] onImage failed', error); }
      }
      loadImage(src);
    };
    reader.readAsDataURL(file);
  }

  /* ---------------- boot ---------------- */

  // 便于复现：可直接用 URL 带上参数，如 ?contrast=89&overlay=zones&view=after&tab=curve
  (function applyQuery() {
    const q = new URLSearchParams(query);
    for (const c of CONTROLS) {
      if (q.has(c.key)) {
        state.params[c.key] = clamp(Math.round(Number(q.get(c.key)) || 0), -100, 100);
      }
    }
    for (const c of COLOR_CONTROLS) {
      if (q.has(c.key)) state.color[c.key] = clamp(Math.round(Number(q.get(c.key)) || 0), -100, 100);
    }
    if (q.has('space')) state.space = q.get('space') === 'srgb' ? 'srgb' : 'linear';
    if (q.has('view') && ['before', 'split', 'after'].includes(q.get('view'))) state.view = q.get('view');
    if (q.has('overlay') && ['none', 'zones', 'weight', 'clip'].includes(q.get('overlay'))) state.overlay = q.get('overlay');
    if (q.has('split')) state.split = clamp(Number(q.get('split')) || 0.5, 0.02, 0.98);
    if (q.has('tab') && ['tone', 'color', 'levels', 'curve', 'local', 'advice'].includes(q.get('tab'))) state.tab = q.get('tab');
    if (q.has('zoom')) state.zoom = q.get('zoom') === 'fit' ? 'fit' : clamp(Number(q.get('zoom')) || 1, 0.25, 4);
    if (q.has('active') && CONTROLS.some((c) => c.key === q.get('active'))) {
      state.active = q.get('active');
    } else {
      const touched = CONTROLS.find((c) => state.params[c.key] !== 0);
      if (touched) state.active = touched.key;
    }

    qsa('#viewSeg button').forEach((b) => b.classList.toggle('on', b.dataset.view === state.view));
    qsa('#overlaySeg button').forEach((b) => b.classList.toggle('on', b.dataset.overlay === state.overlay));
    qsa('#spaceSeg button').forEach((b) => b.classList.toggle('on', b.dataset.space === state.space));
  })();

  buildSliders();
  buildColorSliders();
  buildLocalSliders();
  buildPresets();
  buildStageToggles();
  buildTabs();
  buildCurveChannels();
  curveInitEvents();
  levelsInitEvents();
  localInitEvents();
  localCurveInit();
  buildAdvisor();
  setTab(state.tab);
  syncControls();
  syncColorSliders();
  syncLevelsUI();
  syncCurveUI();
  syncLocalUI();
  initEvents();
  updateOverlayLegend();
  updateHistoryUI();

  // 控制台里可直接改参数，方便调试
  const api = {
    state,
    render,
    setParam,
    undo,
    redo,
    applyParamsPayload,
    paramsPayload,
    setView,
    setOverlay,
    setZoom,
    setTab,
    loadImage,
    pushHistory,
    advisor,
    analyze: imageMetrics,
    gpu,
    isInteractiveGpu: () => interactiveGpu,
    procPixel: (x, y) => {
      const d = procImageData.data;
      const i = ((y | 0) * srcW + (x | 0)) * 4;
      return [d[i], d[i + 1], d[i + 2]];
    },
    srcPixel: (x, y) => {
      const d = srcImageData.data;
      const i = ((y | 0) * srcW + (x | 0)) * 4;
      return [d[i], d[i + 1], d[i + 2]];
    },
  };

  root.__toneDebug = api;

  if (SAMPLE_IMAGE) {
    loadImage(SAMPLE_IMAGE);
  } else {
    dimsEl.textContent = '请载入图片';
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (frame) cancelAnimationFrame(frame);
    if (resizeObserver) resizeObserver.disconnect();
    try {
      if (gpu.gl) {
        const lose = gpu.gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
      }
    } catch (e) { /* ignore */ }
  }

  return { api, dispose };
}
