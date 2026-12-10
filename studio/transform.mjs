import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', 'app.js'), 'utf8');
let out = src;

const must = (from, to) => {
  if (!out.includes(from)) throw new Error(`transform anchor missing: ${from.slice(0, 60)}`);
  out = out.replace(from, to);
};

must(`(() => {\n  'use strict';`, `function mountStudio(root, SAMPLE_IMAGE, options) {\n  'use strict';\n  options = options || {};\n\n  const $ = (sel) => root.querySelector(sel);\n  const qsa = (sel) => Array.from(root.querySelectorAll(sel));\n  const activeEl = () => root.activeElement || (root.ownerDocument && root.ownerDocument.activeElement);\n  const keyTarget = options.keyTarget || root;\n  const query = options.query || '';\n  let disposed = false;\n  let resizeObserver = null;`);

must(`  const $ = (sel) => document.querySelector(sel);\n`, '');

out = out.replaceAll('document.querySelectorAll(', 'qsa(');
out = out.replaceAll('document.activeElement', 'activeEl()');

must(`    window.addEventListener('resize', () => {\n      drawHist();`, `    resizeObserver = new ResizeObserver(() => {\n      if (disposed || !srcW) return;\n      drawHist();`);
must(`      drawView();\n    });\n\n    // 双击画面快速切换原图 / 处理后`, `      drawView();\n    });\n    resizeObserver.observe(root);\n\n    // 双击画面快速切换原图 / 处理后`);

must(`    document.addEventListener('keydown', (e) => {`, `    keyTarget.addEventListener('keydown', (e) => {`);
must(`    const q = new URLSearchParams(location.search);`, `    const q = new URLSearchParams(query);`);
must(`    const { ctx, w, h } = resizeChart(histCanvas, 150);`, `    const { ctx, w, h } = resizeChart(histCanvas);`);
must(`    const { ctx, w, h } = resizeChart(weightsCanvas, 104);`, `    const { ctx, w, h } = resizeChart(weightsCanvas);`);

// Keep the compact weight scope neutral: the original sheet fades to near-white.
out = out.replace("bg.addColorStop(0, 'rgba(12, 22, 26, 0.9)');", "bg.addColorStop(0, 'rgba(13, 15, 17, 0.98)');");
out = out.replace("bg.addColorStop(1, 'rgba(214, 226, 227, 0.14)');", "bg.addColorStop(1, 'rgba(216, 166, 74, 0.07)');");
out = out.replace("g.addColorStop(0, 'rgba(230, 178, 115, 0.42)');", "g.addColorStop(0, 'rgba(216, 166, 74, 0.16)');");
out = out.replace("g.addColorStop(1, 'rgba(230, 178, 115, 0.03)');", "g.addColorStop(1, 'rgba(216, 166, 74, 0.01)');");
must(`  window.__toneDebug = {`, `  const api = {`);
must(`  if (window.SAMPLE_IMAGE) {\n    loadImage(window.SAMPLE_IMAGE);`, `  root.__toneDebug = api;\n\n  if (SAMPLE_IMAGE) {\n    loadImage(SAMPLE_IMAGE);`);
out = out.replace(`    applyParamsPayload,\n    pushHistory,`, `    applyParamsPayload,\n    paramsPayload,\n    setView,\n    setOverlay,\n    setZoom,\n    setTab,\n    loadImage,\n    pushHistory,`);

must(`      applyZoom();\n      syncAllUI();\n      render();\n    };`, `      applyZoom();\n      syncAllUI();\n      render();\n      if (options.onReady) {\n        const ready = options.onReady;\n        options.onReady = null;\n        try { ready(); } catch (error) { console.warn('[tone-deck] onReady failed', error); }\n      }\n    };`);

must(`  function loadFile(file) {\n    const url = URL.createObjectURL(file);\n    loadImage(url);\n    setTimeout(() => URL.revokeObjectURL(url), 4000);\n  }`, `  function loadFile(file) {\n    const nameEl = $('#photoName');\n    if (nameEl && file.name) nameEl.textContent = file.name;\n    const reader = new FileReader();\n    reader.onerror = () => toast('图片读取失败，请换一张试试');\n    reader.onload = () => {\n      const src = String(reader.result);\n      if (options.onImage) {\n        try { options.onImage(src, file.name); } catch (error) { console.warn('[tone-deck] onImage failed', error); }\n      }\n      loadImage(src);\n    };\n    reader.readAsDataURL(file);\n  }`);

must(`  if (SAMPLE_IMAGE) {\n    loadImage(SAMPLE_IMAGE);\n  } else {\n    dimsEl.textContent = '请载入图片';\n  }\n})();\n`, `  if (SAMPLE_IMAGE) {\n    loadImage(SAMPLE_IMAGE);\n  } else {\n    dimsEl.textContent = '请载入图片';\n  }\n\n  function dispose() {\n    if (disposed) return;\n    disposed = true;\n    if (frame) cancelAnimationFrame(frame);\n    if (resizeObserver) resizeObserver.disconnect();\n    try {\n      if (gpu.gl) {\n        const lose = gpu.gl.getExtension('WEBGL_lose_context');\n        if (lose) lose.loseContext();\n      }\n    } catch (e) { /* ignore */ }\n  }\n\n  return { api, dispose };\n}\n`);

// Sanity: no global document lookups left except element creation/body/execCommand.
const leftovers = out.split('\n').filter((line) => /document\./.test(line));
for (const line of leftovers) {
  console.log('document line:', line.trim());
}

writeFileSync(join(here, 'mount.js'), out);
console.log(`mount.js written: ${out.length} bytes`);
