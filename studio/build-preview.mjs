import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name) => readFileSync(join(here, name), 'utf8');

const markup = read('markup.html');
const css = read('studio.css');
const sample = read('../sample-data.js');
const mount = read('mount.js');

const page = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>提色台 · Tone Deck</title>
<style>
html, body { margin: 0; height: 100%; background: #111214; }
${css}
</style>
</head>
<body>
<div class="td-root" id="root">${markup}</div>
<script>${sample}</script>
<script>${mount}</script>
<script>
mountStudio(document.getElementById('root'), window.SAMPLE_IMAGE, { keyTarget: document, query: location.search });
</script>
</body>
</html>
`;

writeFileSync(join(here, 'preview.html'), page);
console.log(`preview.html written: ${page.length} bytes`);

const shadowPage = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>提色台 · Shadow Preview</title>
<style>html, body { margin: 0; height: 100%; background: #111214; }</style>
</head>
<body>
<div id="host" style="height:100%"></div>
<script>${sample}</script>
<script>${mount}</script>
<script>
const host = document.getElementById('host');
const shadow = host.attachShadow({ mode: 'open' });
const style = document.createElement('style');
style.textContent = ${JSON.stringify(css)};
const wrap = document.createElement('div');
wrap.className = 'td-root';
wrap.innerHTML = ${JSON.stringify(markup)};
shadow.append(style, wrap);
window.__dispose = mountStudio(wrap, window.SAMPLE_IMAGE, { keyTarget: shadow, query: location.search }).dispose;
</script>
</body>
</html>
`;
writeFileSync(join(here, 'preview-shadow.html'), shadowPage);
console.log(`preview-shadow.html written: ${shadowPage.length} bytes`);
