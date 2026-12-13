/*
 * 弹窗 / 设置页的 UI 测试与预览截图。
 *
 * 运行：node test/ui.test.js
 *
 * 做法：把 src/ 复制到临时目录，在 HTML 里注入一个 chrome.* 垫片 + 状态采集器，
 * 再用 headless Chrome 打开，检查控件是否被正确渲染、状态是否显示。
 * 同时把两张真实渲染截图输出到 docs/（README 会引用）。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].filter(Boolean);

const OUT_DIR = path.resolve(__dirname, 'out');
const DOCS_DIR = path.resolve(__dirname, '..', 'docs');

function findBrowser() {
  for (const candidate of CANDIDATES) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch (e) {
      /* ignore */
    }
  }
  return null;
}

const SETTINGS = {
  enabled: true,
  mode: 'dual',
  zhVariant: 'zh-CN',
  order: 'en-top',
  fontSize: 26,
  bottomOffset: 10,
  background: true,
  engine: 'google',
  openaiBaseUrl: 'https://api.openai.com/v1',
  openaiApiKey: '',
  openaiModel: 'gpt-4o-mini',
  deeplApiKey: '',
  deeplTier: 'free',
  debug: false
};

const STATUS = {
  enabled: true,
  mode: 'dual',
  engine: 'google',
  playerDetected: true,
  captionDetected: true,
  overlayVisible: true,
  translating: false,
  videoDetected: true,
  lastError: '',
  cacheSize: 12,
  nativeHidden: true
};

/*
 * 垫片 + 状态采集：控件值（select.value / checkbox.checked / aria-checked）
 * 不会反映到序列化后的 HTML 属性里，所以每 150ms 读一次写进 #ui-state。
 */
function shimScript() {
  return [
    '<script>',
    '(function () {',
    '  const SETTINGS = ' + JSON.stringify(SETTINGS) + ';',
    '  const STATUS = ' + JSON.stringify(STATUS) + ';',
    '  window.chrome = {',
    '    runtime: {',
    '      id: "test-extension",',
    '      lastError: undefined,',
    '      openOptionsPage: function () {},',
    '      onMessage: { addListener: function () {} },',
    '      sendMessage: function (message, callback) { if (callback) callback({ ok: true, text: "ok" }); }',
    '    },',
    '    storage: {',
    '      sync: {',
    '        get: function (key, callback) {',
    '          const result = {};',
    '          result[key] = SETTINGS;',
    '          if (callback) { callback(result); return undefined; }',
    '          return Promise.resolve(result);',
    '        },',
    '        set: function (value, callback) {',
    '          if (callback) { callback(); return undefined; }',
    '          return Promise.resolve();',
    '        }',
    '      },',
    '      onChanged: { addListener: function () {} }',
    '    },',
    '    tabs: {',
    '      query: function (queryInfo, callback) {',
    '        const tabs = [{ id: 1, url: "https://www.primevideo.com/detail/0TEST", active: true }];',
    '        if (callback) callback(tabs);',
    '        return Promise.resolve(tabs);',
    '      },',
    '      sendMessage: function (tabId, message, callback) {',
    '        if (callback) callback(STATUS);',
    '      }',
    '    }',
    '  };',
    '',
    '  function text(id) {',
    '    const node = document.getElementById(id);',
    '    return node ? node.textContent.trim() : null;',
    '  }',
    '',
    '  function checkedValues(containerId) {',
    '    const box = document.getElementById(containerId);',
    '    if (!box) return [];',
    '    return Array.prototype.slice.call(box.querySelectorAll("button[data-value]"))',
    '      .filter(function (button) { return button.getAttribute("aria-checked") === "true"; })',
    '      .map(function (button) { return button.dataset.value; });',
    '  }',
    '',
    '  function snapshot() {',
    '    const state = {',
    '      statusBadge: text("statusBadge"),',
    '      statusText: text("statusText"),',
    '      modeChecked: checkedValues("mode"),',
    '      engineChecked: checkedValues("engines"),',
    '      order: (document.getElementById("order") || {}).value || null,',
    '      engine: (document.getElementById("engine") || {}).value || null,',
    '      zhVariant: (document.getElementById("zhVariant") || {}).value || null,',
    '      mode: (document.getElementById("mode") || {}).value || null,',
    '      fontSize: (document.getElementById("fontSize") || {}).value || null,',
    '      fontSizeOut: text("fontSizeOut"),',
    '      bottomOffset: (document.getElementById("bottomOffset") || {}).value || null,',
    '      background: document.getElementById("background") ? document.getElementById("background").checked : null,',
    '      debug: document.getElementById("debug") ? document.getElementById("debug").checked : null,',
    '      openaiHidden: document.getElementById("openaiDetail") ? document.getElementById("openaiDetail").hidden : null,',
    '      deeplHidden: document.getElementById("deeplDetail") ? document.getElementById("deeplDetail").hidden : null,',
    '      engineHint: text("engineHint"),',
    '      bodyHeight: document.body.scrollHeight,',
    '      ready: document.readyState',
    '    };',
    '    let pre = document.getElementById("ui-state");',
    '    if (!pre) {',
    '      pre = document.createElement("pre");',
    '      pre.id = "ui-state";',
    '      pre.style.display = "none";',
    '      document.body.appendChild(pre);',
    '    }',
    '    pre.textContent = JSON.stringify(state);',
    '  }',
    '',
    '  setInterval(snapshot, 150);',
    '  document.addEventListener("DOMContentLoaded", function () { setTimeout(snapshot, 50); });',
    '})();',
    '</script>',
    ''
  ].join('\n');
}

