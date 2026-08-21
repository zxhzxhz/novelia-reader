// ==UserScript==
// @name         Novelia阅读器
// @namespace    https://github.com/zxhzxhz
// @version      2.1.2
// @description  n.novelia.cc 小说阅读增强：覆盖层分页阅读器，不改动原网页；横屏双栏/竖屏单栏自动分页，5 种配色主题，字号行距可调；支持正则内容样式与按行替换（%1/%2 引用）；左/右/底部三向点击翻页且比例可调，中间唤起菜单；实时同步原网页内容与翻译设置
// @author       zxhzxhz
// @match        https://n.novelia.cc/novel/*
// @match        http://n.novelia.cc/novel/*
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// @noframes
// @license      MIT
// ==/UserScript==

(function () {
  'use strict';

  /* ============================== 设置 ============================== */

  const LS_KEY = 'nvl.reader.settings.v1';

  const DEFAULT_SETTINGS = {
    enabled: true,          // 阅读器默认开启
    columns: 'auto',        // 'auto'（横屏2栏/竖屏1栏）| 1 | 2
    theme: 'sepia',         // light | sepia | dark | green | blue
    fontSize: 18,
    lineHeight: 1.9,
    tapLeft: 30,            // 左侧翻页区域宽度（%）
    tapRight: 30,           // 右侧翻页区域宽度（%）
    tapBottom: 30,          // 底部翻页区域高度（%）
    styles: [],             // 内容样式规则: { id, pattern(regex), css, enabled }
    replacements: [],       // 内容替换规则: { id, kind('string'|'regex'), pattern, replacement, enabled }
  };

  const THEMES = {
    light: { name: '浅色', bg: '#ffffff', fg: '#222222' },
    sepia: { name: '米黄', bg: '#f2ead9', fg: '#4a3f2f' },
    dark:  { name: '深色', bg: '#17191f', fg: '#c9c9c9' },
    green: { name: '护眼绿', bg: '#d7e8d0', fg: '#2f4a2f' },
    blue:  { name: '蓝灰', bg: '#e6edf5', fg: '#2b3a4d' },
  };

  function loadSettings() {
    let s = {};
    try { s = JSON.parse(GM_getValue(LS_KEY, '{}')) || {}; } catch (e) { s = {}; }
    return Object.assign({}, JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), s);
  }
  function saveSettings() { GM_setValue(LS_KEY, JSON.stringify(settings)); }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function debounce(fn, ms) { let t; return function () { clearTimeout(t); t = setTimeout(fn, ms); }; }
  function compileRegex(src) { try { return new RegExp(src, 'g'); } catch (e) { return null; } }
  function isValidRegex(src) { if (!src) return true; try { new RegExp(src); return true; } catch (e) { return false; } }
  function qs(sel, parent) { return (parent || document).querySelector(sel); }

  /* ============================== 状态 ============================== */

  let settings = loadSettings();
  let root, pageEl, titleEl, curEl, totalEl, floatBtn, menuEl, panelEl, toastEl;
  let paraEls = [];          // 处理后的段落元素
  let pages = [];            // 分页结果: 每页为段落索引数组
  let curPage = 0;
  let pendingTurn = null, pendingTimer = null, toastTimer = null, renderTimer = null;
  let lastUrl = location.href;
  let observer = null;
  let measureEl = null;
  let panelOpen = false, menuOpen = false;
  let hasContent = false;

  /* ============================== CSS ============================== */

  const CSS = `
#nvl-root {
  --nvl-bg: #f2ead9; --nvl-fg: #4a3f2f; --nvl-font-size: 18px; --nvl-line-height: 1.9; --nvl-cols: 2;
  position: fixed !important; inset: 0 !important; z-index: 1500 !important;
  background: var(--nvl-bg); color: var(--nvl-fg);
  font-family: "Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", "SimSun", "Noto Serif SC", serif;
  font-size: var(--nvl-font-size); line-height: var(--nvl-line-height);
  overflow: hidden; margin: 0; padding: 0;
}
#nvl-root *, #nvl-root *::before, #nvl-root *::after { box-sizing: border-box; }
#nvl-root button { font-family: inherit; }

#nvl-topbar {
  position: absolute; top: 0; left: 0; right: 0; height: 40px;
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 0 14px; font-size: 13px;
  background: rgba(128,128,128,.10);
  border-bottom: 1px solid rgba(128,128,128,.18);
}
#nvl-title { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; opacity: .85; }
#nvl-topbar .nvl-tb-group { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
#nvl-topbar button.nvl-tb-btn {
  background: rgba(128,128,128,.14); color: var(--nvl-fg);
  border: 1px solid rgba(128,128,128,.28); border-radius: 6px;
  padding: 3px 10px; font-size: 12px; cursor: pointer; white-space: nowrap;
}
#nvl-topbar button.nvl-tb-btn:hover { background: rgba(128,128,128,.26); }

#nvl-stage { position: absolute; top: 40px; left: 0; right: 0; bottom: 32px; display: flex; justify-content: center; }
#nvl-book { width: min(100%, 1240px); height: 100%; padding: 10px 20px 4px; }
#nvl-page {
  height: 100%;
  column-count: var(--nvl-cols); column-fill: auto;
  column-gap: 56px; column-rule: 1px solid rgba(128,128,128,.16);
  overflow: hidden;
  transition: opacity .15s ease;
}
#nvl-page.nvl-fading { opacity: 0; }

#nvl-page p.nvl-p, #nvl-measure p.nvl-p { margin: 0 0 .5em; break-inside: avoid; }
#nvl-page p.nvl-blank, #nvl-measure p.nvl-blank { height: .6em; margin: 0; }
#nvl-page p.nvl-p span:not(.nvl-styled), #nvl-measure p.nvl-p span:not(.nvl-styled) { font-size: inherit !important; color: inherit !important; }
#nvl-page p.nvl-p span.second, #nvl-measure p.nvl-p span.second { font-size: .92em !important; opacity: .7; }
#nvl-page p.nvl-p ruby rt, #nvl-measure p.nvl-p ruby rt { font-size: .5em; }
#nvl-page p.nvl-empty { text-align: center; opacity: .5; margin-top: 3em; }

#nvl-pager-bar {
  position: absolute; bottom: 0; left: 0; right: 0; height: 32px;
  display: flex; align-items: center; justify-content: center; gap: 10px;
  font-size: 12px; opacity: .55; letter-spacing: .5px;
  border-top: 1px solid rgba(128,128,128,.12);
}
#nvl-pager-bar .nvl-hint { opacity: .7; }

#nvl-measure { position: absolute; left: -99999px; top: 0; visibility: hidden; }

#nvl-menu[hidden] { display: none; }
#nvl-menu {
  position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%);
  z-index: 20; min-width: 220px;
  background: var(--nvl-bg); color: var(--nvl-fg);
  border: 1px solid rgba(128,128,128,.32); border-radius: 10px;
  box-shadow: 0 10px 40px rgba(0,0,0,.28);
  padding: 10px; display: flex; flex-direction: column; gap: 6px;
}
#nvl-menu button {
  background: rgba(128,128,128,.12); color: var(--nvl-fg);
  border: none; border-radius: 6px; padding: 10px 14px;
  font-size: 14px; cursor: pointer; text-align: left;
}
#nvl-menu button:hover { background: rgba(128,128,128,.24); }
#nvl-menu .nvl-menu-title { font-size: 12px; opacity: .55; padding: 2px 6px 4px; }

#nvl-panel {
  position: fixed; top: 0; right: 0; bottom: 0; width: 380px; max-width: 92vw;
  z-index: 15; background: var(--nvl-bg); color: var(--nvl-fg);
  border-left: 1px solid rgba(128,128,128,.3);
  box-shadow: -8px 0 30px rgba(0,0,0,.18);
  transform: translateX(105%); transition: transform .22s ease;
  display: flex; flex-direction: column; font-size: 13px;
}
#nvl-panel.nvl-open { transform: none; }
#nvl-ph {
  display: flex; align-items: center; justify-content: space-between;
  padding: 12px 16px; font-size: 15px; font-weight: 600;
  border-bottom: 1px solid rgba(128,128,128,.18);
}
#nvl-ph button {
  background: rgba(128,128,128,.14); color: var(--nvl-fg);
  border: 1px solid rgba(128,128,128,.28); border-radius: 6px;
  width: 26px; height: 26px; cursor: pointer; font-size: 13px;
}
#nvl-ps { flex: 1; overflow-y: auto; padding: 14px 16px 24px; display: flex; flex-direction: column; gap: 14px; }
#nvl-ps label.nvl-lab { display: block; font-size: 12px; opacity: .65; margin-bottom: 6px; }
#nvl-ps .nvl-seg { display: flex; gap: 6px; }
#nvl-ps .nvl-seg button {
  flex: 1; padding: 7px 0; border-radius: 6px; cursor: pointer;
  background: rgba(128,128,128,.12); color: var(--nvl-fg);
  border: 1px solid rgba(128,128,128,.25); font-size: 13px;
}
#nvl-ps .nvl-seg button.active { background: rgba(128,128,128,.3); border-color: rgba(128,128,128,.6); }
#nvl-themes { display: flex; gap: 8px; flex-wrap: wrap; }
#nvl-themes button.nvl-theme {
  width: 52px; height: 34px; border-radius: 7px; cursor: pointer;
  border: 2px solid rgba(128,128,128,.3); font-size: 12px;
}
#nvl-themes button.nvl-theme.active { outline: 2px solid rgba(128,128,128,.55); border-color: transparent; }
#nvl-ps .nvl-slider-row { display: flex; align-items: center; gap: 10px; }
#nvl-ps .nvl-slider-row input[type="range"] { flex: 1; }
#nvl-ps .nvl-slider-row span { width: 44px; text-align: right; opacity: .7; font-size: 12px; }
#nvl-sec {
  font-size: 12px; font-weight: 600; opacity: .7;
  border-top: 1px dashed rgba(128,128,128,.25); padding-top: 10px;
}
#nvl-rules, #nvl-repls { display: flex; flex-direction: column; gap: 6px; }
.nvl-rule { display: flex; align-items: center; gap: 6px; }
.nvl-rule input[type="checkbox"] { width: 15px; height: 15px; flex-shrink: 0; }
.nvl-rule input[type="text"], .nvl-rule select {
  flex: 1; min-width: 0; padding: 6px 8px; font-size: 12px;
  background: rgba(128,128,128,.08); color: var(--nvl-fg);
  border: 1px solid rgba(128,128,128,.3); border-radius: 6px; outline: none;
}
.nvl-rule select { flex: 0 0 62px; }
.nvl-rule input:focus { border-color: rgba(128,128,128,.6); }
.nvl-rule.nvl-invalid input[type="text"] { border-color: #e05555; }
.nvl-rule .nvl-r-del {
  flex-shrink: 0; width: 26px; height: 26px; border-radius: 6px; cursor: pointer;
  background: rgba(200,60,60,.18); color: var(--nvl-fg);
  border: 1px solid rgba(200,60,60,.35); font-size: 13px;
}
button.nvl-add {
  padding: 7px; border-radius: 6px; cursor: pointer;
  background: rgba(128,128,128,.1); color: var(--nvl-fg);
  border: 1px dashed rgba(128,128,128,.4); font-size: 12px;
}
button.nvl-add:hover { background: rgba(128,128,128,.2); }
.nvl-note { font-size: 11px; opacity: .5; line-height: 1.6; }
button#nvl-reset {
  padding: 8px; border-radius: 6px; cursor: pointer;
  background: rgba(200,60,60,.12); color: var(--nvl-fg);
  border: 1px solid rgba(200,60,60,.3); font-size: 12px;
}

#nvl-toast {
  position: fixed; left: 50%; bottom: 13%; transform: translateX(-50%);
  z-index: 30; max-width: 80vw;
  background: rgba(20,20,20,.82); color: #fff;
  padding: 10px 22px; border-radius: 8px; font-size: 14px;
  opacity: 0; transition: opacity .25s; pointer-events: none;
  box-shadow: 0 4px 20px rgba(0,0,0,.3);
}

#nvl-floatbtn {
  position: fixed; right: 16px; bottom: 16px; z-index: 1600;
  background: rgba(40,40,40,.85); color: #fff;
  border: none; border-radius: 20px; padding: 9px 16px;
  font-size: 13px; cursor: pointer; box-shadow: 0 4px 16px rgba(0,0,0,.3);
  display: none; align-items: center; gap: 6px;
}
#nvl-floatbtn:hover { background: rgba(40,40,40,.95); }
`;

  /* ============================== UI 构建 ============================== */

  function buildUI() {
    const styleEl = document.createElement('style');
    styleEl.textContent = CSS;
    document.head.appendChild(styleEl);

    root = document.createElement('div');
    root.id = 'nvl-root';
    root.style.display = 'none';
    root.innerHTML = `
      <div id="nvl-topbar">
        <div id="nvl-title"></div>
        <div class="nvl-tb-group">
          <button class="nvl-tb-btn" id="nvl-tb-orig" title="打开原网页设置">⚙ 原设置</button>
          <button class="nvl-tb-btn" id="nvl-tb-panel" title="阅读器设置">🎨 阅读设置</button>
        </div>
      </div>
      <div id="nvl-stage"><div id="nvl-book"><div id="nvl-page"></div></div></div>
      <div id="nvl-pager-bar"><span id="nvl-pager-txt">第 1 / 1 页</span><span class="nvl-hint">左右30%翻页 · 下30%向后 · 中间菜单</span></div>
      <div id="nvl-menu" hidden>
        <div class="nvl-menu-title">阅读器菜单</div>
        <button data-act="orig">⚙ 原网页设置</button>
        <button data-act="panel">🎨 阅读器设置</button>
        <button data-act="close">✕ 关闭菜单</button>
      </div>
      <div id="nvl-panel">
        <div id="nvl-ph"><span>阅读器设置</span><button id="nvl-panel-close" title="关闭">✕</button></div>
        <div id="nvl-ps">
          <div>
            <label class="nvl-lab">分栏</label>
            <div class="nvl-seg" id="nvl-set-cols">
              <button data-v="auto">自动</button>
              <button data-v="1">1 栏</button>
              <button data-v="2">2 栏</button>
            </div>
            <div class="nvl-note">自动：横屏 2 栏，竖屏 1 栏</div>
          </div>
          <div>
            <label class="nvl-lab">颜色</label>
            <div id="nvl-themes"></div>
          </div>
          <div>
            <label class="nvl-lab">字号</label>
            <div class="nvl-slider-row">
              <input type="range" id="nvl-set-fs" min="12" max="32" step="1">
              <span id="nvl-set-fs-v"></span>
            </div>
          </div>
          <div>
            <label class="nvl-lab">行间距</label>
            <div class="nvl-slider-row">
              <input type="range" id="nvl-set-lh" min="12" max="30" step="1">
              <span id="nvl-set-lh-v"></span>
            </div>
          </div>
          <div id="nvl-sec">点击翻页区域比例（%）</div>
          <div>
            <label class="nvl-lab">左侧区域（上一页）</label>
            <div class="nvl-slider-row">
              <input type="range" id="nvl-set-tl" min="10" max="50" step="1">
              <span id="nvl-set-tl-v"></span>
            </div>
          </div>
          <div>
            <label class="nvl-lab">右侧区域（下一页）</label>
            <div class="nvl-slider-row">
              <input type="range" id="nvl-set-tr" min="10" max="50" step="1">
              <span id="nvl-set-tr-v"></span>
            </div>
          </div>
          <div>
            <label class="nvl-lab">底部区域（向后翻页）</label>
            <div class="nvl-slider-row">
              <input type="range" id="nvl-set-tb" min="10" max="50" step="1">
              <span id="nvl-set-tb-v"></span>
            </div>
          </div>
          <div class="nvl-note">左右区域按宽度划分，底部区域按高度划分，优先级最高。其余中间区域点击唤起菜单。</div>
          <div id="nvl-sec">内容样式（正则匹配 → CSS 样式）</div>
          <div id="nvl-rules"></div>
          <button class="nvl-add" id="nvl-add-rule">＋ 添加样式规则</button>
          <div id="nvl-sec">内容替换（按行执行，不跨行匹配，正则可用 %1 %2 引用）</div>
          <div id="nvl-repls"></div>
          <button class="nvl-add" id="nvl-add-repl">＋ 添加替换规则</button>
          <div class="nvl-note">例：正则 (.+?)君 → 替换为 %1様</div>
          <button id="nvl-reset">恢复默认设置</button>
        </div>
      </div>
      <div id="nvl-toast"></div>`;

    document.body.appendChild(root);

    pageEl = qs('#nvl-page', root);
    titleEl = qs('#nvl-title', root);
    curEl = qs('#nvl-pager-txt', root);
    totalEl = curEl;
    menuEl = qs('#nvl-menu', root);
    panelEl = qs('#nvl-panel', root);
    toastEl = qs('#nvl-toast', root);

    // 悬浮开关按钮（独立于 root，阅读器关闭时仍可点）
    floatBtn = document.createElement('button');
    floatBtn.id = 'nvl-floatbtn';
    floatBtn.textContent = '📖 阅读';
    floatBtn.title = '打开阅读器';
    document.body.appendChild(floatBtn);
    floatBtn.addEventListener('click', toggleReader);

    // 顶栏按钮：原设置 / 阅读器设置（阻止冒泡，避免触发 root 点击分区逻辑立即关闭面板）
    qs('#nvl-tb-orig', root).addEventListener('click', function (e) { e.stopPropagation(); openOriginalSettings(); });
    qs('#nvl-tb-panel', root).addEventListener('click', function (e) { e.stopPropagation(); openPanel(); });

    // 菜单
    menuEl.addEventListener('click', function (e) {
      const btn = e.target.closest('button');
      if (!btn) return;
      const act = btn.dataset.act;
      closeMenu();
      if (act === 'orig') openOriginalSettings();
      else if (act === 'panel') openPanel();
    });

    // 面板
    qs('#nvl-panel-close', root).addEventListener('click', closePanel);
    qs('#nvl-set-cols', root).addEventListener('click', function (e) {
      const b = e.target.closest('button');
      if (!b) return;
      settings.columns = b.dataset.v;
      saveSettings(); applyVars(); syncPanelUI(); scheduleRender();
    });
    qs('#nvl-set-fs', root).addEventListener('input', function (e) {
      settings.fontSize = +e.target.value;
      saveSettings(); applyVars(); syncPanelUI(); scheduleRender(120);
    });
    qs('#nvl-set-lh', root).addEventListener('input', function (e) {
      settings.lineHeight = +e.target.value / 10;
      saveSettings(); applyVars(); syncPanelUI(); scheduleRender(120);
    });
    qs('#nvl-add-rule', root).addEventListener('click', function () {
      settings.styles.push({ id: uid(), pattern: '', css: '', enabled: true });
      saveSettings(); renderRules();
    });
    qs('#nvl-add-repl', root).addEventListener('click', function () {
      settings.replacements.push({ id: uid(), kind: 'regex', pattern: '', replacement: '', enabled: true });
      saveSettings(); renderRepls();
    });
    qs('#nvl-reset', root).addEventListener('click', function () {
      settings = Object.assign({}, JSON.parse(JSON.stringify(DEFAULT_SETTINGS)));
      saveSettings(); applyVars(); syncPanelUI(); renderRules(); renderRepls(); scheduleRender();
    });

    // 点击分区：左30%上一页 / 右30%下一页 / 下30%向后翻页 / 中间菜单
    root.addEventListener('click', function (e) {
      if (e.target.closest('#nvl-panel') || e.target.closest('#nvl-menu')) return;
      if (panelOpen) { closePanel(); return; }
      if (menuOpen) { closeMenu(); return; }
      const nx = e.clientX / window.innerWidth;
      const ny = e.clientY / window.innerHeight;
      const left = settings.tapLeft / 100;
      const right = settings.tapRight / 100;
      const bottom = settings.tapBottom / 100;
      if (ny >= 1 - bottom) flip(1);
      else if (nx < left) flip(-1);
      else if (nx > 1 - right) flip(1);
      else openMenu();
    });

    // 点击翻页区域比例滑块
    function bindTapSlider(id, key, showId) {
      qs(id, root).addEventListener('input', function (e) {
        settings[key] = +e.target.value;
        qs(showId, root).textContent = settings[key] + '%';
        saveSettings();
      });
    }
    bindTapSlider('#nvl-set-tl', 'tapLeft', '#nvl-set-tl-v');
    bindTapSlider('#nvl-set-tr', 'tapRight', '#nvl-set-tr-v');
    bindTapSlider('#nvl-set-tb', 'tapBottom', '#nvl-set-tb-v');

    // 阻止底层页面滚动（面板内允许）
    root.addEventListener('wheel', function (e) {
      if (!e.target.closest('#nvl-panel')) e.preventDefault();
    }, { passive: false });
    root.addEventListener('touchmove', function (e) {
      if (!e.target.closest('#nvl-panel')) e.preventDefault();
    }, { passive: false });

    // 键盘：阅读器开启时防止空格/方向键滚动底层页面
    document.addEventListener('keydown', function (e) {
      if (root.style.display === 'none') return;
      if ([' ', 'PageDown', 'PageUp', 'ArrowDown', 'ArrowUp'].indexOf(e.key) !== -1) e.preventDefault();
    }, true);
  }

  /* ============================== 主题/变量 ============================== */

  function getCols() {
    if (settings.columns === 'auto') return (window.innerWidth > window.innerHeight) ? 2 : 1;
    return settings.columns;
  }

  function applyVars() {
    const t = THEMES[settings.theme] || THEMES.sepia;
    root.style.setProperty('--nvl-bg', t.bg);
    root.style.setProperty('--nvl-fg', t.fg);
    root.style.setProperty('--nvl-font-size', settings.fontSize + 'px');
    root.style.setProperty('--nvl-line-height', settings.lineHeight);
    root.style.setProperty('--nvl-cols', getCols());
  }

  /* ============================== 内容提取与处理 ============================== */

  function extractParas() {
    const cc = document.querySelector('.chapter-content');
    if (!cc) return null;
    const out = [];
    (function walk(node) {
      for (const child of node.children) {
        const tag = child.tagName;
        if (tag === 'P') out.push(child.innerHTML);
        else if (tag === 'BR' || tag === 'HR') out.push('');
        else if (child.querySelector('p,br,hr')) walk(child);
      }
    })(cc);
    return out;
  }

  function extractTitle() {
    const t = document.querySelector('.chapter-title');
    if (t) return (t.innerText || '').replace(/\s+/g, ' ').trim();
    return (document.title || '').replace(/\s*\|\s*.*$/, '').trim();
  }

  // 内容替换：按行执行（单行行为，不跨行匹配）；正则 %1/%2 → $1/$2
  function applyReplacements(text) {
    const repls = settings.replacements.filter(function (r) { return r.enabled && r.pattern; });
    if (!repls.length) return text;
    const lines = String(text).split('\n');
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];
      for (const r of repls) {
        if (r.kind === 'string') {
          line = line.split(r.pattern).join(r.replacement);
        } else {
          const rx = compileRegex(r.pattern);
          if (rx) {
            const rep = r.replacement.replace(/%(\d+)/g, function (_, n) { return '$' + n; });
            line = line.replace(rx, rep);
          }
        }
      }
      lines[i] = line;
    }
    return lines.join('\n');
  }

  // 内容样式：行级匹配（按 <br> 分组的文本节点序列，不跨行），匹配区间映射回文本节点着色
  function getLines(p) {
    const lines = [];
    let cur = [];
    (function walk(n) {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) {
          if (!(c.parentElement && c.parentElement.closest('.nvl-styled'))) cur.push(c);
        } else if (c.nodeName === 'BR') {
          lines.push(cur); cur = [];
        } else walk(c);
      }
    })(p);
    lines.push(cur);
    return lines;
  }

  function locateInLine(line, pos) {
    let acc = 0;
    for (const n of line) {
      const len = n.nodeValue.length;
      if (pos < acc + len) return [n, pos - acc];
      acc += len;
    }
    const last = line[line.length - 1];
    return [last, last.nodeValue.length];
  }

  function colorizeRanges(p, rx, css) {
    const lines = getLines(p);
    for (const line of lines) {
      if (!line.length) continue;
      const text = line.map(function (n) { return n.nodeValue; }).join('');
      const positioned = [];
      let m;
      rx.lastIndex = 0;
      while ((m = rx.exec(text)) !== null) {
        if (m[0].length === 0) { rx.lastIndex++; continue; }
        positioned.push({ s: locateInLine(line, m.index), e: locateInLine(line, m.index + m[0].length) });
      }
      // 倒序处理，避免偏移失效
      for (let k = positioned.length - 1; k >= 0; k--) {
        const range = document.createRange();
        range.setStart(positioned[k].s[0], positioned[k].s[1]);
        range.setEnd(positioned[k].e[0], positioned[k].e[1]);
        const span = document.createElement('span');
        span.className = 'nvl-styled';
        span.setAttribute('style', css);
        const frag = range.extractContents();
        span.appendChild(frag);
        range.insertNode(span);
      }
    }
  }

  function buildParaEls(rawParas) {
    const els = [];
    const styleRules = settings.styles.filter(function (r) { return r.enabled && r.pattern && r.css && isValidRegex(r.pattern); });
    for (const html of rawParas) {
      const p = document.createElement('p');
      if (!html) { p.className = 'nvl-p nvl-blank'; els.push(p); continue; }
      p.className = 'nvl-p';
      p.innerHTML = html;

      // 1) 内容替换（文本节点级，天然按行）
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      const tns = [];
      while (walker.nextNode()) tns.push(walker.currentNode);
      for (const tn of tns) {
        const replaced = applyReplacements(tn.nodeValue);
        if (replaced !== tn.nodeValue) tn.nodeValue = replaced;
      }

      // 2) 内容样式（行级匹配，不跨行）
      if (styleRules.length) {
        for (const r of styleRules) {
          const rx = compileRegex(r.pattern);
          if (!rx) continue;
          colorizeRanges(p, rx, r.css);
        }
      }
      els.push(p);
    }
    return els;
  }

  /* ============================== 分页与渲染 ============================== */

  function paginate() {
    const cols = getCols();
    const bookW = qs('#nvl-book', root).clientWidth;
    const pageH = pageEl.clientHeight;
    const gap = 56;
    const colW = cols === 1 ? bookW : (bookW - gap) / cols;

    if (!measureEl) {
      measureEl = document.createElement('div');
      measureEl.id = 'nvl-measure';
      root.appendChild(measureEl);
    }
    measureEl.style.width = colW + 'px';

    pages = [];
    let i = 0;
    const n = paraEls.length;
    while (i < n) {
      const page = [];
      for (let c = 0; c < cols && i < n; c++) {
        measureEl.innerHTML = '';
        const used = [];
        let j = i;
        let overflow = false;
        for (; j < n; j++) {
          measureEl.appendChild(paraEls[j]);
          const r = paraEls[j].getBoundingClientRect();
          const m = measureEl.getBoundingClientRect();
          if (r.bottom - m.top > pageH + 2) {
            measureEl.removeChild(paraEls[j]);
            overflow = true;
            break;
          }
          used.push(j);
        }
        if (used.length === 0 && overflow && j < n) { used.push(j); j++; } // 超长段落强制放入
        for (const idx of used) page.push(idx);
        i = j;
        if (!used.length) break; // 安全退出
      }
      pages.push(page);
      if (!page.length) break; // 安全退出
    }
    measureEl.innerHTML = '';
  }

  function renderPage() {
    const idxs = pages[curPage] || [];
    pageEl.innerHTML = '';
    if (!idxs.length) {
      const p = document.createElement('p');
      p.className = 'nvl-p nvl-empty';
      p.textContent = '（本章暂无内容）';
      pageEl.appendChild(p);
    } else {
      for (const idx of idxs) pageEl.appendChild(paraEls[idx]);
    }
    curEl.textContent = '第 ' + (curPage + 1) + ' / ' + pages.length + ' 页';
  }

  function doRender() {
    if (root.style.display === 'none' || !hasContent) return;
    const raw = extractParas();
    if (!raw) return;
    titleEl.textContent = extractTitle();
    paraEls = buildParaEls(raw);
    const prevPage = curPage;
    paginate();
    if (pages.length) {
      curPage = Math.min(prevPage, pages.length - 1);
      if (curPage < 0) curPage = 0;
    } else curPage = 0;
    renderPage();
  }

  function scheduleRender(delay) {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(doRender, delay || 60);
  }

  /* ============================== 交互 ============================== */

  function flip(dir) {
    if (dir === -1 && curPage > 0) { curPage--; renderPage(); return; }
    if (dir === 1 && curPage < pages.length - 1) { curPage++; renderPage(); return; }
    if (pendingTurn === dir) {
      clearTimeout(pendingTimer);
      pendingTurn = null;
      turnChapter(dir);
      return;
    }
    pendingTurn = dir;
    toast(dir === -1 ? '已是第一页 · 再点一次切换到上一章' : '已是最后一页 · 再点一次切换到下一章');
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(function () { pendingTurn = null; }, 2500);
  }

  function turnChapter(dir) {
    const label = dir === -1 ? '上一章' : '下一章';
    const btns = Array.prototype.filter.call(document.querySelectorAll('button'), function (b) {
      return (b.innerText || '').trim() === label;
    });
    const btn = btns.find(function (b) { return b.offsetParent !== null; }) || btns[0];
    if (!btn) { toast('未找到「' + label + '」按钮'); return; }
    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true' || /disabled/i.test(btn.className)) {
      toast(dir === -1 ? '已经是第一章了' : '已经是最后一章了');
      return;
    }
    btn.click();
  }

  function openOriginalSettings() {
    closeMenu();
    const btns = Array.prototype.filter.call(document.querySelectorAll('button'), function (b) {
      return (b.innerText || '').trim() === '设置';
    });
    const btn = btns.find(function (b) { return b.offsetParent !== null; }) || btns[0];
    if (!btn) { toast('未找到原网页设置按钮'); return; }
    btn.click();
    toast('已打开原网页设置');
  }

  function openMenu() { menuEl.hidden = false; menuOpen = true; }
  function closeMenu() { menuEl.hidden = true; menuOpen = false; }
  function openPanel() { panelEl.classList.add('nvl-open'); panelOpen = true; }
  function closePanel() { panelEl.classList.remove('nvl-open'); panelOpen = false; }

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.style.opacity = '0'; }, 2200);
  }

  function toggleReader() {
    settings.enabled = !settings.enabled;
    saveSettings();
    if (settings.enabled) {
      root.style.display = 'block';
      doRender();
    } else {
      root.style.display = 'none';
      closePanel(); closeMenu();
    }
    refreshFloat();
  }

  function refreshFloat() {
    floatBtn.textContent = settings.enabled ? '✕ 退出' : '📖 阅读';
    floatBtn.title = settings.enabled ? '退出阅读器' : '打开阅读器';
  }

  /* ============================== 面板规则列表 ============================== */

  function renderRules() {
    const box = qs('#nvl-rules', root);
    box.innerHTML = '';
    settings.styles.forEach(function (r) {
      const row = document.createElement('div');
      row.className = 'nvl-rule' + (isValidRegex(r.pattern) ? '' : ' nvl-invalid');
      row.innerHTML =
        '<input type="checkbox" class="nvl-r-en" ' + (r.enabled ? 'checked' : '') + '>' +
        '<input type="text" class="nvl-r-pat" placeholder="正则，如 ^　.*$" value="' + esc(r.pattern) + '">' +
        '<input type="text" class="nvl-r-css" placeholder="CSS，如 color:red" value="' + esc(r.css) + '">' +
        '<button class="nvl-r-del" title="删除">×</button>';
      row.querySelector('.nvl-r-en').addEventListener('change', function (e) {
        r.enabled = e.target.checked; saveSettings(); scheduleRender();
      });
      row.querySelector('.nvl-r-pat').addEventListener('input', function (e) {
        r.pattern = e.target.value;
        row.classList.toggle('nvl-invalid', !isValidRegex(r.pattern));
        saveSettings(); scheduleRender(250);
      });
      row.querySelector('.nvl-r-css').addEventListener('input', function (e) {
        r.css = e.target.value; saveSettings(); scheduleRender(250);
      });
      row.querySelector('.nvl-r-del').addEventListener('click', function () {
        settings.styles = settings.styles.filter(function (x) { return x.id !== r.id; });
        saveSettings(); renderRules(); scheduleRender();
      });
      box.appendChild(row);
    });
  }

  function renderRepls() {
    const box = qs('#nvl-repls', root);
    box.innerHTML = '';
    settings.replacements.forEach(function (r) {
      const row = document.createElement('div');
      row.className = 'nvl-rule' + (r.kind === 'regex' && !isValidRegex(r.pattern) ? ' nvl-invalid' : '');
      row.innerHTML =
        '<input type="checkbox" class="nvl-r-en" ' + (r.enabled ? 'checked' : '') + '>' +
        '<select class="nvl-r-kind">' +
        '<option value="string"' + (r.kind === 'string' ? ' selected' : '') + '>字符串</option>' +
        '<option value="regex"' + (r.kind === 'regex' ? ' selected' : '') + '>正则</option></select>' +
        '<input type="text" class="nvl-r-pat" placeholder="查找" value="' + esc(r.pattern) + '">' +
        '<input type="text" class="nvl-r-rep" placeholder="替换为" value="' + esc(r.replacement) + '">' +
        '<button class="nvl-r-del" title="删除">×</button>';
      row.querySelector('.nvl-r-en').addEventListener('change', function (e) {
        r.enabled = e.target.checked; saveSettings(); scheduleRender();
      });
      row.querySelector('.nvl-r-kind').addEventListener('change', function (e) {
        r.kind = e.target.value;
        row.classList.toggle('nvl-invalid', r.kind === 'regex' && !isValidRegex(r.pattern));
        saveSettings(); scheduleRender();
      });
      row.querySelector('.nvl-r-pat').addEventListener('input', function (e) {
        r.pattern = e.target.value;
        row.classList.toggle('nvl-invalid', r.kind === 'regex' && !isValidRegex(r.pattern));
        saveSettings(); scheduleRender(250);
      });
      row.querySelector('.nvl-r-rep').addEventListener('input', function (e) {
        r.replacement = e.target.value; saveSettings(); scheduleRender(250);
      });
      row.querySelector('.nvl-r-del').addEventListener('click', function () {
        settings.replacements = settings.replacements.filter(function (x) { return x.id !== r.id; });
        saveSettings(); renderRepls(); scheduleRender();
      });
      box.appendChild(row);
    });
  }

  function syncPanelUI() {
    // 分栏
    Array.prototype.forEach.call(qs('#nvl-set-cols', root).querySelectorAll('button'), function (b) {
      b.classList.toggle('active', b.dataset.v === settings.columns);
    });
    // 主题
    const tb = qs('#nvl-themes', root);
    tb.innerHTML = '';
    Object.keys(THEMES).forEach(function (key) {
      const t = THEMES[key];
      const b = document.createElement('button');
      b.className = 'nvl-theme' + (settings.theme === key ? ' active' : '');
      b.style.background = t.bg;
      b.style.color = t.fg;
      b.textContent = '文';
      b.title = t.name;
      b.addEventListener('click', function () {
        settings.theme = key;
        saveSettings(); applyVars(); syncPanelUI(); scheduleRender();
      });
      tb.appendChild(b);
    });
    // 滑块
    const fs = qs('#nvl-set-fs', root);
    fs.value = settings.fontSize;
    qs('#nvl-set-fs-v', root).textContent = settings.fontSize + 'px';
    const lh = qs('#nvl-set-lh', root);
    lh.value = Math.round(settings.lineHeight * 10);
    qs('#nvl-set-lh-v', root).textContent = settings.lineHeight.toFixed(1);
    // 点击翻页区域比例
    function syncTap(id, showId, key) {
      qs(id, root).value = settings[key];
      qs(showId, root).textContent = settings[key] + '%';
    }
    syncTap('#nvl-set-tl', '#nvl-set-tl-v', 'tapLeft');
    syncTap('#nvl-set-tr', '#nvl-set-tr-v', 'tapRight');
    syncTap('#nvl-set-tb', '#nvl-set-tb-v', 'tapBottom');
  }

  /* ============================== 实时同步 ============================== */

  function isContentMutation(m) {
    const list = [m.target];
    if (m.addedNodes) for (const n of m.addedNodes) list.push(n);
    if (m.removedNodes) for (const n of m.removedNodes) list.push(n);
    return list.some(function (n) {
      if (!n) return false;
      const el = n.nodeType === 1 ? n : n.parentElement;
      if (!el || !el.classList) return false;
      return el.classList.contains('chapter-content') || !!(el.closest && el.closest('.chapter-content'));
    });
  }

  function setupObserver() {
    if (observer) return;
    observer = new MutationObserver(function (muts) {
      for (const m of muts) {
        if (isContentMutation(m)) { scheduleRender(400); return; }
      }
    });
    observer.observe(document.body, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ['class', 'style'],
    });
  }

  function checkUrl() {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    const has = !!document.querySelector('.chapter-content');
    hasContent = has;
    floatBtn.style.display = has ? 'inline-flex' : 'none';
    if (!has) { root.style.display = 'none'; closePanel(); closeMenu(); return; }
    curPage = 0;
    if (settings.enabled) { root.style.display = 'block'; refreshFloat(); scheduleRender(400); }
  }

  /* ============================== 初始化 ============================== */

  function init() {
    buildUI();
    applyVars();
    syncPanelUI();
    renderRules();
    renderRepls();
    refreshFloat();
    setupObserver();
    setInterval(checkUrl, 600);

    const findTimer = setInterval(function () {
      if (!document.querySelector('.chapter-content')) return;
      clearInterval(findTimer);
      hasContent = true;
      floatBtn.style.display = 'inline-flex';
      if (settings.enabled) {
        root.style.display = 'block';
        doRender();
      }
    }, 500);

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () { scheduleRender(80); });
    }
    window.addEventListener('resize', debounce(function () {
      applyVars(); scheduleRender(160);
    }, 250));
    window.addEventListener('orientationchange', function () {
      applyVars(); scheduleRender(160);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
