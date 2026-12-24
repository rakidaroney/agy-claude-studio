import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import cdp from '../src/cdp.js';

test('buildInjectExpression and REMOVE_EXPRESSION compile cleanly as valid JS', () => {
  const injectExpr = cdp.buildInjectExpression();
  const removeExpr = cdp.REMOVE_EXPRESSION;
  assert.doesNotThrow(() => new vm.Script(injectExpr));
  assert.doesNotThrow(() => new vm.Script(removeExpr));
  assert.ok(injectExpr.includes('ag-claude-studio-css'));
  assert.ok(injectExpr.includes('ag-cs-home-panel'));
  assert.ok(removeExpr.includes('window.__agClaudeStudio.destroy'));
});

test('inject expression mounts and REMOVE_EXPRESSION cleanly tears down on simulated Antigravity DOM', async () => {
  function makeNode(tag, opts = {}) {
    const attrs = new Map(Object.entries(opts.attrs || {}));
    const listeners = new Map();
    const children = [];
    const classes = new Set((opts.className || '').split(/\s+/).filter(Boolean));
    const node = {
      tagName: tag.toUpperCase(),
      id: opts.id || '',
      style: {
        _props: {},
        setProperty(k, v) { this._props[k] = String(v); },
        getPropertyValue(k) { return this._props[k] || ''; },
        removeProperty(k) { delete this._props[k]; },
      },
      classList: {
        contains: (c) => classes.has(c),
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
      },
      get className() { return Array.from(classes).join(' '); },
      set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
      children,
      parentElement: null,
      parentNode: null,
      isConnected: true,
      _text: opts.text || '',
      get textContent() {
        return children.length ? children.map((c) => c.textContent).join('') : this._text;
      },
      set textContent(v) {
        children.length = 0;
        this._text = String(v);
      },
      set innerHTML(html) {
        children.length = 0;
        this._html = html;
      },
      get innerHTML() { return this._html || ''; },
      get childElementCount() { return children.length; },
      get firstChild() { return children[0] || null; },
      get nextSibling() {
        if (!this.parentElement) return null;
        const idx = this.parentElement.children.indexOf(this);
        return idx >= 0 ? this.parentElement.children[idx + 1] || null : null;
      },
      get lastElementChild() { return children[children.length - 1] || null; },
      clientWidth: opts.clientWidth ?? 900,
      clientHeight: opts.clientHeight ?? 700,
      width: 0,
      height: 0,
      appendChild(ch) {
        ch.parentElement = this;
        ch.parentNode = this;
        children.push(ch);
        return ch;
      },
      insertBefore(ch, ref) {
        ch.parentElement = this;
        ch.parentNode = this;
        const idx = ref ? children.indexOf(ref) : -1;
        if (idx >= 0) children.splice(idx, 0, ch);
        else children.push(ch);
        return ch;
      },
      removeChild(ch) {
        const idx = children.indexOf(ch);
        if (idx >= 0) children.splice(idx, 1);
        ch.parentElement = null;
        ch.parentNode = null;
        return ch;
      },
      remove() {
        if (this.parentElement) this.parentElement.removeChild(this);
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'id') this.id = String(v);
      },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) { attrs.delete(k); },
      toggleAttribute(k, force) {
        const on = force === undefined ? !attrs.has(k) : Boolean(force);
        if (on) attrs.set(k, ''); else attrs.delete(k);
        return on;
      },
      addEventListener(ev, cb) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(cb);
      },
      removeEventListener(ev, cb) {
        const arr = listeners.get(ev);
        if (!arr) return;
        const idx = arr.indexOf(cb);
        if (idx >= 0) arr.splice(idx, 1);
      },
      dispatch(ev, payload = {}) {
        const list = listeners.get(ev) || [];
        for (const fn of [...list]) fn({ type: ev, stopPropagation() {}, preventDefault() {}, ...payload });
      },
      getContext() { return null; },
      getBoundingClientRect() { return { left: 0, top: 0, right: 480, bottom: 300, width: 480, height: 300 }; },
      animate() { return { cancel() {}, finished: Promise.resolve() }; },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (matches(cur, sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children) {
            if (matches(c, sel)) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
    };
    return node;
  }

  function matchesSimple(node, simple) {
    let rest = simple.trim();
    if (!rest) return false;
    const tagMatch = /^[a-zA-Z0-9_-]+/.exec(rest);
    if (tagMatch) {
      if (node.tagName !== tagMatch[0].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    while (rest.length > 0) {
      if (rest[0] === '#') {
        const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
        if (!m || node.id !== m[1]) return false;
        rest = rest.slice(m[0].length);
      } else if (rest[0] === '.') {
        const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
        if (!m || !node.classList.contains(m[1])) return false;
        rest = rest.slice(m[0].length);
      } else if (rest[0] === '[') {
        const m = /^\[([^\]=]+)(?:="([^"]*)")?\]/.exec(rest);
        if (!m) return false;
        const ok = m[2] === undefined ? node.hasAttribute(m[1]) : node.getAttribute(m[1]) === m[2];
        if (!ok) return false;
        rest = rest.slice(m[0].length);
      } else {
        return false;
      }
    }
    return true;
  }

  function matches(node, selector) {
    return selector.split(',').some((part) => {
      const tokens = part.trim().split(/\s+/).filter(Boolean);
      if (tokens.length === 0) return false;
      if (!matchesSimple(node, tokens[tokens.length - 1])) return false;
      let cur = node.parentElement;
      let idx = tokens.length - 2;
      while (cur && idx >= 0) {
        if (matchesSimple(cur, tokens[idx])) idx--;
        cur = cur.parentElement;
      }
      return idx < 0;
    });
  }

  const html = makeNode('html');
  const head = makeNode('head');
  const body = makeNode('body', { className: 'theme-dark' });
  html.appendChild(head);
  html.appendChild(body);

  // Build simulated Antigravity top-right pane toolbar + Home DOM
  const paneToolbar = makeNode('div', { attrs: { 'data-testid': 'pane-titlebar-toolbar' } });
  const existingToolbarBtn = makeNode('button', { text: 'Split' });
  paneToolbar.appendChild(existingToolbarBtn);
  body.appendChild(paneToolbar);

  const home = makeNode('div', { className: 'agy-home' });
  const scrollWrap = makeNode('div');
  const scrollCol = makeNode('div');
  const greeting = makeNode('div', { attrs: { 'data-testid': 'home-greeting' } });
  const h1 = makeNode('h1', { className: 'home-greeting-title', text: 'Welcome back, girl. Where should we pick up?' });
  greeting.appendChild(h1);
  scrollCol.appendChild(greeting);
  scrollWrap.appendChild(scrollCol);
  home.appendChild(scrollWrap);

  const inputBox = makeNode('div', { id: 'antigravity.agentSidePanelInputBox', attrs: { 'data-testid': 'agent-input-box' } });
  const queuedWrap = makeNode('div', { className: 'relative z-[1] flex flex-col gap-2 w-full hidden-if-empty mb-2' });
  const queuedCard = makeNode('div', { text: '排队中的消息 1 · 智能体完成后发送' });
  queuedWrap.appendChild(queuedCard);
  inputBox.appendChild(queuedWrap);
  const composerShell = makeNode('div', { id: 'antigravity.agentSidePanelInputBox', className: 'surface-composer' });
  const card = makeNode('div', { className: 'surface-composer-card' });
  const editorWrap = makeNode('div', { className: 'relative w-full' });
  const placeholder = makeNode('p', { className: 'pointer-events-none', text: '有问题尽管问' });
  const editorEl = makeNode('div', { attrs: { contenteditable: 'true', 'data-lexical-editor': 'true' } });
  editorWrap.appendChild(placeholder);
  editorWrap.appendChild(editorEl);
  const footer = makeNode('div', { className: 'agy-composer-footer' });
  const modelBtn = makeNode('button', { attrs: { 'data-testid': 'model-selector-trigger' } });
  const modelSpan = makeNode('span', { text: 'Gemini 4 Argon' });
  const effortSpan = makeNode('span', { className: 'opacity-70', text: ' Low' });
  modelSpan.appendChild(effortSpan);
  modelBtn.appendChild(modelSpan);
  footer.appendChild(modelBtn);
  card.appendChild(editorWrap);
  card.appendChild(footer);
  composerShell.appendChild(card);
  inputBox.appendChild(composerShell);
  home.appendChild(inputBox);
  body.appendChild(home);

  // Simulated Settings dialog containing General BEFORE Appearance
  const dialog = makeNode('div', { attrs: { role: 'dialog' } });
  const generalPanel = makeNode('div', { className: 'p-6 flex flex-col gap-4' });
  const generalH2 = makeNode('h2', { text: '常规' });
  const generalSec = makeNode('div', { className: 'space-y-2' });
  generalPanel.appendChild(generalH2);
  generalPanel.appendChild(generalSec);
  const appearancePanel = makeNode('div', { className: 'p-6 flex flex-col gap-4' });
  const appearanceH2 = makeNode('h2', { text: '外观' });
  const appearanceWrap = makeNode('div', { className: 'flex flex-col gap-8' });
  const appearanceSec = makeNode('div', { className: 'space-y-2' });
  appearanceWrap.appendChild(appearanceSec);
  appearancePanel.appendChild(appearanceH2);
  appearancePanel.appendChild(appearanceWrap);
  dialog.appendChild(generalPanel);
  dialog.appendChild(appearancePanel);
  body.appendChild(dialog);

  const doc = {
    documentElement: html,
    head,
    body,
    hidden: false,
    createElement: (t) => makeNode(t),
    getElementById: (id) => html.querySelector('#' + id),
    querySelector: (s) => html.querySelector(s),
    querySelectorAll: (s) => html.querySelectorAll(s),
    addEventListener() {},
    removeEventListener() {},
  };

  const timers = new Set();
  const sandbox = {
    window: null,
    globalThis: null,
    document: doc,
    navigator: { language: 'zh-CN' },
    location: { pathname: '/' },
    localStorage: { _m: {}, getItem(k) { return this._m[k] || null; }, setItem(k, v) { this._m[k] = String(v); } },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false }),
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout: (fn, ms) => { const id = setTimeout(fn, ms); timers.add(id); return id; },
    clearTimeout: (id) => { timers.delete(id); clearTimeout(id); },
    setInterval: () => 1,
    clearInterval: () => {},
    performance: { now: () => Date.now() },
    Math,
    Date,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Promise,
    Uint8Array,
    Float32Array,
    Intl,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  try {
    const res = vm.runInNewContext(cdp.buildInjectExpression(cdp.DEFAULT_CONFIG), sandbox);
    assert.equal(res.status, 'ok');
    assert.equal(html.getAttribute('data-ag-cs-style'), '1');
    assert.equal(html.getAttribute('data-ag-cs-palette'), 'claude');
    assert.equal(html.getAttribute('data-ag-cs-home'), 'studio');
    assert.equal(h1.textContent, "What's up next?");
    assert.equal(placeholder.getAttribute('data-ag-cs-placeholder'), '描述任务或提出问题');
    assert.equal(effortSpan.getAttribute('data-ag-cs-effort'), 'low');
    assert.equal(effortSpan.classList.contains('ag-cs-effort-badge'), true);
    assert.ok(head.querySelector('#ag-claude-studio-css'));
    assert.ok(home.querySelector('.ag-cs-home-panel'));
    assert.ok(home.querySelector('.ag-cs-ripple-host'));
    assert.ok(home.querySelector('.ag-cs-ripple-canvas'));

    const injectedCss = head.querySelector('#ag-claude-studio-css')?.textContent || '';
    assert.ok(injectedCss.includes('width: 264px'));
    assert.ok(injectedCss.includes('[data-effort-theme="light"]'));

    // Smooth typing caret overlay is mounted on editor host
    assert.equal(editorWrap.getAttribute('data-ag-cs-caret-host'), '1');
    assert.ok(editorWrap.querySelector('.ag-cs-smooth-caret'));

    // Interactive Thinking Effort Slider Popover (Claude Code & ChatGPT Codex Styles — NO inline style switch)
    assert.equal(sandbox.globalThis.__agCsPerfAssets, undefined);

    // Switch to Claude Code effort style with explicit dark palette to test dark Claude slider popover
    doc.hidden = true;
    sandbox.window.__agClaudeStudio.refreshConfig({ ...cdp.DEFAULT_CONFIG, palette: 'claude-dark', effortSliderStyle: 'claude' });
    await new Promise((r) => setTimeout(r, 80));
    doc.hidden = false;

    sandbox.window.__agClaudeStudio.openEffortPopover(effortSpan, modelBtn);
    const effortPop = body.querySelector('.ag-cs-effort-popover');
    assert.ok(effortPop);
    assert.equal(effortPop.getAttribute('data-effort-style'), 'claude');
    assert.equal(effortPop.getAttribute('data-effort-theme'), 'dark');
    assert.ok(effortPop.innerHTML.includes('ag-cs-effort-matrix'));
    assert.ok(effortPop.innerHTML.includes('ag-cs-effort-knob'));
    assert.ok(effortPop.innerHTML.includes('ag-cs-effort-value-slot'));
    assert.equal(effortPop.innerHTML.includes('ag-cs-effort-style-switch'), false);

    // Explicit light palette (obsidian / claude) must update popover theme attributes to "light" even under dark host
    body.className = 'theme-dark';
    doc.hidden = true;
    sandbox.window.__agClaudeStudio.refreshConfig({ ...cdp.DEFAULT_CONFIG, effortSliderStyle: 'claude', palette: 'obsidian' });
    await new Promise((r) => setTimeout(r, 80));
    doc.hidden = false;
    assert.equal(effortPop.getAttribute('data-effort-theme'), 'light');

    // Switch Effort Slider to ChatGPT (Codex) style via settings refresh (with host palette under body.theme-dark -> dark)
    doc.hidden = true;
    sandbox.window.__agClaudeStudio.refreshConfig({
      ...cdp.DEFAULT_CONFIG,
      palette: 'host',
      usageStatsEnabled: true,
      effortSliderStyle: 'chatgpt',
    });
    await new Promise((r) => setTimeout(r, 80));
    doc.hidden = false;
    sandbox.window.__agClaudeStudio.openEffortPopover(effortSpan, modelBtn); // closes first
    sandbox.window.__agClaudeStudio.openEffortPopover(effortSpan, modelBtn); // reopens in chatgpt (Codex) style
    const codexPop = body.querySelector('.ag-cs-effort-popover');
    assert.ok(codexPop);
    assert.equal(codexPop.getAttribute('data-effort-style'), 'chatgpt');
    assert.equal(codexPop.getAttribute('data-effort-theme'), 'dark');
    assert.ok(codexPop.innerHTML.includes('ag-cs-codex-track'));
    assert.ok(codexPop.innerHTML.includes('ag-cs-codex-fill'));
    assert.ok(codexPop.innerHTML.includes('ag-cs-codex-energy'));
    assert.ok(codexPop.innerHTML.includes('ag-cs-codex-stars'));
    assert.equal((codexPop.innerHTML.match(/class="ag-cs-codex-star"/g) || []).length, 22);
    assert.ok(codexPop.innerHTML.includes('ag-cs-codex-knob'));

    // Context HUD popover opens cleanly with NO embedded settings controls, concise tab names, and clamps maxHeight on short viewports
    sandbox.window.innerHeight = 650;
    const origAnchorRect = modelBtn.getBoundingClientRect;
    modelBtn.getBoundingClientRect = () => ({ left: 260, top: 560, right: 390, bottom: 584, width: 130, height: 24 });
    sandbox.window.__agClaudeStudio.openContextPopover(modelBtn, 'quotas');
    const ctxPop = body.querySelector('.ag-cs-ctx-popover');
    assert.ok(ctxPop);
    assert.equal(ctxPop.style.maxHeight, '544px');
    assert.ok(parseInt(ctxPop.style.top, 10) + 300 <= 560);
    modelBtn.getBoundingClientRect = origAnchorRect;
    sandbox.window.innerHeight = 900;
    assert.ok(ctxPop.innerHTML.includes('模型配额'));
    assert.ok(ctxPop.innerHTML.includes('工具/代理 (0)'));
    assert.equal(ctxPop.innerHTML.includes('ag-cs-ctx-settings-list'), false);
    assert.equal(ctxPop.innerHTML.includes('Token HUD 与圆环快捷设置'), false);
    assert.equal(ctxPop.innerHTML.includes('data-hud-key'), false);

    // Legacy Settings -> Appearance section must NOT be injected (settings now live in right Aux Pane)
    assert.equal(generalPanel.querySelector('#ag-cs-settings-sec'), null);
    assert.equal(appearancePanel.querySelector('#ag-cs-settings-sec'), null);

    // Verify all 5 languages refresh live across home dashboard, composer placeholder, context popover, and effort popover
    const checkLangSwitch = async (targetLang, expectedOverviewTab, expectedPlaceholder, expectedQuotaTab) => {
      doc.hidden = true;
      sandbox.window.__agClaudeStudio.refreshConfig({
        ...cdp.DEFAULT_CONFIG,
        usageStatsEnabled: true,
        language: targetLang,
      });
      await new Promise((r) => setTimeout(r, 60));
      doc.hidden = false;
      assert.equal(html.getAttribute('data-ag-cs-lang'), targetLang);
      assert.equal(home.querySelector('.ag-cs-home-tab[data-tab="overview"]')?.textContent, expectedOverviewTab);
      assert.equal(placeholder.getAttribute('data-ag-cs-placeholder'), expectedPlaceholder);
      assert.ok(ctxPop.innerHTML.includes(expectedQuotaTab));
    };

    await checkLangSwitch('zh-TW', '概覽', '描述任務或提出問題', '模型配額');
    await checkLangSwitch('yue', '概覽', '寫低你想做嘅任務或者問題', '模型配額');
    await checkLangSwitch('en', 'Overview', 'How can I help you today?', 'Quotas');
    assert.equal(html.hasAttribute('data-ag-cs-cjk'), false);
    await checkLangSwitch('ja', '概要', 'タスクの説明や質問を入力してください', 'クォータ');
    assert.equal(html.getAttribute('data-ag-cs-cjk'), '1');
    await checkLangSwitch('zh-CN', '概览', '描述任务或提出问题', '模型配额');

    // Also verify live open Effort Popover refreshes across languages
    sandbox.window.__agClaudeStudio.openEffortPopover(effortSpan, modelBtn);
    const activeEffortPop = body.querySelector('.ag-cs-effort-popover');
    assert.ok(activeEffortPop);
    assert.ok(activeEffortPop.innerHTML.includes('推理等级'));
    sandbox.window.__agClaudeStudio.refreshConfig({ ...cdp.DEFAULT_CONFIG, usageStatsEnabled: true, language: 'ja' });
    assert.ok(activeEffortPop.innerHTML.includes('推論レベル'));
    sandbox.window.__agClaudeStudio.refreshConfig({ ...cdp.DEFAULT_CONFIG, usageStatsEnabled: true, language: 'en' });
    assert.ok(activeEffortPop.innerHTML.includes('Reasoning effort'));
    sandbox.window.__agClaudeStudio.refreshConfig({ ...cdp.DEFAULT_CONFIG, usageStatsEnabled: true, language: 'zh-CN' });
    assert.ok(activeEffortPop.innerHTML.includes('推理等级'));

    // When model selector is locked during a running turn, effort popover closes and refuses to open
    modelBtn.disabled = true;
    sandbox.window.__agClaudeStudio.openEffortPopover(effortSpan, modelBtn);
    assert.equal(body.querySelector('.ag-cs-effort-popover'), null, 'Effort popover must stay closed when model selector is disabled');
    modelBtn.disabled = false;

    // Refreshing palette externally updates palette attribute immediately
    doc.hidden = true;
    sandbox.window.__agClaudeStudio.refreshConfig({ ...cdp.DEFAULT_CONFIG, palette: 'claude' });
    await new Promise((r) => setTimeout(r, 80));
    doc.hidden = false;
    assert.equal(html.getAttribute('data-ag-cs-palette'), 'claude');
    assert.equal(html.getAttribute('data-ag-cs-effort-accent'), 'on');

    // Effort word-boundary guard: "Flow" inside a model label must not be tagged "low"
    effortSpan.textContent = 'Flow';
    doc.hidden = true;
    sandbox.window.__agClaudeStudio.refreshConfig({ ...cdp.DEFAULT_CONFIG, palette: 'obsidian' });
    await new Promise((r) => setTimeout(r, 80));
    doc.hidden = false;
    assert.equal(html.getAttribute('data-ag-cs-palette'), 'obsidian');
    assert.equal(effortSpan.hasAttribute('data-ag-cs-effort'), false);

    // Standalone Glass Effect toggle & no top-bar theme capsule
    assert.equal(paneToolbar.querySelector('#ag-cs-theme-selector'), null, 'Top-bar theme capsule must not mount');
    assert.equal(html.getAttribute('data-ag-cs-glass'), 'on', 'glassEffect defaults to on');
    sandbox.window.__agClaudeStudio.refreshConfig({ ...cdp.DEFAULT_CONFIG, glassEffect: false });
    assert.equal(html.getAttribute('data-ag-cs-glass'), 'off');
    sandbox.window.__agClaudeStudio.refreshConfig({ ...cdp.DEFAULT_CONFIG, glassEffect: true });
    assert.equal(html.getAttribute('data-ag-cs-glass'), 'on');

    // Legacy aurora palette in config sanitizes cleanly to obsidian
    assert.equal(cdp.sanitizeConfig({ palette: 'gemini' }).palette, 'obsidian');
    assert.equal(cdp.sanitizeConfig({ paletteEnabled: false, palette: 'gemini' }).palette, 'host');
    // Teardown must cleanly remove everything and restore host greeting text!
    const rem = vm.runInNewContext(cdp.REMOVE_EXPRESSION, sandbox);
    assert.ok(rem.removed >= 1);
    assert.equal(html.hasAttribute('data-ag-cs-style'), false);
    assert.equal(html.hasAttribute('data-ag-cs-effort-accent'), false);
    assert.equal(html.hasAttribute('data-ag-cs-glass'), false);
    assert.equal(html.hasAttribute('data-ag-cs-lang'), false);
    assert.equal(html.hasAttribute('data-ag-cs-cjk'), false);
    assert.equal(html.hasAttribute('data-ag-custom-theme'), false);
    assert.equal(html.hasAttribute('data-aux-pane-maximized'), false);
    assert.equal(html.style.getPropertyValue('--antigravity-active-theme-id'), '');
    assert.equal(head.querySelector('#ag-cs-aurora-theme-css'), null);
    assert.equal(paneToolbar.querySelector('#ag-cs-theme-selector'), null);
    assert.equal(body.querySelector('#ag-cs-theme-dropdown'), null);
    assert.equal(sandbox.globalThis.__agCsCustomThemes, undefined);
    assert.equal(sandbox.globalThis.__agCsEffortCore, undefined);
    assert.equal(sandbox.globalThis.__agCsCleanups, undefined);
    assert.equal(h1.textContent, 'Welcome back, girl. Where should we pick up?');
    assert.equal(placeholder.hasAttribute('data-ag-cs-placeholder'), false);
    assert.equal(effortSpan.hasAttribute('data-ag-cs-effort'), false);
    assert.equal(home.querySelector('.ag-cs-home-panel'), null);
    assert.equal(home.querySelector('.ag-cs-ripple-host'), null);
    assert.equal(home.querySelector('.ag-cs-ripple-canvas'), null);
    assert.equal(dialog.querySelector('#ag-cs-settings-sec'), null);
  } finally {
    for (const id of timers) clearTimeout(id);
  }
});

