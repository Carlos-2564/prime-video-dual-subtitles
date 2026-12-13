/*
 * 后台翻译逻辑的单元测试（不依赖浏览器扩展环境）。
 *
 * 运行：node test/background.test.js
 *
 * 用假的 fetch 验证三种引擎的请求形状、响应解析和错误处理，
 * 这样不用真的去请求外部服务就能发现接口用错的问题。
 */
'use strict';

const path = require('path');
const assert = require('assert');

const MOCK_SETTINGS = {
  enabled: true,
  mode: 'dual',
  zhVariant: 'zh-CN',
  order: 'en-top',
  fontSize: 26,
  bottomOffset: 10,
  background: false,
  engine: 'google',
  openaiBaseUrl: 'https://api.openai.com/v1',
  openaiApiKey: '',
  openaiModel: 'gpt-4o-mini',
  deeplApiKey: '',
  deeplTier: 'free',
  debug: false
};

const calls = [];
let currentSettings = Object.assign({}, MOCK_SETTINGS);
let nextResponse = null;
let messageListener = null;

global.importScripts = function (relativePath) {
  const target = path.resolve(__dirname, '..', 'src', relativePath);
  delete require.cache[target];
  require(target);
};

global.fetch = async function (url, init) {
  calls.push({ url: String(url), init: init || {} });
  if (typeof nextResponse === 'function') return nextResponse(String(url), init);
  return nextResponse;
};

global.chrome = {
  runtime: {
    onMessage: { addListener: function (fn) { messageListener = fn; } },
    onInstalled: { addListener: function () {} }
  },
  storage: {
    sync: {
      get: async function () {
        const out = {};
        out.settings = currentSettings;
        return out;
      },
      set: async function () {}
    }
  }
};

require(path.resolve(__dirname, '..', 'src', 'background.js'));

assert.ok(typeof messageListener === 'function', '后台应注册 onMessage 监听器');

function send(message) {
  return new Promise(function (resolve) {
    const keepAlive = messageListener(message, {}, resolve);
    assert.strictEqual(keepAlive, true, '异步翻译必须返回 true 以保持消息通道');
  });
}

function jsonResponse(body, status) {
  return {
    ok: (status || 200) < 400,
    status: status || 200,
    json: async function () { return body; }
  };
}

async function testGoogle() {
  currentSettings = Object.assign({}, MOCK_SETTINGS, { engine: 'google' });
  calls.length = 0;
  nextResponse = jsonResponse([[['Hello world', '你好，世界', null, null]], null, 'en']);

  const res = await send({ type: 'translate', text: '你好，世界', target: 'en' });
  assert.strictEqual(res.ok, true, 'google 应成功');
  assert.strictEqual(res.text, 'Hello world');

  const url = new URL(calls[0].url);
  assert.strictEqual(url.hostname, 'translate.googleapis.com');
  assert.strictEqual(url.searchParams.get('client'), 'gtx');
  assert.strictEqual(url.searchParams.get('sl'), 'auto');
  assert.strictEqual(url.searchParams.get('tl'), 'en');
  assert.strictEqual(url.searchParams.get('q'), '你好，世界');
  assert.strictEqual(calls[0].init.method, 'GET');
  console.log('ok google');
}

async function testGoogleMultiSentence() {
  currentSettings = Object.assign({}, MOCK_SETTINGS, { engine: 'google' });
  calls.length = 0;
  nextResponse = jsonResponse([[
    ['Line one. ', '第一句', null, null],
    ['Line two.', '第二句', null, null]
  ]]);
  const res = await send({ type: 'translate', text: '第一句\n第二句', target: 'en' });
  assert.strictEqual(res.text, 'Line one. Line two.');
  console.log('ok google multi-sentence');
}

async function testGoogleFailure() {
  currentSettings = Object.assign({}, MOCK_SETTINGS, { engine: 'google' });
  nextResponse = jsonResponse({}, 429);
  const res = await send({ type: 'translate', text: 'hi', target: 'zh-CN' });
  assert.strictEqual(res.ok, false);
  assert.ok(/429/.test(res.error), '错误信息应包含状态码，实际：' + res.error);
  console.log('ok google failure');
}

