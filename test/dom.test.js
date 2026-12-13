/*
 * 内容脚本的 DOM 集成测试。
 *
 * 运行：node test/dom.test.js
 *
 * 用 headless Chrome 打开 test/mock.html（模拟 Prime Video 播放器 DOM +
 * chrome.* 垫片），等虚拟时间推进后把 DOM 打出来，检查：
 *   1. 英文 / 德文 / 日文 / 中文 四种原文字幕都产出“英文 + 中文”两行；
 *   2. 原文已经是中文时不会把中文再翻一遍（中文行就是原文）；
 *   3. 德文等拉丁字母语言不能被当成英文，英文行必须是翻译结果；
 *   4. 覆盖层出现后原生字幕节点被隐藏。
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

function decodeEntities(text) {
  return String(text)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&amp;/g, '&');
}

function readPre(html, id) {
  const re = new RegExp('<pre id="' + id + '"[^>]*>([\\s\\S]*?)</pre>');
  const match = html.match(re);
  return match ? decodeEntities(match[1]) : null;
}

function run() {
  const browser = findBrowser();
  if (!browser) {
    console.log('跳过 DOM 测试：没有找到 Chrome/Edge（可用 CHROME_PATH 指定路径）');
    return;
  }

  const page = pathToFileURL(path.resolve(__dirname, 'mock.html')).href;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pvd-chrome-'));
  const started = Date.now();

  const result = spawnSync(
    browser,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      '--mute-audio',
      '--user-data-dir=' + profile,
      '--virtual-time-budget=12000',
      '--dump-dom',
      page
    ],
    { encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024 }
  );

  const html = result.stdout || '';
  if (!html) {
    console.error(result.stderr);
    throw new Error('headless Chrome 没有输出 DOM');
  }

  assert.ok(
    /<html[^>]*class="[^"]*pvd-hide-native/.test(html),
    '覆盖层出现后 <html> 应带 pvd-hide-native'
  );

  const traceRaw = readPre(html, 'pvd-trace');
  assert.ok(traceRaw, '应该记录到覆盖层渲染轨迹');
  const trace = JSON.parse(traceRaw);
  assert.ok(trace.length >= 4, '至少应出现四种字幕的渲染结果，实际：' + trace.length);

  const normalize = function (value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  };

  const entries = trace.map(function (item) {
    return { en: normalize(item.en), zh: normalize(item.zh) };
  });

  const english = entries.find(function (item) {
    return /Hello there/.test(item.zh) && /^Hello there/.test(item.en);
  });
  assert.ok(english, '英文原文字幕：英文行应为原文、中文行应为翻译；实际：' + JSON.stringify(entries));
  assert.ok(/^ZH:Hello there/.test(english.zh), '英文原文的中文行应是翻译结果');

  const german = entries.find(function (item) {
    return /Guten Abend/.test(item.en) && /Guten Abend/.test(item.zh);
  });
  assert.ok(german, '德文原文字幕：英文和中文都应来自翻译；实际：' + JSON.stringify(entries));
  assert.ok(/^EN:Guten Abend/.test(german.en), '德文原文的英文行必须是翻译结果，不能是德文原文；实际：' + german.en);
  assert.ok(/^ZH:Guten Abend/.test(german.zh), '德文原文的中文行应是翻译结果；实际：' + german.zh);

  const japanese = entries.find(function (item) {
    return /月がきれい/.test(item.en) && /月がきれい/.test(item.zh);
  });
  assert.ok(japanese, '日文原文字幕：英文和中文都应来自翻译；实际：' + JSON.stringify(entries));
  assert.ok(/^EN:/.test(japanese.en) && /^ZH:/.test(japanese.zh), '日文原文时应同时翻译出两种语言');

  const chinese = entries.find(function (item) {
    return /^这是一句中文字幕/.test(item.zh) && /这是一句中文字幕/.test(item.en);
  });
  assert.ok(chinese, '中文原文字幕：中文行应为原文、英文行应为翻译；实际：' + JSON.stringify(entries));
  assert.ok(/^EN:/.test(chinese.en), '中文原文的英文行应是翻译结果');

  const statusRaw = readPre(html, 'pvd-test-output');
  assert.ok(statusRaw, '应该记录到最终状态');
  const status = JSON.parse(statusRaw);
  assert.strictEqual(status.nativeHidden, true);
  assert.strictEqual(status.overlayExists, true);
  assert.ok(status.messages >= 3, '应发出翻译请求，实际：' + status.messages);
  assert.ok(/^EN:/.test(status.en) || /Hello there/.test(status.en), '最终英文行不应为空');

  // 覆盖层应定位在播放器内部（1280x720 的播放器，水平居中）
  const boxMatch = html.match(/<div class="pvd-box" style="left: ([\d.]+)px; top: ([\d.]+)px; width: ([\d.]+)px;/);
  assert.ok(boxMatch, '覆盖层应有定位样式');
  const left = Number(boxMatch[1]);
  const top = Number(boxMatch[2]);
  assert.ok(left > 0 && left < 1280, '覆盖层水平位置应在播放器内，实际 ' + left);
  assert.ok(top > 300 && top < 720, '覆盖层应位于播放器下半部分，实际 ' + top);

  console.log('ok dom：' + trace.length + ' 种字幕渲染，用时 ' + ((Date.now() - started) / 1000).toFixed(1) + 's');
  console.log(JSON.stringify(entries, null, 0));
}

try {
  run();
  console.log('\n全部 DOM 测试通过');
} catch (error) {
  console.error('DOM 测试失败：', error && error.message ? error.message : error);
  process.exitCode = 1;
}