test('buildInjectExpression defers cleanly when documentElement is null at document-start and mounts on DOMContentLoaded', () => {
  const docListeners = new Map();
  let htmlEl = null;
  let headEl = null;
  let bodyEl = null;
  const attrs = new Map();
  const makeStub = (tag) => ({
    tagName: tag.toUpperCase(),
    id: '',
    children: [],
    parentNode: null,
    parentElement: null,
    classList: { contains: () => false, add() {}, remove() {} },
    get lastElementChild() { return this.children[this.children.length - 1] || null; },
    appendChild(c) { c.parentNode = this; c.parentElement = this; this.children.push(c); return c; },
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; c.parentElement = null; return c; },
    remove() { if (this.parentElement) this.parentElement.removeChild(this); },
    setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'id') this.id = String(v); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) { attrs.delete(k); },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    style: { setProperty() {}, getPropertyValue() { return ''; }, removeProperty() {} },
  });

  const doc = {
    get documentElement() { return htmlEl; },
    get head() { return headEl; },
    get body() { return bodyEl; },
    hidden: false,
    readyState: 'loading',
    createElement: (t) => makeStub(t),
    getElementById(id) {
      return headEl?.children?.find((c) => c.id === id) || htmlEl?.children?.find((c) => c.id === id) || null;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(ev, fn) {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
    removeEventListener(ev, fn) {
      const arr = docListeners.get(ev);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
  };

  let observedNode = null;
  const timers = new Set();
  const sandbox = {
    window: null,
    globalThis: null,
    document: doc,
    navigator: { language: 'zh-CN' },
    location: { pathname: '/' },
    localStorage: { _m: {}, getItem(k) { return this._m[k] || null; }, setItem(k, v) { this._m[k] = String(v); } },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false }),
    MutationObserver: class {
      observe(node) {
        if (!node) throw new TypeError('parameter 1 is not of type Node');
        observedNode = node;
      }
      disconnect() {}
    },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout: (fn, ms) => { const id = setTimeout(fn, ms); timers.add(id); return id; },
    clearTimeout: (id) => { timers.delete(id); clearTimeout(id); },
    setInterval: () => 1,
    clearInterval: () => {},
    performance: { now: () => Date.now() },
    Math, Date, JSON, Map, Set, Array, Object, String, Number, Boolean, Promise, Uint8Array, Float32Array, Intl,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  try {
    const res = vm.runInNewContext(cdp.buildInjectExpression(), sandbox);
    assert.equal(res.status, 'deferred');
    assert.equal(sandbox.window.__agClaudeStudio, undefined);

    // Simulate document parsing completing
    htmlEl = makeStub('html');
    headEl = makeStub('head');
    bodyEl = makeStub('body');
    htmlEl.appendChild(headEl);
    htmlEl.appendChild(bodyEl);
    doc.readyState = 'interactive';
    for (const fn of [...(docListeners.get('DOMContentLoaded') || [])]) fn();

    assert.ok(sandbox.window.__agClaudeStudio, 'Expected __agClaudeStudio to mount after DOMContentLoaded');
    assert.equal(observedNode, htmlEl);
    assert.ok(headEl.children.some((c) => c.id === cdp.STYLE_ID));
    assert.equal(attrs.get('data-ag-cs-style'), '1');

    vm.runInNewContext(cdp.REMOVE_EXPRESSION, sandbox);
    assert.equal(sandbox.window.__agClaudeStudio, undefined);
  } finally {
    for (const id of timers) clearTimeout(id);
  }
});
