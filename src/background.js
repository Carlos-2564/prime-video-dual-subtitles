/*
 * Prime Video 中英双语字幕 — 后台 service worker
 *
 * 内容脚本不直接发翻译请求：扩展的 host_permissions 只覆盖 Prime Video，
 * 这里的 fetch 不受 CORS 限制，也不需要给任何翻译站开权限。
 *
 * 支持的引擎：
 *   google —— Google 翻译免费网页端点（默认，无需配置）
 *   openai —— OpenAI 兼容的 /chat/completions（OpenAI、DeepSeek、Kimi、本地 Ollama 等）
 *   deepl  —— DeepL API（免费版 / 专业版）
 */
importScripts('shared/config.js');

const PVDS = globalThis.PVDS;
const DEFAULTS = PVDS.DEFAULTS;
const normalizeSettings = PVDS.normalizeSettings;

const GOOGLE_CLIENT = 'gtx';
const REQUEST_TIMEOUT_MS = 20000;
const MAX_CHARS = 3000;

// 浏览器没有 “no-preference” 之外的系统语言；不指定时让 Google 自动判断源语言。
const TARGET_LOCALES = {
  en: 'en',
  'zh-CN': 'zh-CN',
  'zh-TW': 'zh-TW'
};

async function getSettings() {
  const stored = await chrome.storage.sync.get(PVDS.STORAGE_KEY);
  return normalizeSettings(stored && stored[PVDS.STORAGE_KEY]);
}

class TranslateError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TranslateError';
  }
}

async function fetchWithTimeout(url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(function () {
    controller.abort();
  }, timeoutMs || REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, Object.assign({}, init, { signal: controller.signal }));
  } finally {
    clearTimeout(timer);
  }
}

function parseGoogleBody(body) {
  // 正常形状：[[["译文","原文",null,null,...], ...], ...]
  if (!Array.isArray(body) || !Array.isArray(body[0])) {
    throw new TranslateError('Google 翻译返回了无法识别的数据');
  }
  const parts = [];
  for (const sentence of body[0]) {
    if (Array.isArray(sentence) && typeof sentence[0] === 'string') {
      parts.push(sentence[0]);
    }
  }
  return parts.join('').trim();
}

async function translateGoogle(text, target) {
  const locale = TARGET_LOCALES[target] || target || 'en';
  const query =
    'https://translate.googleapis.com/translate_a/single' +
    '?client=' + GOOGLE_CLIENT +
    '&sl=auto' +
    '&tl=' + encodeURIComponent(locale) +
    '&dt=t' +
    '&ie=UTF-8' +
    '&oe=UTF-8' +
    '&q=' + encodeURIComponent(text);

  const response = await fetchWithTimeout(query, {
    method: 'GET',
    credentials: 'omit',
    cache: 'no-store'
  });

  if (!response.ok) {
    throw new TranslateError('Google 翻译请求失败（HTTP ' + response.status + '），可稍后重试或在设置里换用其它翻译引擎');
  }

  const body = await response.json();
  const out = parseGoogleBody(body);
  if (!out) throw new TranslateError('Google 翻译返回空结果');
  return out;
}

async function translateOpenAI(text, target, settings) {
  const apiKey = String(settings.openaiApiKey || '').trim();
  const base = String(settings.openaiBaseUrl || DEFAULTS.openaiBaseUrl).trim().replace(/\/+$/, '');
  // 本地模型（Ollama / LM Studio 等）通常不需要 Key，地址是 localhost 时允许留空。
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(base);
  if (!apiKey && !isLocal) {
    throw new TranslateError('还没有填写 OpenAI 兼容接口的 API Key，请点扩展图标 → 设置');
  }
  const url = base + '/chat/completions';
  const targetName =
    target === 'zh-TW' ? '繁體中文（台灣用語）' :
    target === 'zh-CN' ? '简体中文' :
    'English';

  const payload = {
    model: String(settings.openaiModel || DEFAULTS.openaiModel).trim(),
    temperature: 0,
    max_tokens: 400,
    messages: [
      {
        role: 'system',
        content:
          'You are a professional subtitle translator. Translate the user\'s subtitle line into ' +
          targetName + '. Keep the meaning, tone and names exactly; do not add explanations, ' +
          'notes or quotation marks. Output only the translation.'
      },
      { role: 'user', content: text }
    ]
  };

  const response = await fetchWithTimeout(url, {
    method: 'POST',
    credentials: 'omit',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {})
    },
    body: JSON.stringify(payload)
  }, 60000); // 本地模型首次加载可能较慢，给足 60 秒

  if (!response.ok) {
    let detail = '';
    try {
      const errBody = await response.json();
      detail = (errBody && errBody.error && (errBody.error.message || errBody.error.type)) || '';
    } catch (e) {
      /* 响应不是 JSON */
    }
    throw new TranslateError(
      'OpenAI 兼容接口返回 HTTP ' + response.status + (detail ? '：' + detail : '')
    );
  }

  const body = await response.json();
  const choice = body && body.choices && body.choices[0];
  const content = choice && choice.message && choice.message.content;
  const out = String(content || '').trim();
  if (!out) throw new TranslateError('OpenAI 兼容接口返回空结果');
  return out;
}

