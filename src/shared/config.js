/*
 * Prime Video 中英双语字幕 — 共享配置
 *
 * 这个文件会被三种环境加载：
 *   1. content script（经典脚本，挂在 isolated world 的全局对象上）
 *   2. popup / options 页面（<script src>）
 *   3. background service worker（importScripts）
 * 因此这里不能用 ES module 语法，只能写入 globalThis。
 */
(function (root) {
  'use strict';

  const DEFAULTS = Object.freeze({
    enabled: true,

    // 'dual' = 中英双语；'zh' = 只显示中文；'en' = 只显示英文
    mode: 'dual',

    // 中文译文使用简体还是繁体
    zhVariant: 'zh-CN', // 'zh-CN' | 'zh-TW'

    // 两行字幕的上下顺序
    order: 'en-top', // 'en-top' | 'zh-top'

    // 字幕字号（以 720p 播放器高度为基准，会随播放器尺寸缩放）
    fontSize: 26,

    // 字幕距视频底部的距离（百分比）
    bottomOffset: 10,

    // 是否为每行字幕加半透明底色
    background: false,

    // 翻译引擎：'google' | 'openai' | 'deepl'
    engine: 'google',

    // OpenAI 兼容接口（OpenAI / DeepSeek / 本地 vLLM 等）
    openaiBaseUrl: 'https://api.openai.com/v1',
    openaiApiKey: '',
    openaiModel: 'gpt-4o-mini',

    // DeepL
    deeplApiKey: '',
    deeplTier: 'free', // 'free' | 'pro'

    // 在控制台输出调试日志
    debug: false
  });

  const STORAGE_KEY = 'settings';

  // 翻译缓存最多保留多少条（内容脚本的 localStorage）
  const CACHE_LIMIT = 1500;

  const MODES = ['dual', 'zh', 'en'];
  const ENGINES = ['google', 'openai', 'deepl'];

  function clampInt(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  }

  function oneOf(value, allowed, fallback) {
    return allowed.indexOf(value) >= 0 ? value : fallback;
  }

  function normalizeSettings(raw) {
    const s = Object.assign({}, DEFAULTS, raw || {});
    let baseUrl = String(s.openaiBaseUrl || DEFAULTS.openaiBaseUrl).trim();
    baseUrl = baseUrl.replace(/\/+$/, '');
    if (!baseUrl) baseUrl = DEFAULTS.openaiBaseUrl;

    return {
      enabled: s.enabled !== false,
      mode: oneOf(s.mode, MODES, DEFAULTS.mode),
      zhVariant: oneOf(s.zhVariant, ['zh-CN', 'zh-TW'], DEFAULTS.zhVariant),
      order: oneOf(s.order, ['en-top', 'zh-top'], DEFAULTS.order),
      fontSize: clampInt(s.fontSize, 12, 64, DEFAULTS.fontSize),
      bottomOffset: clampInt(s.bottomOffset, 0, 45, DEFAULTS.bottomOffset),
      background: !!s.background,
      engine: oneOf(s.engine, ENGINES, DEFAULTS.engine),
      openaiBaseUrl: baseUrl,
      openaiApiKey: String(s.openaiApiKey || '').trim(),
      openaiModel: String(s.openaiModel || '').trim() || DEFAULTS.openaiModel,
      deeplApiKey: String(s.deeplApiKey || '').trim(),
      deeplTier: oneOf(s.deeplTier, ['free', 'pro'], DEFAULTS.deeplTier),
      debug: !!s.debug
    };
  }

  function cacheKey(engine, target, text) {
    return engine + '|' + target + '|' + text;
  }

  root.PVDS = {
    DEFAULTS: DEFAULTS,
    STORAGE_KEY: STORAGE_KEY,
    CACHE_LIMIT: CACHE_LIMIT,
    MODES: MODES,
    ENGINES: ENGINES,
    normalizeSettings: normalizeSettings,
    cacheKey: cacheKey
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