async function testOpenAI() {
  currentSettings = Object.assign({}, MOCK_SETTINGS, {
    engine: 'openai',
    openaiApiKey: 'sk-test-123',
    openaiBaseUrl: 'https://api.deepseek.com/v1/',
    openaiModel: 'deepseek-chat'
  });
  calls.length = 0;
  nextResponse = jsonResponse({ choices: [{ message: { content: '  Hello there  ' } }] });

  const res = await send({ type: 'translate', text: '你好', target: 'en' });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.text, 'Hello there');

  assert.strictEqual(calls[0].url, 'https://api.deepseek.com/v1/chat/completions');
  assert.strictEqual(calls[0].init.method, 'POST');
  assert.strictEqual(calls[0].init.headers.Authorization, 'Bearer sk-test-123');
  const body = JSON.parse(calls[0].init.body);
  assert.strictEqual(body.model, 'deepseek-chat');
  assert.strictEqual(body.temperature, 0);
  assert.ok(body.messages[1].content === '你好');
  console.log('ok openai');
}

async function testOpenAIMissingKey() {
  currentSettings = Object.assign({}, MOCK_SETTINGS, { engine: 'openai', openaiApiKey: '' });
  const res = await send({ type: 'translate', text: '你好', target: 'en' });
  assert.strictEqual(res.ok, false);
  assert.ok(/API Key/.test(res.error), '应提示缺少 API Key，实际：' + res.error);
  console.log('ok openai missing key');
}

async function testLocalOllama() {
  currentSettings = Object.assign({}, MOCK_SETTINGS, {
    engine: 'openai',
    openaiApiKey: '',
    openaiBaseUrl: 'http://localhost:11434/v1',
    openaiModel: 'qwen2.5:7b'
  });
  calls.length = 0;
  nextResponse = jsonResponse({ choices: [{ message: { content: ' Hello  ' } }] });

  const res = await send({ type: 'translate', text: '你好', target: 'en' });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.text, 'Hello');
  assert.strictEqual(calls[0].url, 'http://localhost:11434/v1/chat/completions');
  assert.ok(!('Authorization' in calls[0].init.headers), '本地模型不应发送 Authorization 头');
  console.log('ok openai local ollama');
}

async function testDeepL() {
  currentSettings = Object.assign({}, MOCK_SETTINGS, {
    engine: 'deepl',
    deeplApiKey: 'secret:fx',
    deeplTier: 'free'
  });
  calls.length = 0;
  nextResponse = jsonResponse({ translations: [{ text: 'Hello' }] });

  const res = await send({ type: 'translate', text: '你好', target: 'zh-TW' });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.text, 'Hello');
  assert.ok(calls[0].url.startsWith('https://api-free.deepl.com/v2/translate'));
  assert.strictEqual(calls[0].init.headers.Authorization, 'DeepL-Auth-Key secret:fx');
  const params = new URLSearchParams(calls[0].init.body);
  assert.strictEqual(params.get('target_lang'), 'ZH-HANT');
  assert.strictEqual(params.get('text'), '你好');
  console.log('ok deepl');
}

async function testEmptyText() {
  const res = await send({ type: 'translate', text: '   ', target: 'en' });
  assert.strictEqual(res.ok, false);
  assert.ok(/没有需要翻译的文本/.test(res.error));
  console.log('ok empty text');
}

async function testNetworkError() {
  currentSettings = Object.assign({}, MOCK_SETTINGS, { engine: 'google' });
  nextResponse = function () {
    throw new TypeError('Failed to fetch');
  };
  const res = await send({ type: 'translate', text: 'hi', target: 'zh-CN' });
  assert.strictEqual(res.ok, false);
  assert.ok(/无法连接翻译服务/.test(res.error), '实际：' + res.error);
  console.log('ok network error');
}

(async function () {
  await testGoogle();
  await testGoogleMultiSentence();
  await testGoogleFailure();
  await testOpenAI();
  await testOpenAIMissingKey();
  await testLocalOllama();
  await testDeepL();
  await testEmptyText();
  await testNetworkError();
  console.log('\n全部后台测试通过');
})().catch(function (error) {
  console.error('测试失败：', error);
  process.exitCode = 1;
});