async function translateDeepL(text, target, settings) {
  const apiKey = String(settings.deeplApiKey || '').trim();
  if (!apiKey) {
    throw new TranslateError('还没有填写 DeepL API Key，请点扩展图标 → 设置');
  }

  const host = settings.deeplTier === 'pro' ? 'https://api.deepl.com' : 'https://api-free.deepl.com';
  const params = new URLSearchParams();
  params.set('text', text);
  params.set('target_lang', target === 'zh-TW' ? 'ZH-HANT' : 'ZH-HANS');

  const response = await fetchWithTimeout(host + '/v2/translate', {
    method: 'POST',
    credentials: 'omit',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'DeepL-Auth-Key ' + apiKey
    },
    body: params.toString()
  });

  if (!response.ok) {
    let detail = '';
    try {
      const errBody = await response.json();
      detail = (errBody && errBody.message) || '';
    } catch (e) {
      /* 响应不是 JSON */
    }
    throw new TranslateError(
      'DeepL 请求失败（HTTP ' + response.status + '）' + (detail ? '：' + detail : '') +
      '；免费版 Key 请确认使用的是 free 接口'
    );
  }

  const body = await response.json();
  const first = body && body.translations && body.translations[0];
  const out = first && String(first.text || '').trim();
  if (!out) throw new TranslateError('DeepL 返回空结果');
  return out;
}

function normalizeTarget(target) {
  if (target === 'zh' || target === 'zh-CN' || target === 'zh-TW' || target === 'en') return target;
  return 'en';
}

async function translate(text, target) {
  const source = String(text || '').slice(0, MAX_CHARS).trim();
  if (!source) throw new TranslateError('没有需要翻译的文本');

  const settings = await getSettings();
  const engine = settings.engine;
  const want = normalizeTarget(target);

  let translated;
  if (engine === 'openai') {
    translated = await translateOpenAI(source, want, settings);
  } else if (engine === 'deepl') {
    translated = await translateDeepL(source, want, settings);
  } else {
    translated = await translateGoogle(source, want);
  }

  return { text: translated, engine: engine };
}

function toErrorMessage(error) {
  if (!error) return '未知错误';
  if (error.name === 'AbortError') return '翻译请求超时，请检查网络或代理';
  const message = String(error.message || error);
  if (/Failed to fetch|NetworkError|Load failed/i.test(message)) {
    return '无法连接翻译服务，请检查网络或代理设置';
  }
  return message;
}

chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (!message || typeof message !== 'object') return undefined;
  if (message.type !== 'translate') return undefined;

  translate(message.text, message.target)
    .then(function (result) {
      sendResponse({ ok: true, text: result.text, engine: result.engine });
    })
    .catch(function (error) {
      console.warn('[PVD] translate failed', error);
      sendResponse({ ok: false, error: toErrorMessage(error) });
    });

  // 返回 true 保持消息通道，等 Promise 结束后再 sendResponse
  return true;
});

// 首次安装时写入一份默认设置，打开 popup 时读取到的就是完整配置。
chrome.runtime.onInstalled.addListener(function (details) {
  if (details.reason !== 'install' && details.reason !== 'update') return;
  chrome.storage.sync.get(PVDS.STORAGE_KEY).then(function (stored) {
    if (stored && stored[PVDS.STORAGE_KEY]) return undefined;
    const payload = {};
    payload[PVDS.STORAGE_KEY] = DEFAULTS;
    return chrome.storage.sync.set(payload);
  }).catch(function () {
    /* ignore */
  });
});
