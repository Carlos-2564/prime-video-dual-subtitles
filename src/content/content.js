/*
 * Prime Video 中英双语字幕 — 内容脚本
 *
 * 思路：
 *   1. Prime Video 网页播放器会把当前字幕文本渲染到 DOM 里的
 *      .atvwebplayersdk-captions-text 节点（外层通常是 .f35bt6a，
 *      整个播放器在 #dv-web-player 里）。我们只读取这个节点，
 *      不碰视频解密、不碰 DRM。
 *   2. 把读到的文本按需翻译成英文和中文（源文本已经是其中一种时跳过）。
 *   3. 用自己的两行覆盖层显示 “英文 + 中文”，并把原生字幕隐藏，
 *      避免重叠。原生字幕会一直保留到我们的译文准备好，所以不会黑屏。
 *
 * 依赖：src/shared/config.js（需先于本文件加载）。
 */
(function () {
  'use strict';

  if (globalThis.__PVD_CONTENT_LOADED__) return;
  globalThis.__PVD_CONTENT_LOADED__ = true;

  const PVDS = globalThis.PVDS;
  if (!PVDS) {
    console.warn('[PVD] PVDS 未加载，内容脚本退出');
    return;
  }

  const DEFAULTS = PVDS.DEFAULTS;
  const STORAGE_KEY = PVDS.STORAGE_KEY;
  const CACHE_LIMIT = PVDS.CACHE_LIMIT;
  const normalizeSettings = PVDS.normalizeSettings;
  const cacheKey = PVDS.cacheKey;

  const TICK_MS = 220;
  const MAX_SOURCE_CHARS = 800;
  const CACHE_STORE = 'pvd.cache.v1';
  const PLAYER_SELECTOR = '#dv-web-player';
  const CAPTION_SELECTORS = [
    '.atvwebplayersdk-captions-text',
    '[class*="captions-text"]'
  ];

  const state = {
    settings: normalizeSettings(null),
    overlay: null,
    video: null,
    lastSource: '',
    lastPair: null,
    seq: 0,
    everSawCaption: false,
    lastCaptionAt: 0,
    lastHintAt: 0,
    startedAt: Date.now(),
    lastError: '',
    lastErrorToastAt: 0,
    toastTimer: 0,
    translating: 0,
    cache: new Map(),
    inflight: new Map(),
    cacheSaveTimer: 0,
    nativeHidden: false,
    timer: 0
  };

  const hasChrome = (function () {
    try {
      return typeof chrome !== 'undefined' && !!chrome.runtime && !!chrome.runtime.id;
    } catch (e) {
      return false;
    }
  })();

  function log() {
    if (!state.settings.debug) return;
    try {
      console.log.apply(console, ['[PVD]'].concat(Array.prototype.slice.call(arguments)));
    } catch (e) {
      /* ignore */
    }
  }

  /* ------------------------------------------------------------------ *
   * 翻译缓存（localStorage，按站点隔离）
   * ------------------------------------------------------------------ */

  function loadCache() {
    try {
      const raw = localStorage.getItem(CACHE_STORE);
      if (!raw) return;
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return;
      for (const item of arr) {
        if (Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'string') {
          state.cache.set(item[0], item[1]);
        }
      }
      log('cache loaded', state.cache.size);
    } catch (e) {
      /* localStorage 不可用（隐私模式等），忽略 */
    }
  }

  function scheduleCacheSave() {
    if (state.cacheSaveTimer) return;
    state.cacheSaveTimer = setTimeout(function () {
      state.cacheSaveTimer = 0;
      saveCache();
    }, 1200);
  }

  function saveCache() {
    try {
      const arr = Array.from(state.cache.entries()).slice(-CACHE_LIMIT);
      localStorage.setItem(CACHE_STORE, JSON.stringify(arr));
    } catch (e) {
      /* 配额或隐私模式，忽略 */
    }
  }

  function cacheGet(key) {
    if (!state.cache.has(key)) return null;
    const value = state.cache.get(key);
    // LRU：命中后移到末尾
    state.cache.delete(key);
    state.cache.set(key, value);
    return value;
  }

  function cacheSet(key, value) {
    state.cache.set(key, value);
    while (state.cache.size > CACHE_LIMIT) {
      const oldest = state.cache.keys().next().value;
      state.cache.delete(oldest);
    }
    scheduleCacheSave();
  }

  /* ------------------------------------------------------------------ *
   * 设置读写
   * ------------------------------------------------------------------ */

  function readSettings() {
    return new Promise(function (resolve) {
      try {
        if (!hasChrome || !chrome.storage || !chrome.storage.sync) {
          resolve(state.settings);
          return;
        }
        chrome.storage.sync.get(STORAGE_KEY, function (obj) {
          void chrome.runtime.lastError;
          resolve(normalizeSettings(obj && obj[STORAGE_KEY]));
        });
      } catch (e) {
        resolve(state.settings);
      }
    });
  }

  function writeSettings(next) {
    state.settings = normalizeSettings(next);
    applySettings();
    try {
      if (hasChrome && chrome.storage && chrome.storage.sync) {
        const payload = {};
        payload[STORAGE_KEY] = state.settings;
        chrome.storage.sync.set(payload, function () {
          void chrome.runtime.lastError;
        });
      }
    } catch (e) {
      /* ignore */
    }
  }

  function updateSettings(patch) {
    writeSettings(Object.assign({}, state.settings, patch));
  }

  /* ------------------------------------------------------------------ *
   * 文本工具
   * ------------------------------------------------------------------ */

  const RE_CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
  const RE_KANA = /[\u3040-\u30ff\u31f0-\u31ff]/;
  const RE_HANGUL = /[\uac00-\ud7af]/;
  const RE_LETTER = /\p{L}/u;
  const RE_LATIN = /[A-Za-z]/;
  // 英语里不会出现的拉丁字母（ä ö ü ß é ñ …），用来兜住「德语却被当成英语」的误判。
  const RE_NONASCII_LATIN = /[\u00c0-\u024f\u1e00-\u1eff]/;

  function classify(text) {
    if (!RE_LETTER.test(text)) return 'none';
    const hasKana = RE_KANA.test(text);
    const hasHangul = RE_HANGUL.test(text);
    const hasCjk = RE_CJK.test(text);
    if (hasKana || hasHangul) return 'other';
    if (hasCjk) return 'zh';
    if (RE_LATIN.test(text)) return 'en';
    return 'other';
  }

  /**
   * 判断这句字幕原本是什么语言。优先用 Chrome 自带的本地语言检测（CLD），
   * 只有它是英文/中文时才复用原文；德文、法文等拉丁字母语言必须走翻译，
   * 不能再按「含拉丁字母 = 英文」处理。返回 'en' | 'zh' | 'other' | 'none'。
   */
  function detectSourceLang(text) {
    return new Promise(function (resolve) {
      const rough = classify(text);
      if (rough === 'none') {
        resolve('none');
        return;
      }
      let detector = null;
      try {
        detector = hasChrome && chrome.i18n && chrome.i18n.detectLanguage;
      } catch (e) {
        detector = null;
      }
      if (typeof detector !== 'function') {
        // 没有检测能力时宁可多翻一次，也不要拿原文冒充英文。
        resolve(rough === 'zh' ? 'zh' : 'other');
        return;
      }
      try {
        detector(text, function (result) {
          void chrome.runtime.lastError;
          const list = (result && result.languages) || [];
          let top = null;
          for (const item of list) {
            if (item && item.language && item.language !== 'und' && item.percentage >= 35) {
              top = item;
              break;
            }
          }
          if (!top) {
            resolve('other');
            return;
          }
          const code = String(top.language).toLowerCase();
          if (code.indexOf('zh') === 0) {
            resolve(RE_KANA.test(text) || RE_HANGUL.test(text) ? 'other' : 'zh');
            return;
          }
          if (code === 'en') {
            // CLD 偶尔把 "Guten Abend" 这类短句判成英语，带变音符号时不信它。
            resolve(RE_NONASCII_LATIN.test(text) ? 'other' : 'en');
            return;
          }
          resolve('other');
        });
      } catch (e) {
        resolve('other');
      }
    });
  }

  function cleanText(value) {
    return String(value == null ? '' : value)
      .replace(/\u00a0/g, ' ')
      .split(/\r?\n/)
      .map(function (line) {
        return line.replace(/[ \t]+/g, ' ').trim();
      })
      .filter(Boolean)
      .join('\n')
      .trim();
  }

  /* ------------------------------------------------------------------ *
   * 与后台 service worker 通讯
   * ------------------------------------------------------------------ */

  const CONNECTION_ERROR_RE = /Could not establish connection|Receiving end does not exist/i;
  const CONTEXT_INVALIDATED_RE = /Extension context invalidated/i;

  function sendTranslateMessage(payload, timeoutMs) {
    return new Promise(function (resolve, reject) {
      let settled = false;
      const timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        reject(new Error('翻译超时'));
      }, timeoutMs);

      try {
        chrome.runtime.sendMessage(payload, function (response) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const err = chrome.runtime.lastError;
          if (err) {
            reject(new Error(err.message || '扩展通讯失败'));
            return;
          }
          if (!response || response.ok !== true) {
            reject(new Error((response && response.error) || '翻译失败'));
            return;
          }
          resolve(response);
        });
      } catch (e) {
        settled = true;
        clearTimeout(timer);
        reject(e);
      }
    });
  }

  function waitMs(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  async function translateRemote(text, target) {
    if (!hasChrome) throw new Error('扩展环境不可用');
    const s = state.settings;
    const payload = {
      type: 'translate',
      text: text,
      target: target,
      engine: s.engine,
      openaiBaseUrl: s.openaiBaseUrl,
      openaiApiKey: s.openaiApiKey,
      openaiModel: s.openaiModel,
      deeplApiKey: s.deeplApiKey,
      deeplTier: s.deeplTier
    };
    const deadline = Date.now() + (s.engine === 'openai' ? 65000 : 25000);

    // 后台 service worker 休眠或刚被唤醒时，第一次 sendMessage 偶尔会报
    // “Could not establish connection. Receiving end does not exist.”，
    // 稍等重发通常就好；扩展被重载后旧页面则只能刷新才能恢复。
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await sendTranslateMessage(payload, Math.max(1500, deadline - Date.now()));
      } catch (error) {
        const message = String((error && error.message) || error || '');
        if (CONTEXT_INVALIDATED_RE.test(message)) {
          throw new Error('插件刚刚更新或重载过，请按 F5 刷新本页后再试');
        }
        if (!CONNECTION_ERROR_RE.test(message)) throw error;
        if (attempt === 2 || Date.now() >= deadline - 500) {
          throw new Error('翻译后台暂时没有响应，请按 F5 刷新本页后再试');
        }
        await waitMs(attempt === 0 ? 350 : 900);
      }
    }
    throw new Error('翻译后台暂时没有响应，请按 F5 刷新本页后再试');
  }

  function translateCached(text, target) {
    const key = cacheKey(state.settings.engine, target, text);
    const hit = cacheGet(key);
    if (hit != null) return Promise.resolve(hit);
    if (state.inflight.has(key)) return state.inflight.get(key);

    state.translating += 1;
    const job = translateRemote(text, target)
      .then(function (res) {
        const translated = String(res.text || '').trim();
        if (translated) cacheSet(key, translated);
        return translated;
      })
      .finally(function () {
        state.translating = Math.max(0, state.translating - 1);
        state.inflight.delete(key);
      });

    state.inflight.set(key, job);
    return job;
  }

  /**
   * 根据当前显示模式，把一句原文字幕变成 {en, zh}。
   * 原文已经是中文/英文时，对应的一行直接复用原文，只请求另一种语言。
   */
  async function buildPair(text) {
    const mode = state.settings.mode;
    const lang = await detectSourceLang(text);
    const pair = { source: text, lang: lang, en: '', zh: '' };
    const jobs = [];
    const errors = [];

    const wantEn = mode === 'dual' || mode === 'en';
    const wantZh = mode === 'dual' || mode === 'zh';

    if (lang === 'none') {
      pair.en = text;
      return Promise.resolve(pair);
    }

    if (wantEn) {
      if (lang === 'en') pair.en = text;
      else {
        jobs.push(
          translateCached(text, 'en').then(function (v) {
            pair.en = v;
          }).catch(function (err) {
            errors.push(err);
          })
        );
      }
    }

    if (wantZh) {
      if (lang === 'zh') pair.zh = text;
      else {
        jobs.push(
          translateCached(text, state.settings.zhVariant).then(function (v) {
            pair.zh = v;
          }).catch(function (err) {
            errors.push(err);
          })
        );
      }
    }

    return Promise.all(jobs).then(function () {
      if (!pair.en && !pair.zh && errors.length) throw errors[0];
      if (errors.length) reportError(errors[0]);
      return pair;
    });
  }

  /* ------------------------------------------------------------------ *
   * 字幕读取
   * ------------------------------------------------------------------ */

  function playerHost() {
    return document.querySelector(PLAYER_SELECTOR);
  }

  function readCaptionText() {
    const host = playerHost() || document;
    const lines = [];
    const seen = new Set();

    for (let i = 0; i < CAPTION_SELECTORS.length; i += 1) {
      const nodes = host.querySelectorAll(CAPTION_SELECTORS[i]);
      for (const node of nodes) {
        if (!node.getClientRects || node.getClientRects().length === 0) continue;
        const text = cleanText(node.innerText || node.textContent || '');
        if (!text || seen.has(text)) continue;
        seen.add(text);
        lines.push(text);
      }
      if (lines.length) break;
    }

    return lines.join('\n').slice(0, MAX_SOURCE_CHARS);
  }

  function pickVideo() {
    const host = playerHost();
    const scopes = host ? [host, document] : [document];
    let best = null;
    let bestArea = 0;

    for (const scope of scopes) {
      const videos = scope.querySelectorAll('video');
      for (const video of videos) {
        const rect = video.getBoundingClientRect();
        const area = rect.width * rect.height;
        if (area < 30000) continue;
        let style;
        try {
          style = getComputedStyle(video);
        } catch (e) {
          continue;
        }
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        if (area > bestArea) {
          best = video;
          bestArea = area;
        }
      }
      if (best) break;
    }

    return best;
  }

  /* ------------------------------------------------------------------ *
   * 覆盖层
   * ------------------------------------------------------------------ */

  function fullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }

  function ensureOverlay() {
    let o = state.overlay;
    if (!o || !o.root || !o.root.isConnected) {
      const root = document.createElement('div');
      root.id = 'pvd-root';
      root.className = 'pvd-root';
      root.setAttribute('aria-hidden', 'true');

      const box = document.createElement('div');
      box.className = 'pvd-box';

      const en = document.createElement('div');
      en.className = 'pvd-line pvd-en';

      const zh = document.createElement('div');
      zh.className = 'pvd-line pvd-zh';

      box.appendChild(en);
      box.appendChild(zh);

      const toast = document.createElement('div');
      toast.className = 'pvd-toast';
      toast.setAttribute('role', 'status');

      root.appendChild(box);
      root.appendChild(toast);

      o = { root: root, box: box, en: en, zh: zh, toast: toast };
      state.overlay = o;
      document.documentElement.appendChild(root);
      applySettings();
    }

    // 全屏时，页面其它元素都不会被绘制；覆盖层必须移动到全屏元素内部。
    const fs = fullscreenElement();
    const fallbackParent = document.body || document.documentElement;
    const parent = fs && fs.tagName !== 'VIDEO' ? fs : fallbackParent;
    if (o.root.parentElement !== parent) {
      try {
        parent.appendChild(o.root);
      } catch (e) {
        fallbackParent.appendChild(o.root);
      }
    }

    return o;
  }

  function overlayHasText() {
    const o = state.overlay;
    if (!o) return false;
    return (o.en.textContent || '') !== '' || (o.zh.textContent || '') !== '';
  }

  function positionOverlay() {
    const o = state.overlay;
    const video = state.video;
    if (!o || !video) return;

    const rect = video.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    const parent = o.root.parentElement;
    let baseX = 0;
    let baseY = 0;
    if (parent && parent !== document.documentElement) {
      const pr = parent.getBoundingClientRect();
      baseX = pr.left;
      baseY = pr.top;
    }

    const settings = state.settings;
    const width = Math.max(180, Math.min(rect.width * 0.92, 1500));
    const left = rect.left + rect.width / 2 - baseX;
    const top = rect.top + rect.height - rect.height * (settings.bottomOffset / 100) - baseY;
    const scale = Math.min(1.9, Math.max(0.65, rect.height / 720));
    const fontPx = Math.max(12, Math.round(settings.fontSize * scale));

    o.box.style.left = Math.round(left) + 'px';
    o.box.style.top = Math.round(top) + 'px';
    o.box.style.width = Math.round(width) + 'px';
    o.box.style.rowGap = Math.max(2, Math.round(4 * scale)) + 'px';
    o.en.style.fontSize = fontPx + 'px';
    o.zh.style.fontSize = fontPx + 'px';

    o.toast.style.top = Math.round(rect.top + rect.height * 0.07 - baseY) + 'px';
    o.toast.style.maxWidth = Math.round(Math.min(rect.width * 0.8, 760)) + 'px';
  }

  function render(pair, pending) {
    const o = ensureOverlay();
    const settings = state.settings;

    let en = pair && pair.en ? pair.en : '';
    let zh = pair && pair.zh ? pair.zh : '';
    if (pair && pair.lang === 'none') {
      en = pair.source;
      zh = '';
    }
    // 译文就绪前先显示原文字幕（pending），这样原生字幕被隐藏时画面不会空一截。
    if (!pending) {
      if (settings.mode === 'zh') en = '';
      if (settings.mode === 'en') zh = '';
    }

    o.en.textContent = en;
    o.zh.textContent = zh;
    o.en.classList.toggle('pvd-pending', !!pending);
    o.zh.classList.toggle('pvd-pending', !!pending);
    o.root.classList.toggle('pvd-zh-top', settings.order === 'zh-top');
    o.root.classList.toggle('pvd-bg', !!settings.background);
    positionOverlay();
  }

  function showOverlay() {
    const o = ensureOverlay();
    if (!overlayHasText()) return;
    positionOverlay();
    document.documentElement.classList.add('pvd-hide-native');
    state.nativeHidden = true;
  }

  function hideOverlay() {
    const o = state.overlay;
    if (o) {
      o.en.textContent = '';
      o.zh.textContent = '';
    }
    document.documentElement.classList.remove('pvd-hide-native');
    state.nativeHidden = false;
  }

  function showToast(message, duration) {
    const o = ensureOverlay();
    o.toast.textContent = message;
    o.toast.classList.add('pvd-toast-show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      if (o.toast) o.toast.classList.remove('pvd-toast-show');
    }, duration || 3500);
  }

  function reportError(err) {
    let message = (err && err.message) || '翻译失败';
    if (/The message port closed before a response was received/i.test(message)) {
      message = '翻译后台被浏览器回收了，请稍后重试或按 F5 刷新本页';
    } else if (CONNECTION_ERROR_RE.test(message)) {
      message = '翻译后台暂时没有响应，请按 F5 刷新本页后再试';
    } else if (CONTEXT_INVALIDATED_RE.test(message)) {
      message = '插件刚刚更新或重载过，请按 F5 刷新本页后再试';
    }
    state.lastError = message;
    const now = Date.now();
    if (now - state.lastErrorToastAt > 15000) {
      state.lastErrorToastAt = now;
      showToast('翻译失败：' + message, 5000);
    }
    log('translate error', message);
  }

  /* ------------------------------------------------------------------ *
   * 主循环
   * ------------------------------------------------------------------ */

  function handleSource(text) {
    const token = ++state.seq;
    return buildPair(text)
      .then(function (pair) {
        if (token !== state.seq) return;
        if (state.lastSource !== text) return;
        if (!state.settings.enabled) return;
        state.lastPair = pair;
        render(pair);
        showOverlay();
      })
      .catch(function (err) {
        if (token === state.seq) reportError(err);
      });
  }

  /**
   * 新一句字幕到了：先用原文占位（保持原生字幕的内容），避免整句翻译期间
   * 画面上什么都没有；译文回来后再换成英文 + 中文两行。
   */
  function showPendingSource(text) {
    const lang = classify(text);
    const pending = { source: text, lang: lang, en: '', zh: '' };
    if (lang === 'zh') pending.zh = text;
    else pending.en = text;
    if (!state.settings.enabled) return;
    render(pending, true);
    showOverlay();
  }

  function maybeHint(video) {
    const settings = state.settings;
    if (!settings.enabled) return;
    if (state.everSawCaption) return;
    if (!playerHost()) return;
    if (!video || video.paused) return;
    if (video.currentTime < 5) return;
    if (Date.now() - state.startedAt < 9000) return;
    if (Date.now() - state.lastHintAt < 120000) return;

    state.lastHintAt = Date.now();
    showToast('未检测到字幕：按 C 键开启字幕，或点击播放器中的字幕（CC）按钮', 6000);
  }

  function tick() {
    if (!state.settings.enabled) return;

    const video = pickVideo();
    state.video = video;
    if (!video) {
      if (state.lastSource) {
        state.lastSource = '';
        state.lastPair = null;
        state.seq += 1;
        hideOverlay();
      }
      return;
    }

    ensureOverlay();
    positionOverlay();

    const text = readCaptionText();
    if (text !== state.lastSource) {
      state.lastSource = text;
      state.lastPair = null;
      state.seq += 1;
      if (!text) {
        hideOverlay();
      } else {
        state.everSawCaption = true;
        state.lastCaptionAt = Date.now();
        showPendingSource(text);
        handleSource(text);
      }
    } else if (text) {
      // 原生字幕节点会在两次采样之间重新出现，保持隐藏
      if (!state.nativeHidden) showOverlay();
    }

    maybeHint(video);
  }

  function startTimer() {
    if (state.timer) return;
    state.timer = setInterval(tick, TICK_MS);
    tick();
  }

  /* ------------------------------------------------------------------ *
   * 设置应用 / 事件
   * ------------------------------------------------------------------ */

  function applySettings() {
    const settings = state.settings;
    const o = state.overlay;
    const html = document.documentElement;

    html.classList.toggle('pvd-disabled', !settings.enabled);

    if (o) {
      o.root.classList.toggle('pvd-zh-top', settings.order === 'zh-top');
      o.root.classList.toggle('pvd-bg', !!settings.background);
    }

    if (!settings.enabled) {
      hideOverlay();
      return;
    }

    if (state.lastPair) {
      render(state.lastPair);
      showOverlay();
    } else if (state.lastSource) {
      // 例如从“仅中文”切到“中英双语”：补翻译缺少的一行
      handleSource(state.lastSource);
    }
  }

  function pressCaptionsKey() {
    const targets = [
      window,
      document,
      playerHost(),
      document.querySelector('.atvwebplayersdk-player-container')
    ];
    const options = {
      key: 'c',
      code: 'KeyC',
      keyCode: 67,
      which: 67,
      bubbles: true,
      cancelable: true,
      composed: true
    };
    for (const target of targets) {
      if (!target) continue;
      try {
        target.dispatchEvent(new KeyboardEvent('keydown', options));
        target.dispatchEvent(new KeyboardEvent('keyup', options));
      } catch (e) {
        /* ignore */
      }
    }
    showToast('已模拟按下 C 键；如果没有反应，请手动按 C', 3000);
  }

  function buildStatus() {
    const settings = state.settings;
    const player = !!playerHost();
    const overlayVisible = overlayHasText();
    return {
      enabled: !!settings.enabled,
      mode: settings.mode,
      engine: settings.engine,
      playerDetected: player,
      captionDetected: state.everSawCaption,
      overlayVisible: overlayVisible,
      translating: state.translating > 0,
      videoDetected: !!state.video,
      lastError: state.lastError || '',
      cacheSize: state.cache.size,
      nativeHidden: state.nativeHidden
    };
  }

  function onStorageChanged(changes, area) {
    if (area !== 'sync') return;
    const change = changes[STORAGE_KEY];
    if (!change) return;
    state.settings = normalizeSettings(change.newValue);
    applySettings();
    log('settings updated', state.settings);
  }

  function onKeyDown(event) {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.code !== 'KeyB' && String(event.key || '').toLowerCase() !== 'b') return;
    event.preventDefault();
    event.stopPropagation();
    updateSettings({ enabled: !state.settings.enabled });
    showToast(state.settings.enabled ? '双语字幕已开启' : '双语字幕已关闭', 1600);
  }

  function onFullscreenChange() {
    try {
      ensureOverlay();
      positionOverlay();
    } catch (e) {
      /* ignore */
    }
  }

  function bindEvents() {
    try {
      if (hasChrome && chrome.storage && chrome.storage.onChanged) {
        chrome.storage.onChanged.addListener(onStorageChanged);
      }
    } catch (e) {
      /* ignore */
    }

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    window.addEventListener('resize', positionOverlay, { passive: true });

    if (hasChrome && chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
        if (!message || typeof message !== 'object') return;
        if (message.type === 'getStatus') {
          sendResponse(buildStatus());
          return;
        }
        if (message.type === 'enableCaptions') {
          pressCaptionsKey();
          sendResponse({ ok: true });
          return;
        }
        if (message.type === 'clearCache') {
          state.cache.clear();
          try {
            localStorage.removeItem(CACHE_STORE);
          } catch (e) {
            /* ignore */
          }
          sendResponse({ ok: true });
          return;
        }
        if (message.type === 'setEnabled') {
          updateSettings({ enabled: !!message.enabled });
          sendResponse({ ok: true });
        }
      });
    }
  }

  /* ------------------------------------------------------------------ *
   * 启动
   * ------------------------------------------------------------------ */

  async function main() {
    try {
      state.settings = await readSettings();
      loadCache();
      applySettings();
      bindEvents();
      startTimer();
      log('started', state.settings);
    } catch (e) {
      console.warn('[PVD] 初始化失败', e);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', main, { once: true });
  } else {
    main();
  }
})();
