// 静态检查扩展结构：manifest 引用的文件是否齐全、页面有没有重复 id、
// script/link 引用的本地资源是否存在。纯 Node，无依赖。
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
const errors = [];

function need(rel, what) {
  const abs = join(src, rel);
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    errors.push(`${what} 指向的文件不存在：src/${rel}`);
    return null;
  }
  return abs;
}

function needAbs(abs, what) {
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    errors.push(`${what} 指向的文件不存在：${relative(src, abs) || abs}`);
    return null;
  }
  return abs;
}

const manifestText = readFileSync(join(src, 'manifest.json'), 'utf8');
const manifest = JSON.parse(manifestText);

if (manifest.manifest_version !== 3) errors.push('manifest_version 必须是 3');
if (!manifest.name || !manifest.version) errors.push('缺少 name 或 version');
if (manifest.default_locale && !existsSync(join(src, '_locales'))) {
  errors.push('声明了 default_locale 但没有 _locales 目录');
}

need(manifest.background?.service_worker, 'background.service_worker');
need(manifest.action?.default_popup, 'action.default_popup');
need(manifest.options_ui?.page, 'options_ui.page');
for (const [size, rel] of Object.entries(manifest.icons || {})) {
  const abs = need(rel, `icons.${size}`);
  if (abs) {
    const buf = readFileSync(abs);
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    if (w !== Number(size) || h !== Number(size)) {
      errors.push(`icons.${size} 实际尺寸是 ${w}x${h}`);
    }
  }
}

const seenHosts = new Set();
for (const cs of manifest.content_scripts || []) {
  if (!Array.isArray(cs.matches) || !cs.matches.length) errors.push('content_scripts 缺少 matches');
  for (const m of cs.matches || []) seenHosts.add(m);
  for (const f of [...(cs.js || []), ...(cs.css || [])]) need(f, 'content_scripts 资源');
}
if (![...seenHosts].some((m) => m.includes('primevideo.com'))) errors.push('content_scripts 未匹配 primevideo.com');
if (![...seenHosts].some((m) => m.includes('amazon.'))) errors.push('content_scripts 未匹配 amazon.*');

// 检查 html 页面：重复 id、本地 script/link 是否存在
function checkHtml(rel) {
  const abs = join(src, rel);
  if (!existsSync(abs)) return;
  const html = readFileSync(abs, 'utf8');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dup.length) errors.push(`${rel} 存在重复 id：${[...new Set(dup)].join(', ')}`);

  for (const m of html.matchAll(/<script[^>]+src="([^"]+)"/g)) {
    if (/^(https?:)?\/\//.test(m[1])) continue;
    needAbs(join(src, dirname(rel), m[1]), `${rel} 的 script`);
  }
  for (const m of html.matchAll(/<link[^>]+href="([^"]+)"/g)) {
    if (/^(https?:)?\/\//.test(m[1]) || m[1].startsWith('data:')) continue;
    needAbs(join(src, dirname(rel), m[1]), `${rel} 的 stylesheet`);
  }
}

for (const rel of [manifest.action?.default_popup, manifest.options_ui?.page]) {
  if (rel) checkHtml(rel);
}

// manifest 里出现的脚本，确认不是空文件
for (const f of [manifest.background?.service_worker]) {
  if (f && existsSync(join(src, f)) && readFileSync(join(src, f), 'utf8').trim().length < 50) {
    errors.push(`src/${f} 内容异常（过短）`);
  }
}

const jsCount = readdirSync(join(src), { recursive: true })
  .map(String)
  .filter((f) => f.endsWith('.js')).length;

if (errors.length) {
  console.error('结构检查失败：\n- ' + errors.join('\n- '));
  process.exit(1);
}
console.log(`ok verify：manifest 引用完整，${jsCount} 个脚本，页面无重复 id`);