function browserArgs(profile, extra) {
  return [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    '--mute-audio',
    '--user-data-dir=' + profile,
    '--virtual-time-budget=4000'
  ].concat(extra);
}

function runBrowser(browser, args, timeout) {
  return spawnSync(browser, args, {
    encoding: 'utf8',
    timeout: timeout || 120000,
    maxBuffer: 64 * 1024 * 1024
  });
}

function saveDebug(name, result) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, name + '.html'), result.stdout || '', 'utf8');
  fs.writeFileSync(path.join(OUT_DIR, name + '.stderr.txt'), result.stderr || '', 'utf8');
}

function assertNoConsoleErrors(stderr, label) {
  const errors = String(stderr || '')
    .split(/\r?\n/)
    .filter(function (line) {
      return /Uncaught|ERROR:CONSOLE/.test(line) && !/favicon/.test(line);
    });
  assert.strictEqual(errors.length, 0, label + ' 控制台有错误：\n' + errors.join('\n'));
}

function readUiState(html, label) {
  const match = html.match(/<pre id="ui-state"[^>]*>([\s\S]*?)<\/pre>/);
  assert.ok(match, label + ' 应输出控件状态');
  const json = match[1]
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
  return JSON.parse(json);
}

function testPopup(browser, extRoot, profile) {
  const page = pathToFileURL(path.join(extRoot, 'popup', 'popup.html')).href;
  const dump = runBrowser(browser, browserArgs(profile, ['--dump-dom', page]));
  saveDebug('popup', dump);
  const html = dump.stdout || '';
  assert.ok(html, '弹窗页面应有输出');
  assertNoConsoleErrors(dump.stderr, '弹窗');

  const state = readUiState(html, '弹窗');
  assert.strictEqual(state.statusBadge, '双语字幕显示中', '状态应显示“双语字幕显示中”，实际：' + state.statusBadge);
  assert.deepStrictEqual(state.modeChecked, ['dual'], '显示方式应选中“中英双语”');
  assert.strictEqual(state.order, 'en-top');
  assert.strictEqual(state.fontSize, '26');
  assert.strictEqual(state.fontSizeOut, '26');
  assert.strictEqual(state.background, true);
  assert.strictEqual(state.engine, 'google');
  assert.strictEqual(state.zhVariant, 'zh-CN');

  const shot = path.join(DOCS_DIR, 'popup.png');
  runBrowser(browser, browserArgs(profile, ['--window-size=352,600', '--screenshot=' + shot, page]));
  assert.ok(fs.existsSync(shot) && fs.statSync(shot).size > 5000, '应生成有效的弹窗截图');
  console.log('ok popup（截图 docs/popup.png）');
}

function testOptions(browser, extRoot, profile) {
  const page = pathToFileURL(path.join(extRoot, 'options', 'options.html')).href;
  const dump = runBrowser(browser, browserArgs(profile, ['--dump-dom', page]));
  saveDebug('options', dump);
  const html = dump.stdout || '';
  assert.ok(html, '设置页应有输出');
  assertNoConsoleErrors(dump.stderr, '设置页');

  const state = readUiState(html, '设置页');
  assert.deepStrictEqual(state.engineChecked, ['google'], '引擎应选中 Google 翻译');
  assert.strictEqual(state.openaiHidden, true, '未选择 OpenAI 时其配置区应隐藏');
  assert.strictEqual(state.deeplHidden, true, '未选择 DeepL 时其配置区应隐藏');
  assert.strictEqual(state.mode, 'dual');
  assert.strictEqual(state.order, 'en-top');
  assert.strictEqual(state.fontSize, '26');
  assert.strictEqual(state.background, true);
  assert.strictEqual(state.debug, false);
  assert.ok(state.bodyHeight > 900, '设置页内容应完整渲染，实际高度 ' + state.bodyHeight);

  const shot = path.join(DOCS_DIR, 'options.png');
  runBrowser(browser, browserArgs(profile, ['--window-size=1000,1600', '--screenshot=' + shot, page]));
  assert.ok(fs.existsSync(shot) && fs.statSync(shot).size > 5000, '应生成有效的设置页截图');
  console.log('ok options（截图 docs/options.png）');
}

function main() {
  const browser = findBrowser();
  if (!browser) {
    console.log('跳过 UI 测试：没有找到 Chrome/Edge（可用 CHROME_PATH 指定路径）');
    return;
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pvd-ui-'));
  const extRoot = path.join(tmpRoot, 'src');
  fs.cpSync(path.resolve(__dirname, '..', 'src'), extRoot, { recursive: true });

  const marker = '<script src="../shared/config.js"></script>';
  ['popup', 'options'].forEach(function (folder) {
    const file = path.join(extRoot, folder, folder + '.html');
    const original = fs.readFileSync(file, 'utf8');
    assert.ok(original.indexOf(marker) !== -1, folder + '.html 应引用共享配置');
    fs.writeFileSync(file, original.replace(marker, shimScript() + '  ' + marker), 'utf8');
  });

  fs.mkdirSync(DOCS_DIR, { recursive: true });
  const profile = path.join(tmpRoot, 'profile');
  testPopup(browser, extRoot, profile);
  testOptions(browser, extRoot, profile);
  console.log('\n全部 UI 测试通过');
}

try {
  main();
} catch (error) {
  console.error('UI 测试失败：', error && error.message ? error.message : error);
  process.exitCode = 1;
}
