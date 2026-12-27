/*
 * Prime Video 中英双语字幕 — 弹窗
 */
(function () {
  'use strict';

  const PVDS = globalThis.PVDS;
  const DEFAULT_SETTINGS = PVDS.DEFAULTS;
  const STORAGE_KEY = PVDS.STORAGE_KEY;
  const normalizeSettings = PVDS.normalizeSettings;

  const el = {};

  function $(id) {
    return document.getElementById(id);
  }

  function cacheDom() {
    [
      'enabled', 'status', 'statusBadge', 'statusText', 'mode', 'order',
      'fontSize', 'fontSizeOut', 'bottomOffset', 'bottomOffsetOut',
      'background', 'engine', 'zhVariant', 'engineHint', 'enableCaptions',
      'openOptions'
    ].forEach(function (id) {
      el[id] = $(id);
    });
  }

  let settings = normalizeSettings(DEFAULT_SETTINGS);
  let saveTimer = 0;

  function renderSettings() {
    el.enabled.checked = !!settings.enabled;

    el.mode.querySelectorAll('button').forEach(function (button) {
      button.setAttribute('aria-checked', button.dataset.value === settings.mode ? 'true' : 'false');
    });

    el.order.value = settings.order;
    el.fontSize.value = String(settings.fontSize);
    el.fontSizeOut.textContent = String(settings.fontSize);
    el.bottomOffset.value = String(settings.bottomOffset);
    el.bottomOffsetOut.textContent = String(settings.bottomOffset);
    el.background.checked = !!settings.background;
    el.engine.value = settings.engine;
    el.zhVariant.value = settings.zhVariant === 'zh-TW' ? 'zh-TW' : 'zh-CN';
    renderEngineHint();
  }

  function maskKey(key) {
    const value = String(key || '').trim();
    if (!value) return '未填写';
    if (value.length <= 8) return '已填写';
    return value.slice(0, 3) + '…' + value.slice(-4);
  }

  function renderEngineHint() {
    let text = '';
    let warn = false;
    if (settings.engine === 'openai') {
      text = settings.openaiApiKey
        ? 'OpenAI 兼容接口：' + (settings.openaiModel || DEFAULT_SETTINGS.openaiModel) + '，Key ' + maskKey(settings.openaiApiKey)
        : '还没有填写 API Key，请点下方「翻译设置」。';
      warn = !settings.openaiApiKey;
    } else if (settings.engine === 'deepl') {
      text = settings.deeplApiKey
        ? 'DeepL：' + (settings.deeplTier === 'pro' ? '专业版' : '免费版') + '，Key ' + maskKey(settings.deeplApiKey)
        : '还没有填写 DeepL API Key，请点下方「翻译设置」。';
      warn = !settings.deeplApiKey;
    } else {
      text = 'Google 翻译免费端点：无需配置，有网络即可用；长视频建议另配 API 引擎更稳。';
      warn = false;
    }
    el.engineHint.textContent = text;
    el.engineHint.classList.toggle('warn', warn);
  }

  function persist() {
    const payload = {};
    payload[STORAGE_KEY] = settings;
    return new Promise(function (resolve) {
      chrome.storage.sync.set(payload, function () {
        void chrome.runtime.lastError;
        resolve();
      });
    });
  }

  function commit() {
    renderEngineHint();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      persist().catch(function () {
        /* ignore */
      });
    }, 120);
  }

  function setMode(mode) {
    if (settings.mode === mode) return;
    settings = normalizeSettings(Object.assign({}, settings, { mode: mode }));
    el.mode.querySelectorAll('button').forEach(function (button) {
      button.setAttribute('aria-checked', button.dataset.value === mode ? 'true' : 'false');
    });
    commit();
  }

  function activeTab() {
    return new Promise(function (resolve) {
      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        resolve(tabs && tabs[0] ? tabs[0] : null);
      });
    });
  }

  function sendToTab(tabId, message) {
    return new Promise(function (resolve) {
      try {
        chrome.tabs.sendMessage(tabId, message, function (response) {
          const err = chrome.runtime.lastError;
          resolve(err ? null : response);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  function setBadge(kind, badgeText, statusText) {
    el.statusBadge.className = 'badge' + (kind ? ' ' + kind : '');
    el.statusBadge.textContent = badgeText;
    el.statusText.textContent = statusText;
    el.statusText.title = statusText;
  }

  async function refreshStatus() {
    const tab = await activeTab();
    const url = (tab && tab.url) || '';

    if (!/^https?:\/\/(www\.)?(primevideo\.com|amazon\.[a-z.]+)/i.test(url)) {
      setBadge('', '未在播放页', '打开 Prime Video 视频页后这里会显示实时状态');
      el.enableCaptions.disabled = true;
      return;
    }

    const status = tab && tab.id ? await sendToTab(tab.id, { type: 'getStatus' }) : null;
    if (!status) {
      setBadge('warn', '等待加载', '页面还没加载完，或插件刚更新过；请按 F5 刷新视频页');
      el.enableCaptions.disabled = false;
      return;
    }

    el.enableCaptions.disabled = false;

    if (!status.enabled) {
      setBadge('', '已暂停', '插件当前处于关闭状态');
      return;
    }
    if (!status.playerDetected) {
      setBadge('warn', '找播放器', '还没有检测到 Prime Video 播放器，请打开一个视频');
      return;
    }
    if (status.overlayVisible) {
      setBadge('ok', '双语字幕显示中', '最近一句字幕已翻译并显示');
      return;
    }
    if (status.captionDetected && status.translating) {
      setBadge('ok', '翻译中', '原生字幕还在显示，译文马上替换');
      return;
    }
    if (status.captionDetected) {
      setBadge('ok', '字幕已检测', '等待下一句字幕');
      return;
    }
    setBadge('warn', '未检测到字幕', '在播放器里按 C 键开启字幕，或点下面「帮我开启字幕」');
  }

  function bind() {
    el.enabled.addEventListener('change', function () {
      settings = normalizeSettings(Object.assign({}, settings, { enabled: el.enabled.checked }));
      commit();
    });

    el.mode.addEventListener('click', function (event) {
      const button = event.target.closest('button[data-value]');
      if (!button) return;
      setMode(button.dataset.value);
    });

    el.mode.addEventListener('keydown', function (event) {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const values = ['dual', 'zh', 'en'];
      const index = values.indexOf(settings.mode);
      const next = values[(index + (event.key === 'ArrowRight' ? 1 : values.length - 1)) % values.length];
      setMode(next);
      const button = el.mode.querySelector('button[data-value="' + next + '"]');
      if (button) button.focus();
      event.preventDefault();
    });

    el.order.addEventListener('change', function () {
      settings = normalizeSettings(Object.assign({}, settings, { order: el.order.value }));
      commit();
    });

    el.fontSize.addEventListener('input', function () {
      el.fontSizeOut.textContent = el.fontSize.value;
      settings = normalizeSettings(Object.assign({}, settings, { fontSize: Number(el.fontSize.value) }));
      commit();
    });

    el.bottomOffset.addEventListener('input', function () {
      el.bottomOffsetOut.textContent = el.bottomOffset.value;
      settings = normalizeSettings(Object.assign({}, settings, { bottomOffset: Number(el.bottomOffset.value) }));
      commit();
    });

    el.background.addEventListener('change', function () {
      settings = normalizeSettings(Object.assign({}, settings, { background: el.background.checked }));
      commit();
    });

    el.engine.addEventListener('change', function () {
      settings = normalizeSettings(Object.assign({}, settings, { engine: el.engine.value }));
      commit();
    });

    el.zhVariant.addEventListener('change', function () {
      settings = normalizeSettings(Object.assign({}, settings, { zhVariant: el.zhVariant.value }));
      commit();
    });

    el.enableCaptions.addEventListener('click', async function () {
      const tab = await activeTab();
      if (!tab || !tab.id) return;
      const res = await sendToTab(tab.id, { type: 'enableCaptions' });
      if (!res) {
        setBadge('warn', '无法操作', '请先按 F5 刷新 Prime Video 页面，让插件注入');
        return;
      }
      setBadge('warn', '已发送', '如果字幕还没出来，请手动按 C 键');
    });

    el.openOptions.addEventListener('click', function () {
      chrome.runtime.openOptionsPage();
    });
  }

  async function init() {
    cacheDom();
    bind();

    try {
      const stored = await chrome.storage.sync.get(STORAGE_KEY);
      settings = normalizeSettings(stored && stored[STORAGE_KEY]);
    } catch (e) {
      settings = normalizeSettings(DEFAULT_SETTINGS);
    }
    renderSettings();

    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'sync' || !changes[STORAGE_KEY]) return;
      settings = normalizeSettings(changes[STORAGE_KEY].newValue);
      renderSettings();
    });

    refreshStatus();
    setInterval(refreshStatus, 1200);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
