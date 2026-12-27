/*
 * Prime Video 中英双语字幕 — 设置页
 */
(function () {
  'use strict';

  const PVDS = globalThis.PVDS;
  const DEFAULTS = PVDS.DEFAULTS;
  const STORAGE_KEY = PVDS.STORAGE_KEY;
  const normalizeSettings = PVDS.normalizeSettings;

  const el = {};

  function $(id) {
    return document.getElementById(id);
  }

  const MASKED = '••••••••';

  function cacheDom() {
    [
      'engines', 'openaiDetail', 'deeplDetail', 'openaiBaseUrl', 'openaiApiKey',
      'openaiModel', 'deeplTier', 'deeplApiKey', 'mode', 'order', 'zhVariant',
      'fontSize', 'fontSizeOut', 'bottomOffset', 'bottomOffsetOut', 'background',
      'debug', 'testBtn', 'clearCacheBtn', 'resetBtn', 'testOut', 'toast'
    ].forEach(function (id) {
      el[id] = $(id);
    });
  }

  let settings = normalizeSettings(DEFAULTS);
  let saveTimer = 0;
  let toastTimer = 0;
  let secretTouched = { openaiApiKey: false, deeplApiKey: false };

  function toast(message, type) {
    el.toast.textContent = message;
    el.toast.style.borderColor = type === 'bad' ? 'rgba(255,107,107,.6)' : '';
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.toast.classList.remove('show');
    }, 2800);
  }

  function setSecretInput(input, value) {
    if (!input) return;
    if (value) {
      input.value = value;
      input.dataset.present = '1';
    } else {
      input.value = '';
      delete input.dataset.present;
    }
  }

  function render() {
    el.engines.querySelectorAll('button[data-value]').forEach(function (button) {
      button.setAttribute('aria-checked', button.dataset.value === settings.engine ? 'true' : 'false');
    });
    el.openaiDetail.hidden = settings.engine !== 'openai';
    el.deeplDetail.hidden = settings.engine !== 'deepl';

    el.openaiBaseUrl.value = settings.openaiBaseUrl || '';
    el.openaiModel.value = settings.openaiModel || '';
    el.deeplTier.value = settings.deeplTier === 'pro' ? 'pro' : 'free';

    if (!secretTouched.openaiApiKey) setSecretInput(el.openaiApiKey, settings.openaiApiKey);
    if (!secretTouched.deeplApiKey) setSecretInput(el.deeplApiKey, settings.deeplApiKey);

    el.mode.value = settings.mode;
    el.order.value = settings.order;
    el.zhVariant.value = settings.zhVariant === 'zh-TW' ? 'zh-TW' : 'zh-CN';
    el.fontSize.value = String(settings.fontSize);
    el.fontSizeOut.textContent = String(settings.fontSize);
    el.bottomOffset.value = String(settings.bottomOffset);
    el.bottomOffsetOut.textContent = String(settings.bottomOffset);
    el.background.checked = !!settings.background;
    el.debug.checked = !!settings.debug;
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
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      persist().catch(function () {
        /* ignore */
      });
    }, 120);
  }

  function update(patch, options) {
    const silent = !!(options && options.silent);
    settings = normalizeSettings(Object.assign({}, settings, patch));
    if (!silent) persist().catch(function () {
      /* ignore */
    });
    return settings;
  }

  function readKeyField() {
    const value = String(el.openaiApiKey.value || '').trim();
    return value === MASKED ? '' : value;
  }

  function bind() {
    el.engines.addEventListener('click', function (event) {
      const button = event.target.closest('button[data-value]');
      if (!button) return;
      settings = normalizeSettings(Object.assign({}, settings, { engine: button.dataset.value }));
      persist();
      render();
    });

    el.openaiBaseUrl.addEventListener('change', function () {
      update({ openaiBaseUrl: el.openaiBaseUrl.value.trim() || DEFAULTS.openaiBaseUrl });
    });

    el.openaiModel.addEventListener('change', function () {
      update({ openaiModel: el.openaiModel.value.trim() || DEFAULTS.openaiModel });
    });

    el.openaiApiKey.addEventListener('input', function () {
      secretTouched.openaiApiKey = true;
      update({ openaiApiKey: readKeyField() });
    });

    el.deeplApiKey.addEventListener('input', function () {
      secretTouched.deeplApiKey = true;
      update({ deeplApiKey: String(el.deeplApiKey.value || '').trim() });
    });

    el.deeplTier.addEventListener('change', function () {
      update({ deeplTier: el.deeplTier.value });
    });

    document.querySelectorAll('button[data-toggle]').forEach(function (button) {
      button.addEventListener('click', function () {
        const input = $(button.dataset.toggle);
        if (!input) return;
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        button.textContent = show ? '隐藏' : '显示';
      });
    });

    el.mode.addEventListener('change', function () {
      update({ mode: el.mode.value });
    });

    el.order.addEventListener('change', function () {
      update({ order: el.order.value });
    });

    el.zhVariant.addEventListener('change', function () {
      update({ zhVariant: el.zhVariant.value });
    });

    el.fontSize.addEventListener('input', function () {
      el.fontSizeOut.textContent = el.fontSize.value;
      update({ fontSize: Number(el.fontSize.value) });
    });

    el.bottomOffset.addEventListener('input', function () {
      el.bottomOffsetOut.textContent = el.bottomOffset.value;
      update({ bottomOffset: Number(el.bottomOffset.value) });
    });

    el.background.addEventListener('change', function () {
      update({ background: el.background.checked });
    });

    el.debug.addEventListener('change', function () {
      update({ debug: el.debug.checked });
    });

    el.testBtn.addEventListener('click', runTest);

    el.clearCacheBtn.addEventListener('click', clearCache);

    el.resetBtn.addEventListener('click', async function () {
      settings = normalizeSettings(DEFAULTS);
      secretTouched = { openaiApiKey: false, deeplApiKey: false };
      await persist();
      render();
      toast('已恢复默认设置');
    });
  }

  function showTestOutput(text, kind) {
    el.testOut.hidden = false;
    el.testOut.textContent = text;
    el.testOut.classList.toggle('ok', kind === 'ok');
    el.testOut.classList.toggle('bad', kind === 'bad');
  }

  function connectionErrorMessage(message) {
    if (/Extension context invalidated/i.test(message)) {
      return '这个设置页是在插件更新前打开的，请关闭并重新打开设置页后再试';
    }
    if (/Could not establish connection|Receiving end does not exist/i.test(message)) {
      return '插件后台还没就绪；若一直失败，请到 chrome://extensions 点刷新后重新打开设置页';
    }
    return message;
  }

  function sendMessageOnce(message) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage(message, function (response) {
          const err = chrome.runtime.lastError;
          resolve(err ? { ok: false, error: err.message } : response);
        });
      } catch (e) {
        resolve({ ok: false, error: String((e && e.message) || e) });
      }
    });
  }

  async function sendMessage(message) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await sendMessageOnce(message);
      if (response && response.ok) return response;
      const error = String((response && response.error) || '');
      const transient = /Could not establish connection|Receiving end does not exist/i.test(error);
      if (transient && attempt < 2) {
        await new Promise(function (resolve) {
          setTimeout(resolve, attempt === 0 ? 300 : 700);
        });
        continue;
      }
      return { ok: false, error: connectionErrorMessage(error || '未知错误') };
    }
    return { ok: false, error: '插件后台暂时没有响应，请稍后重试' };
  }

  async function runTest() {
    await persist();
    const sample = {
      google: ['Never gonna give you up, never gonna let you down.', 'en'],
      openai: ['今夜は月がきれいですね。', 'zh-CN'],
      deepl: ['今夜は月がきれいですね。', 'zh-CN']
    }[settings.engine] || ['Hello there.', 'zh-CN'];

    el.testBtn.disabled = true;
    showTestOutput('正在调用 ' + settings.engine + ' 翻译示例台词…');
    const started = Date.now();
    const response = await sendMessage({ type: 'translate', text: sample[0], target: sample[1] });
    const cost = ((Date.now() - started) / 1000).toFixed(1);

    el.testBtn.disabled = false;

    if (response && response.ok) {
      showTestOutput(
        '成功（' + cost + ' 秒，引擎 ' + (response.engine || settings.engine) + '）\n' +
        '原文：' + sample[0] + '\n' +
        '译文：' + response.text,
        'ok'
      );
      toast('翻译服务可用');
    } else {
      showTestOutput('失败（' + cost + ' 秒）\n' + ((response && response.error) || '未知错误'), 'bad');
      toast('翻译失败，请检查设置', 'bad');
    }
  }

  async function clearCache() {
    const tabs = await new Promise(function (resolve) {
      chrome.tabs.query({}, function (result) {
        resolve(result || []);
      });
    });

    let count = 0;
    await Promise.all(tabs.map(function (tab) {
      if (!tab || !tab.id) return Promise.resolve();
      return new Promise(function (resolve) {
        try {
          chrome.tabs.sendMessage(tab.id, { type: 'clearCache' }, function () {
            void chrome.runtime.lastError;
            count += 1;
            resolve();
          });
        } catch (e) {
          resolve();
        }
      });
    }));

    toast('已通知 ' + count + ' 个页面清空字幕缓存');
  }

  async function init() {
    cacheDom();
    bind();

    try {
      const stored = await chrome.storage.sync.get(STORAGE_KEY);
      settings = normalizeSettings(stored && stored[STORAGE_KEY]);
    } catch (e) {
      settings = normalizeSettings(DEFAULTS);
    }
    render();

    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'sync' || !changes[STORAGE_KEY]) return;
      settings = normalizeSettings(changes[STORAGE_KEY].newValue);
      if (!secretTouched.openaiApiKey) setSecretInput(el.openaiApiKey, settings.openaiApiKey);
      if (!secretTouched.deeplApiKey) setSecretInput(el.deeplApiKey, settings.deeplApiKey);
      el.engines.querySelectorAll('button[data-value]').forEach(function (button) {
        button.setAttribute('aria-checked', button.dataset.value === settings.engine ? 'true' : 'false');
      });
      el.openaiDetail.hidden = settings.engine !== 'openai';
      el.deeplDetail.hidden = settings.engine !== 'deepl';
      el.mode.value = settings.mode;
      el.order.value = settings.order;
      el.zhVariant.value = settings.zhVariant === 'zh-TW' ? 'zh-TW' : 'zh-CN';
      el.fontSize.value = String(settings.fontSize);
      el.fontSizeOut.textContent = String(settings.fontSize);
      el.bottomOffset.value = String(settings.bottomOffset);
      el.bottomOffsetOut.textContent = String(settings.bottomOffset);
      el.background.checked = !!settings.background;
      el.debug.checked = !!settings.debug;
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
