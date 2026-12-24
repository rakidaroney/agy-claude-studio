import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const cdp = require('../src/cdp.js');

const STYLE_CSS = cdp.readCss();
const UI_RUNTIME_JS = cdp.readRuntimeBundle();

function createDomSandbox(opts = {}) {
  const docListeners = new Map();
  const winListeners = new Map();
  const rafQueue = [];
  let rafIdSeq = 1;
  let nowMs = 1000;
  let activeElement = null;
  let selectionObj = null;

  class MockClassList {
    constructor(el) {
      this.el = el;
    }
    _tokens() {
      return String(this.el._attrs.get('class') || '')
        .split(/\s+/)
        .filter(Boolean);
    }
    _save(arr) {
      this.el._attrs.set('class', arr.join(' '));
    }
    contains(c) {
      return this._tokens().includes(c);
    }
    add(...cs) {
      const s = new Set(this._tokens());
      for (const c of cs) if (c) s.add(c);
      this._save(Array.from(s));
    }
    remove(...cs) {
      const drop = new Set(cs);
      this._save(this._tokens().filter((x) => !drop.has(x)));
    }
    toggle(c, force) {
      const has = this.contains(c);
      const next = force === undefined ? !has : Boolean(force);
      if (next) this.add(c);
      else this.remove(c);
      return next;
    }
  }

  class MockStyle {
    constructor() {
      this._map = new Map();
    }
    setProperty(k, v) {
      this._map.set(String(k), String(v));
    }
    getPropertyValue(k) {
      return this._map.get(String(k)) || '';
    }
    removeProperty(k) {
      this._map.delete(String(k));
    }
    get transform() {
      return this._map.get('transform') || '';
    }
    set transform(v) {
      this._map.set('transform', String(v));
    }
    get height() {
      return this._map.get('height') || '';
    }
    set height(v) {
      this._map.set('height', String(v));
    }
    get transition() {
      return this._map.get('transition') || '';
    }
    set transition(v) {
      this._map.set('transition', String(v));
    }
  }

  class MockNode {
    constructor(nodeType, nodeName) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.parentNode = null;
      this.parentElement = null;
      this.childNodes = [];
      this._textContent = '';
    }
    get ownerDocument() {
      return documentObj;
    }
    get previousSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx > 0 ? this.parentNode.childNodes[idx - 1] : null;
    }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 && idx < this.parentNode.childNodes.length - 1 ? this.parentNode.childNodes[idx + 1] : null;
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === documentObj.documentElement || cur === documentObj) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get textContent() {
      if (this.nodeType === 3) return this._textContent;
      return this.childNodes.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      if (this.nodeType === 3) {
        this._textContent = String(v ?? '');
      } else {
        this.childNodes = [];
        if (v !== '' && v !== null && v !== undefined) {
          this.appendChild(documentObj.createTextNode(String(v)));
        }
      }
    }
  }

  class MockElement extends MockNode {
    constructor(tag) {
      super(1, String(tag).toUpperCase());
      this.tagName = this.nodeName;
      this._attrs = new Map();
      this._listeners = new Map();
      this.classList = new MockClassList(this);
      this.style = new MockStyle();
      this._rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      this._clientRects = null;
      this.clientLeft = 0;
      this.clientTop = 0;
      this.clientWidth = 0;
      this.clientHeight = 0;
      this.scrollLeft = 0;
      this.scrollTop = 0;
      this.scrollHeight = 0;
      this._innerHTML = '';
    }
    get id() {
      return this._attrs.get('id') || '';
    }
    set id(v) {
      this._attrs.set('id', String(v));
    }
    get className() {
      return this._attrs.get('class') || '';
    }
    set className(v) {
      this._attrs.set('class', String(v));
    }
    get children() {
      return this.childNodes.filter((n) => n.nodeType === 1);
    }
    get childElementCount() {
      return this.children.length;
    }
    get firstElementChild() {
      return this.children[0] || null;
    }
    get innerHTML() {
      return this._innerHTML;
    }
    set innerHTML(v) {
      this._innerHTML = String(v || '');
      if (!this._innerHTML) this.childNodes = [];
    }
    setAttribute(k, v) {
      this._attrs.set(String(k), String(v));
    }
    getAttribute(k) {
      return this._attrs.has(String(k)) ? this._attrs.get(String(k)) : null;
    }
    hasAttribute(k) {
      return this._attrs.has(String(k));
    }
    removeAttribute(k) {
      this._attrs.delete(String(k));
    }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) {
        const idx = child.parentNode.childNodes.indexOf(child);
        if (idx >= 0) child.parentNode.childNodes.splice(idx, 1);
      }
      child.parentNode = this;
      child.parentElement = this;
      this.childNodes.push(child);
      return child;
    }
    insertBefore(child, ref) {
      if (!child) return child;
      if (!ref) return this.appendChild(child);
      if (child.parentNode) {
        const oldIdx = child.parentNode.childNodes.indexOf(child);
        if (oldIdx >= 0) child.parentNode.childNodes.splice(oldIdx, 1);
      }
      const idx = this.childNodes.indexOf(ref);
      child.parentNode = this;
      child.parentElement = this;
      if (idx >= 0) this.childNodes.splice(idx, 0, child);
      else this.childNodes.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
        child.parentElement = null;
      }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    append(...items) {
      for (const item of items) {
        this.appendChild(typeof item === 'string' ? documentObj.createTextNode(item) : item);
      }
    }
    animate() {
      return { playState: 'running', pause() {}, play() {}, cancel() {} };
    }
    contains(n) {
      let cur = n;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    getBoundingClientRect() {
      return { ...this._rect };
    }
    getClientRects() {
      return this._clientRects ? this._clientRects.map((r) => ({ ...r })) : [{ ...this._rect }];
    }
    addEventListener(ev, fn) {
      if (!this._listeners.has(ev)) this._listeners.set(ev, new Set());
      this._listeners.get(ev).add(fn);
    }
    removeEventListener(ev, fn) {
      this._listeners.get(ev)?.delete(fn);
    }
    dispatchEvent(ev) {
      const event = ev || {};
      event.target = event.target || this;
      event.preventDefault = event.preventDefault || (() => {});
      event.stopPropagation = event.stopPropagation || (() => {});
      for (const fn of this._listeners.get(event.type) || []) fn(event);
      return true;
    }
    setPointerCapture() {}
    releasePointerCapture() {}
    getAnimations() {
      return [];
    }
    matches(sel) {
      return matchSelector(this, sel);
    }
    closest(sel) {
      for (let cur = this; cur; cur = cur.parentElement) {
        if (cur.nodeType === 1 && matchSelector(cur, sel)) return cur;
      }
      return null;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (matchSelector(c, sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }

  function matchSingle(el, raw) {
    const s = raw.trim();
    if (!s) return false;
    if (s.includes(' ')) {
      const parts = s.split(/\s+/);
      if (!matchSingle(el, parts[parts.length - 1])) return false;
      let cur = el.parentElement;
      while (cur) {
        if (matchSingle(cur, parts[0])) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    let rest = s;
    const tagM = rest.match(/^([a-zA-Z0-9_-]+)/);
    if (tagM) {
      if (el.tagName !== tagM[1].toUpperCase()) return false;
      rest = rest.slice(tagM[1].length);
    }
    const tokenRe = /(\.[a-zA-Z0-9_-]+|#[a-zA-Z0-9_-]+|\[[^\]]+\])/g;
    let m;
    while ((m = tokenRe.exec(rest)) !== null) {
      const tok = m[1];
      if (tok.startsWith('.')) {
        if (!el.classList.contains(tok.slice(1))) return false;
      } else if (tok.startsWith('#')) {
        if (el.id !== tok.slice(1)) return false;
      } else {
        const am = tok.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
        if (!am) return false;
        const v = el.getAttribute(am[1]);
        if (am[2] === undefined) {
          if (v === null) return false;
        } else if (v !== am[2]) {
          return false;
        }
      }
    }
    return true;
  }

  function matchSelector(el, sel) {
    return String(sel)
      .split(',')
      .some((part) => matchSingle(el, part));
  }

  const htmlEl = new MockElement('html');
  const headEl = new MockElement('head');
  const bodyEl = new MockElement('body');
  htmlEl.appendChild(headEl);
  htmlEl.appendChild(bodyEl);

  const documentObj = {
    documentElement: htmlEl,
    head: headEl,
    body: bodyEl,
    hidden: false,
    get activeElement() {
      return activeElement;
    },
    set activeElement(v) {
      activeElement = v;
    },
    getSelection() {
      return selectionObj;
    },
    setSelection(s) {
      selectionObj = s;
    },
    createElement(tag) {
      return new MockElement(tag);
    },
    createTextNode(txt) {
      const t = new MockNode(3, '#text');
      t._textContent = String(txt ?? '');
      return t;
    },
    querySelector(sel) {
      return htmlEl.matches(sel) ? htmlEl : htmlEl.querySelector(sel);
    },
    querySelectorAll(sel) {
      const out = htmlEl.matches(sel) ? [htmlEl] : [];
      return out.concat(htmlEl.querySelectorAll(sel));
    },
    getElementById(id) {
      return this.querySelector(`#${id}`);
    },
    addEventListener(ev, fn) {
      if (!docListeners.has(ev)) docListeners.set(ev, new Set());
      docListeners.get(ev).add(fn);
    },
    removeEventListener(ev, fn) {
      docListeners.get(ev)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of docListeners.get(ev.type) || []) fn(ev);
    },
  };

  const windowObj = {
    innerWidth: 1200,
    innerHeight: 800,
    devicePixelRatio: 1,
    location: { pathname: '/c/11111111-1111-1111-1111-111111111111' },
    electronNative: opts.electronNative || null,
    addEventListener(ev, fn) {
      if (!winListeners.has(ev)) winListeners.set(ev, new Set());
      winListeners.get(ev).add(fn);
    },
    removeEventListener(ev, fn) {
      winListeners.get(ev)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of winListeners.get(ev.type) || []) fn(ev);
    },
    matchMedia() {
      return { matches: false, addEventListener() {}, removeEventListener() {} };
    },
  };

  const store = new Map();
  const localStorageObj = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };

  const timers = [];
  const sandbox = {
    window: windowObj,
    document: documentObj,
    localStorage: localStorageObj,
    location: windowObj.location,
    navigator: { userAgent: 'Mock' },
    performance: { now: () => nowMs },
    MutationObserver: opts.MutationObserver || class {
      observe() {}
      disconnect() {}
    },
    ResizeObserver: opts.ResizeObserver || class {
      observe() {}
      disconnect() {}
    },
    getComputedStyle:
      opts.getComputedStyle ||
      (() => ({
        paddingLeft: '8px',
        paddingRight: '8px',
        paddingTop: '8px',
        fontSize: '14px',
        lineHeight: '22px',
        backgroundColor: 'rgb(250, 249, 245)',
        color: 'rgb(31, 30, 29)',
        getPropertyValue: () => '',
      })),
    requestAnimationFrame(fn) {
      const id = rafIdSeq++;
      rafQueue.push({ id, fn });
      return id;
    },
    cancelAnimationFrame(id) {
      const idx = rafQueue.findIndex((x) => x.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    },
    setTimeout(fn, ms) {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimeout(t) {
      if (t && typeof t === 'object') t.cleared = true;
    },
    setInterval() {
      return 1;
    },
    clearInterval() {},
    console,
    Math,
    Date,
    JSON,
    Map,
    Set,
    WeakMap,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Promise,
    Error,
    RegExp,
    parseInt,
    parseFloat,
    isFinite,
    Number_isFinite: Number.isFinite,
    encodeURIComponent,
    decodeURIComponent,
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  sandbox.window = sandbox;
  Object.assign(sandbox, windowObj);
  sandbox.document = documentObj;
  sandbox.localStorage = localStorageObj;

  return {
    sandbox,
    window: sandbox,
    document: documentObj,
    body: bodyEl,
    html: htmlEl,
    flushRaf() {
      const batch = rafQueue.splice(0, rafQueue.length);
      nowMs += 16;
      for (const item of batch) item.fn(nowMs);
    },
    flushTimers() {
      const batch = timers.splice(0, timers.length);
      for (const t of batch) {
        if (!t.cleared) t.fn();
      }
    },
    advanceNow(ms) {
      nowMs += ms;
    },
  };
}

test('P0-3: thought translation promise failures emit zero unhandledRejection events', async () => {
  assert.match(UI_RUNTIME_JS, /reqPromise\.finally\([\s\S]*?\}\)\.catch\(\(\)\s*=>\s*\{\}\)/);
  assert.match(UI_RUNTIME_JS, /executeThoughtTranslate\([\s\S]*?\)\.finally\([\s\S]*?\}\)\.catch\(\(\)\s*=>\s*\{\}\)/);

  const rejections = [];
  const onUnhandled = (reason) => rejections.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const dom = createDomSandbox();
    vm.runInNewContext(cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, receivePrerelease: true, thoughtTranslate: true }), dom.sandbox);

    // Mount a worked-for/thought block and trigger thought translation that rejects/fails.
    const resp = dom.document.createElement('div');
    resp.setAttribute('data-testid', 'agent-response');
    const trigger = dom.document.createElement('button');
    trigger.setAttribute('data-testid', 'thinking-collapsible-trigger');
    trigger.textContent = 'Thought for 2s';
    const md = dom.document.createElement('div');
    md.setAttribute('data-testid', 'planner-response-text');
    md.textContent = 'Analyzing the module structure carefully for testing.';
    const wrap = dom.document.createElement('div');
    wrap.appendChild(trigger);
    wrap.appendChild(md);
    resp.appendChild(wrap);
    dom.body.appendChild(resp);

    dom.window.__agClaudeStudio.refreshConfig({ receivePrerelease: true, thoughtTranslate: true, lang: 'zh-CN' });
    const btn = wrap.querySelector('.ag-cs-thought-tr-btn');
    if (btn) {
      btn.dispatchEvent({ type: 'click' });
      const reqId = dom.window.__agClaudeStudio.getState ? null : null;
      void reqId;
      dom.flushTimers();
    }
    await new Promise((r) => setTimeout(r, 30));
    dom.window.__agClaudeStudio.destroy();
    assert.equal(rejections.length, 0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('P1-1, P1-3, P2-3, P2-5, P2-8: CSS contract for floating pill, overlay-scrollbars, nav font, wide tables, and zero glyph :has()', () => {
  // P1-1: Maximized side panel collapsed floating composer pill
  assert.match(STYLE_CSS, /\.agy-floating-composer-pill\s*>\s*\.surface-composer-card/);
  assert.match(STYLE_CSS, /\[data-testid="aux-pane-floating-composer"\]\[data-mode="collapsed"\]\s*>\s*\.surface-composer-card/);
  assert.match(STYLE_CSS, /flex-direction:\s*row\s*!important/);
  assert.match(STYLE_CSS, /border-radius:\s*21px\s*!important/);

  // P1-3: Host .overflow-* scrollbar-width: thin gated on :not([data-ag-cs-palette="host"]):not(.overlay-scrollbars)
  assert.match(
    STYLE_CSS,
    /html\[data-ag-cs-style\]:not\(\[data-ag-cs-palette="host"\]\):not\(\.overlay-scrollbars\)\s*:is\(\.overflow-y-auto,\s*\.overflow-x-auto,\s*\.overflow-auto\)/
  );
  assert.match(
    STYLE_CSS,
    /html\[data-ag-cs-style\]\s*:is\(\.ag-cs-home-panel,\s*\.ag-cs-ctx-popover,\s*\.ag-cs-ps-drawer,\s*\.ag-cs-script-chat-card\)/
  );

  // P2-3: No hardcoded font-size: 13px on new-conversation-button / automations-button
  const navBlock = STYLE_CSS.match(
    /\[data-testid="new-conversation-button"\],\s*html\[data-ag-cs-style\]\[data-ag-cs-sidebar="on"\]\s*\[data-testid="automations-button"\]\s*\{[^}]*\}/
  );
  assert.ok(navBlock, 'expected top sidebar nav button rule');
  assert.doesNotMatch(navBlock[0], /font-size\s*:/);

  // P2-5: Wide Markdown tables do not clip with overflow: hidden
  const tableBlock = STYLE_CSS.match(/html\[data-ag-cs-style\]:not\(\[data-ag-cs-palette="host"\]\)\s*\[data-testid="planner-response-text"\]\s*table\s*\{[^}]*\}/);
  assert.ok(tableBlock, 'expected planner-response-text table rule');
  assert.doesNotMatch(tableBlock[0], /overflow\s*:\s*hidden/);
  assert.match(STYLE_CSS, /\[data-testid="planner-response-text"\]\s*table\s+thead\s+tr:first-child\s*>\s*:first-child/);
  assert.match(STYLE_CSS, /\[data-testid="planner-response-text"\]\s*table\s+tbody\s+tr:last-child\s*>\s*:last-child/);

  // Bonus P2-8: No :has([data-project-glyph]) in CSS; JS maintains data-ag-cs-has-glyph="1"
  assert.doesNotMatch(STYLE_CSS, /:has\(\[data-project-glyph\]\)/);
  assert.match(STYLE_CSS, /\[data-testid="conversation-row-sidebar"\]\[data-ag-cs-has-glyph="1"\]/);
  assert.match(UI_RUNTIME_JS, /data-ag-cs-has-glyph/);
});

test('P1-4: smooth caret anchors after inline decorator chips / ZWSP nodes and clamps Spacebar inside editor', () => {
  const dom = createDomSandbox();
  vm.runInNewContext(cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, smoothCaret: true }), dom.sandbox);

  const inputBox = dom.document.createElement('div');
  inputBox.setAttribute('data-testid', 'agent-input-box');
  const host = dom.document.createElement('div');
  host._rect = { left: 100, top: 500, right: 420, bottom: 540, width: 320, height: 40 };
  const ed = dom.document.createElement('div');
  ed.setAttribute('contenteditable', 'true');
  ed._rect = { left: 100, top: 500, right: 420, bottom: 540, width: 320, height: 40 };
  const p = dom.document.createElement('p');
  p._rect = { left: 108, top: 508, right: 412, bottom: 530, width: 304, height: 22 };
  const chip = dom.document.createElement('span');
  chip.setAttribute('data-lexical-decorator', 'true');
  chip._rect = { left: 108, top: 508, right: 196, bottom: 530, width: 88, height: 22 };
  const zwsp = dom.document.createTextNode('\u200b');

  p.appendChild(chip);
  p.appendChild(zwsp);
  ed.appendChild(p);
  host.appendChild(ed);
  inputBox.appendChild(host);
  dom.body.appendChild(inputBox);
  dom.document.activeElement = ed;

  // (a) Collapsed selection in element <p> right after decorator chip, with stale/empty client rects
  dom.document.setSelection({
    rangeCount: 1,
    isCollapsed: true,
    getRangeAt: () => ({
      startContainer: p,
      startOffset: 1,
      getClientRects: () => [],
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    }),
  });
  dom.document.dispatchEvent({ type: 'selectionchange' });
  dom.flushRaf();
  const caret = host.querySelector('.ag-cs-smooth-caret');
  assert.ok(caret, 'expected smooth caret element');
  assert.match(caret.style.transform, /translate3d\(96px,/);

  // (b) Collapsed selection inside ZWSP text node after Quote chip
  dom.document.setSelection({
    rangeCount: 1,
    isCollapsed: true,
    getRangeAt: () => ({
      startContainer: zwsp,
      startOffset: 1,
      getClientRects: () => [],
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    }),
  });
  dom.document.dispatchEvent({ type: 'selectionchange' });
  dom.flushRaf();
  assert.match(caret.style.transform, /translate3d\(96px,/);

  // (c) Trailing Spacebar rect past editor right border (edRect.right - padR - 2 = 420 - 8 - 2 = 410 => x = 310)
  dom.document.setSelection({
    rangeCount: 1,
    isCollapsed: true,
    getRangeAt: () => ({
      startContainer: zwsp,
      startOffset: 1,
      getClientRects: () => [{ left: 500, top: 508, right: 500, bottom: 526, width: 0, height: 18 }],
    }),
  });
  dom.document.dispatchEvent({ type: 'selectionchange' });
  dom.flushRaf();
  assert.match(caret.style.transform, /translate3d\(310px,/);

  dom.window.__agClaudeStudio.destroy();
});

test('P1-5b: Orchestrator planner resolution passes host preference hint and does not skip explicit default override', () => {
  assert.match(UI_RUNTIME_JS, /function readOrchestratorPrefHint\(/);
  assert.match(UI_RUNTIME_JS, /getPrefValue\(['"]orchestratorModel['"]\)/);
  const resolveCalls = UI_RUNTIME_JS.match(/periodicCore\.resolveOrchestratorPlanner\(/g) || [];
  assert.ok(resolveCalls.length >= 5, 'expected all resolveOrchestratorPlanner call sites updated');
  assert.doesNotMatch(
    UI_RUNTIME_JS,
    /if\s*\(\s*fp\.orchestratorDefaultPlanner\s*&&\s*fp\.orchestratorDefaultPlanner\.value\s*===\s*target\.value\s*\)\s*return;/
  );
});

test('P1-6: effort sliders clean up drag state on lostpointercapture', () => {
  assert.match(UI_RUNTIME_JS, /track\.addEventListener\('lostpointercapture',\s*finishPointer\)/);
  assert.match(UI_RUNTIME_JS, /track\.addEventListener\('lostpointercapture',\s*finishDrag\)/);
});

test('P1-7: Windows titleBarOverlay syncs colors without height, updates on focus/resize/scrim, and restores on destroy', () => {
  const calls = [];
  let paletteBg = 'rgb(250, 249, 245)';
  let paletteFg = 'rgb(31, 30, 29)';
  const dom = createDomSandbox({
    electronNative: {
      setTitleBarOverlay(opts) {
        calls.push(opts);
      },
    },
    getComputedStyle(el) {
      if (el?.classList?.contains?.('modal-backdrop')) {
        return {
          display: 'block',
          visibility: 'visible',
          opacity: '1',
          backgroundColor: 'rgba(0, 0, 0, 0.5)',
          getPropertyValue: () => '',
        };
      }
      const isStyled = dom.html.getAttribute('data-ag-cs-style') === '1';
      return {
        paddingLeft: '8px',
        paddingRight: '8px',
        paddingTop: '8px',
        fontSize: '14px',
        lineHeight: '22px',
        backgroundColor: isStyled ? paletteBg : 'rgb(16, 18, 22)',
        color: isStyled ? paletteFg : 'rgb(240, 242, 245)',
        getPropertyValue: (name) => {
          if (!isStyled) return '';
          if (name === '--shell-canvas') return paletteBg;
          if (name === '--secondary-foreground') return paletteFg;
          return '';
        },
      };
    },
  });

  vm.runInNewContext(cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, palette: 'claude' }), dom.sandbox);
  assert.ok(calls.length >= 1, 'expected initial setTitleBarOverlay call');
  assert.equal(calls[0].color, '#faf9f5');
  assert.equal(calls[0].symbolColor, '#1f1e1d');
  assert.equal('height' in calls[0], false, 'must never pass height');

  // Palette change -> dark
  paletteBg = 'rgb(20, 20, 19)';
  paletteFg = 'rgb(236, 238, 242)';
  dom.window.__agClaudeStudio.refreshConfig({ palette: 'claude-dark' });
  assert.equal(calls[calls.length - 1].color, '#141413');
  assert.equal(calls[calls.length - 1].symbolColor, '#eceef2');

  // Focus + modal scrim compositing
  const backdrop = dom.document.createElement('div');
  backdrop.className = 'modal-backdrop';
  dom.body.appendChild(backdrop);
  dom.window.dispatchEvent({ type: 'focus' });
  assert.equal(calls[calls.length - 1].color, '#0a0a0a');
  backdrop.remove();

  // Debounced resize
  const beforeResize = calls.length;
  dom.window.dispatchEvent({ type: 'resize' });
  dom.flushTimers();
  assert.ok(calls.length > beforeResize, 'expected debounced resize sync');

  // Destroy restores unstyled host colors after removing data-ag-cs-*
  dom.window.__agClaudeStudio.destroy();
  assert.equal(calls[calls.length - 1].color, '#101216');
  assert.equal(calls[calls.length - 1].symbolColor, '#f0f2f5');
});

test('P2-4: Home Ripple ResizeObserver draws synchronously in the same rAF tick after layout()', () => {
  let drawCount = 0;
  let roCb = null;
  const dom = createDomSandbox({
    ResizeObserver: class {
      constructor(cb) {
        roCb = cb;
      }
      observe() {}
      disconnect() {}
    },
  });
  // Canvas stub in MockElement
  let clearRectCalls = 0;
  const origCreate = dom.document.createElement.bind(dom.document);
  dom.document.createElement = (tag) => {
    const el = origCreate(tag);
    if (String(tag).toLowerCase() === 'canvas') {
      el.getContext = (kind) =>
        kind === '2d'
          ? {
              clearRect() {
                clearRectCalls += 1;
              },
              fillRect() {},
              fillText() {},
              setTransform() {},
              save() {},
              restore() {},
              scale() {},
              font: '',
              fillStyle: '',
              textBaseline: '',
            }
          : null;
    }
    return el;
  };
  dom.sandbox.rippleCoreOverride = null;

  vm.runInNewContext(cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, homeLayout: 'studio', homeRipple: true }), dom.sandbox);

  const home = dom.document.createElement('div');
  home.className = 'agy-home';
  home._rect = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 };
  home.clientWidth = 800;
  home.clientHeight = 600;
  const greeting = dom.document.createElement('div');
  greeting.setAttribute('data-testid', 'home-greeting');
  home.appendChild(greeting);
  dom.body.appendChild(home);

  dom.window.__agClaudeStudio.refreshConfig({ homeLayout: 'studio', homeRipple: true });
  assert.ok(roCb, 'expected ResizeObserver callback registered');

  // Patch rippleMount/field check via source + runtime behavior:
  // Trigger resize observer callback and flush ONLY the single resize rAF tick.
  assert.match(UI_RUNTIME_JS, /layout\(\);[\s\S]{0,400}state\.field\.draw\(/);
  clearRectCalls = 0;
  home.clientWidth = 960;
  roCb();
  dom.flushRaf();
  assert.ok(clearRectCalls >= 1, 'expected ripple draw synchronously in the resize rAF tick');
  dom.window.__agClaudeStudio.destroy();
});

test('P2-6: deleted conversations retain historical usage records and rollup totals', () => {
  assert.match(UI_RUNTIME_JS, /if\s*\(hasHistoricalUsage\(rec\)\)\s*\{[\s\S]*?rec\.deleted\s*=\s*true/);
  assert.match(UI_RUNTIME_JS, /MAX_DELETED_USAGE_RECORDS/);

  const dom = createDomSandbox();
  // Seed usage cache with two conversations: one active, one deleted with historical tokens.
  const cacheKey = 'agClaudeStyle.trajRollup.v1';
  dom.sandbox.localStorage.setItem(
    cacheKey,
    JSON.stringify({
      'convo-active': {
        cascadeId: 'convo-active',
        stepCount: 2,
        lastModifiedSec: 1700000100,
        calls: 2,
        days: { '2026-12-01': { calls: 2, input: 100, output: 50, cacheRead: 0, total: 150, models: { 'claude-sonnet-4-6': { calls: 2, total: 150 } } } },
      },
      'convo-deleted': {
        cascadeId: 'convo-deleted',
        stepCount: 4,
        lastModifiedSec: 1700000050,
        calls: 3,
        days: { '2026-12-01': { calls: 3, input: 400, output: 100, cacheRead: 0, total: 500, models: { 'claude-sonnet-4-6': { calls: 3, total: 500 } } } },
      },
    })
  );

  // Provide minimal React fiber store with only convo-active in trajectorySummaries
  const anchor = dom.document.createElement('div');
  anchor.setAttribute('data-testid', 'home-greeting');
  anchor.__reactFiber$1 = {
    memoizedProps: {
      store: {
        getState: () => ({
          trajectorySummaries: {
            summaries: {
              'convo-active': { stepCount: 2, lastModifiedTime: { seconds: 1700000100 } },
            },
          },
        }),
      },
    },
    dependencies: {
      firstContext: {
        memoizedValue: { getCascadeTrajectory: async () => null },
        next: null,
      },
    },
    return: null,
  };
  const home = dom.document.createElement('div');
  home.className = 'agy-home';
  home.appendChild(anchor);
  dom.body.appendChild(home);

  vm.runInNewContext(cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, homeLayout: 'studio' }), dom.sandbox);
  assert.equal(dom.window.__agClaudeStudio.getState().usageRecordsCount, 2);

  dom.window.__agClaudeStudio.refreshConfig({ homeLayout: 'studio' });
  // Deleted conversation with historical usage is retained rather than purged.
  assert.equal(dom.window.__agClaudeStudio.getState().usageRecordsCount, 2);
  dom.window.__agClaudeStudio.destroy();
});

test('Dual-Review Regressions: browser-hole transparent body never paints #000000 titlebar, destroy uses detectHostTheme, floating pill beats glass, and slider lostpointercapture cancels without committing', () => {
  // 1. Floating composer pill inner reset sits after Section 13 glass focus-within rules
  const glassIdx = STYLE_CSS.indexOf('[data-ag-cs-palette$="-dark"] .surface-composer-card > div.relative.w-full:focus-within');
  const pillResetIdx = STYLE_CSS.indexOf('.agy-floating-composer-pill > .surface-composer-card > div.relative.w-full:focus-within');
  assert.ok(glassIdx > 0 && pillResetIdx > glassIdx, 'floating pill inner reset must appear after Section 13 glass rules');

  // 2. ::-webkit-scrollbar is gated on :not([data-ag-cs-palette="host"]):not(.overlay-scrollbars) for host scrollbars
  assert.match(STYLE_CSS, /html\[data-ag-cs-style\]:not\(\[data-ag-cs-palette="host"\]\):not\(\.overlay-scrollbars\)\s+::-webkit-scrollbar/);

  // 3. Effort sliders check pointerup before committing (lostpointercapture / pointercancel cancel cleanly)
  assert.match(UI_RUNTIME_JS, /const isCommit = !ev \|\| ev\.type === 'pointerup';[\s\S]{0,220}setTarget\(effortCore\.codexPctFromIndex\(currentIdx, count\), currentIdx, false\)/);
  assert.match(UI_RUNTIME_JS, /const isCommit = !ev \|\| ev\.type === 'pointerup';[\s\S]{0,220}updateVisual\(currentIdx \/ maxIdx, currentIdx, false\)/);

  // 4. syncWindowsTitleBarOverlay ignores rgba(0,0,0,0) under data-has-browser-hole="true" and restores dark host polarity on destroy()
  const calls = [];
  const dom = createDomSandbox({
    electronNative: { setTitleBarOverlay(opts) { calls.push(opts); } },
    getComputedStyle() {
      return {
        backgroundColor: 'rgba(0, 0, 0, 0)',
        color: 'rgba(0, 0, 0, 0)',
        getPropertyValue: () => '',
      };
    },
  });
  dom.body.className = 'theme-light';
  dom.body.setAttribute('data-has-browser-hole', 'true');
  vm.runInNewContext(cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, palette: 'claude' }), dom.sandbox);
  assert.ok(calls.length >= 1);
  assert.notEqual(calls[0].color, '#000000', 'transparent browser-hole body must never produce black #000000 titlebar in light mode');
  assert.equal(calls[0].color, '#faf9f5');

  // Switch underlying host class to dark while cfg.palette is still light 'claude', then destroy() -> must fall back to dark host polarity!
  dom.body.className = 'theme-dark';
  dom.window.__agClaudeStudio.destroy();
  const last = calls[calls.length - 1];
  assert.equal(last.color, '#18181b', 'destroy() fallback must use detectHostTheme() rather than stale cfg.palette');
  assert.equal(last.symbolColor, '#eceef2');
});

test('Titlebar inset-shell sampling, oklab/srgb scrim parsing, and media-modal / cross-theme glass polish', () => {
  // 1. CSS contracts: centered media-modal header, borderless 32px action buttons, dark glass border, frosted modal backdrop, cross-theme inset-shell edge tokens
  assert.match(STYLE_CSS, /html\[data-ag-cs-style\]\[data-ag-cs-glass="on"\]\s+\[data-testid="modal-backdrop"\]\s*\{[^}]*backdrop-filter:\s*blur\(8px\)\s*!important/);
  assert.match(STYLE_CSS, /html\[data-ag-cs-style\]\[data-ag-cs-glass="on"\]\s+\[data-testid="media-modal-header"\]\s*\{[^}]*padding:\s*0\s*!important/);
  assert.match(STYLE_CSS, /html\[data-ag-cs-style\]\[data-ag-cs-glass="on"\]\s+\[data-testid="media-modal-header"\]\s+button\s*\{[^}]*width:\s*32px\s*!important;[^}]*height:\s*32px\s*!important;[^}]*background:\s*transparent\s*!important;[^}]*border:\s*none\s*!important/);
  assert.match(STYLE_CSS, /\[data-ag-cs-palette\$="-dark"\]\s+\[data-testid="media-modal-header"\]\s*>\s*div[\s\S]{0,500}border:\s*1px solid rgba\(255,\s*255,\s*255,\s*0\.12\)\s*!important/);
  assert.match(STYLE_CSS, /html\[data-ag-cs-style\]\[data-ag-cs-palette\$="-dark"\]\s+\.agy-inset-shell\s*\{[^}]*--card-edge:\s*rgb\(255 255 255 \/ 0\.1\)\s*!important/);
  assert.match(STYLE_CSS, /html\[data-ag-cs-style\]\[data-ag-cs-palette="claude"\]\s+\.agy-inset-shell[\s\S]{0,160}--card-edge:\s*rgb\(0 0 0 \/ 0\.10\)\s*!important/);

  // 2. Runtime: window-controls-reserve / .agy-inset-shell overrides mismatched body --shell-canvas, and oklab/color(srgb) scrims composite cleanly
  const calls = [];
  const dom = createDomSandbox({
    electronNative: { setTitleBarOverlay(opts) { calls.push(opts); } },
    getComputedStyle(el) {
      if (el?.getAttribute?.('data-testid') === 'window-controls-reserve') {
        return { backgroundColor: 'rgb(25, 25, 25)', getPropertyValue: () => '' };
      }
      if (el?.classList?.contains?.('agy-inset-shell')) {
        return { backgroundColor: 'rgb(25, 25, 25)', getPropertyValue: (n) => (n === '--shell-canvas' ? '#191919' : '') };
      }
      if (el?.getAttribute?.('data-testid') === 'modal-backdrop') {
        return { display: 'block', visibility: 'visible', opacity: '1', backgroundColor: 'oklab(0 0 0 / 0.5)', getPropertyValue: () => '' };
      }
      return {
        backgroundColor: 'rgb(31, 31, 31)',
        color: 'rgb(236, 238, 242)',
        getPropertyValue: (n) => {
          if (n === '--shell-canvas') return '#1f1f1f';
          if (n === '--secondary-foreground') return '#beb6b8';
          return '';
        },
      };
    },
  });

  const shell = dom.document.createElement('div');
  shell.className = 'agy-inset-shell';
  const reserve = dom.document.createElement('div');
  reserve.setAttribute('data-testid', 'window-controls-reserve');
  shell.appendChild(reserve);
  dom.body.appendChild(shell);

  vm.runInNewContext(cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, palette: 'claude-dark' }), dom.sandbox);
  assert.ok(calls.length >= 1, 'expected initial setTitleBarOverlay call');
  assert.equal(calls[calls.length - 1].color, '#191919', 'must sample actual window-controls-reserve / inset-shell color instead of body #1f1f1f');
  assert.equal(calls[calls.length - 1].symbolColor, '#beb6b8');

  // Opening a Tailwind v4 oklab(0 0 0 / 0.5) modal backdrop should darken #191919 (25) -> ~13 (#0d0d0d)
  const backdrop = dom.document.createElement('div');
  backdrop.setAttribute('data-testid', 'modal-backdrop');
  dom.body.appendChild(backdrop);
  dom.window.dispatchEvent({ type: 'focus' });
  assert.equal(calls[calls.length - 1].color, '#0d0d0d', 'oklab(0 0 0 / 0.5) scrim must composite over #191919');

  dom.window.__agClaudeStudio.destroy();
});

test('Home cold start and observer-only active/Home transitions rebind sheet, HUD, and caret', () => {
  let observeMutations, observerOptions, stopped = false;
  const dom = createDomSandbox({ MutationObserver: class {
    constructor(callback) { this.callback = callback; }
    observe(node, opts) {
      if (opts.characterData && opts.attributeFilter?.includes('data-cascade-id')) {
        observeMutations = this.callback;
        observerOptions = opts;
      }
    }
    disconnect() { if (this.callback === observeMutations) stopped = true; }
  } });
  const add = (parent, tag = 'div', attrs = {}) => {
    const el = dom.document.createElement(tag);
    for (const [key, val] of Object.entries(attrs)) el.setAttribute(key, val);
    return parent.appendChild(el);
  };
  const makeHome = () => {
    const sheet = add(dom.body, 'div', { class: 'agy-sheet' });
    const greeting = add(sheet, 'div', { 'data-testid': 'home-greeting' });
    const title = add(greeting, 'h1');
    title.textContent = 'Original';
    return { sheet, title };
  };
  const home = makeHome();
  // Detached/kept-alive cards and the address bar may still identify the previous chat.
  const cid = '11111111-1111-1111-1111-111111111111';
  const box = add(home.sheet, 'div', { 'data-testid': 'agent-input-box', 'data-cascade-id': cid });
  const card = add(box, 'div', { class: 'surface-composer-card' });
  add(add(card), 'div', { contenteditable: 'true' });
  const footer = add(card, 'div', { 'data-testid': 'input-box-bottom-toolbar' });
  const res = vm.runInNewContext(cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, language: 'en',
    homeLayout: 'studio', homeRipple: true, usageStatsEnabled: true, inlineStats: true,
  }), dom.sandbox);
  assert.equal(res.status, 'ok');
  const notify = (record) => {
    if (record.type === 'attributes') assert.ok(observerOptions.attributeFilter.includes(record.attributeName));
    dom.advanceNow(200);
    observeMutations([record]);
    dom.flushRaf();
  };
  assert.equal(card._agCsLastData.cascadeId, '', 'Home ignores stale scoped and URL IDs');
  assert.ok(footer.querySelector('.ag-cs-inline-stats'), 'known native Home toolbar can seat widgets');
  assert.ok(card.querySelector('.ag-cs-smooth-caret'));
  assert.equal(home.title.textContent, "What's up next?");
  assert.equal(home.sheet.getAttribute('data-ag-cs-in-home'), '1');
  const firstPanel = home.sheet.querySelector('.ag-cs-home-panel-seat');
  const firstRipple = home.sheet.querySelector('.ag-cs-ripple-host');
  assert.ok(firstPanel && firstRipple);

  const view = add(dom.body, 'div', { 'data-testid': 'conversation-view', 'data-cascade-id': cid });
  view.appendChild(box);
  footer.className = 'agy-composer-footer';
  home.sheet.setAttribute('data-visible', 'false');
  notify({ type: 'attributes', target: home.sheet, attributeName: 'data-visible' });
  assert.equal(card._agCsLastData.cascadeId, cid);
  assert.equal(home.title.textContent, 'Original');
  assert.equal(firstPanel.isConnected, false);
  assert.equal(firstRipple.isConnected, false);
  assert.equal(home.sheet.hasAttribute('data-ag-cs-in-home'), false);

  const next = makeHome();
  next.sheet.appendChild(box);
  view.setAttribute('data-visible', 'false');
  notify({ type: 'attributes', target: view, attributeName: 'data-visible' });
  assert.equal(card._agCsLastData.cascadeId, '');
  assert.equal(next.title.textContent, "What's up next?");
  assert.equal(next.sheet.querySelectorAll('.ag-cs-home-panel-seat').length, 1);
  assert.equal(next.sheet.querySelectorAll('.ag-cs-ripple-host').length, 1);
  assert.equal(home.sheet.querySelector('.ag-cs-ripple-host'), null);

  dom.window.__agClaudeStudio.destroy();
  assert.equal(stopped, true);
  assert.equal(next.title.textContent, 'Original');
  assert.equal(next.sheet.hasAttribute('data-ag-cs-in-home'), false);
  for (const sel of ['.ag-cs-home-panel-seat', '.ag-cs-ripple-host', '.ag-cs-inline-stats', '.ag-cs-smooth-caret']) {
    assert.equal(dom.document.querySelector(sel), null, sel);
  }
});

test('A root URL, sidebar button, or greeting outside a dedicated main sheet is not Home', () => {
  for (const shape of ['unscoped', 'mixed', 'secondary', 'hidden']) {
    const dom = createDomSandbox();
    dom.sandbox.location.pathname = '/';
    const parent = dom.document.createElement('div');
    dom.body.appendChild(parent);
    if (shape === 'secondary') parent.setAttribute('data-testid', 'side-panel-v2');
    if (shape === 'hidden') parent.setAttribute('aria-hidden', 'true');
    const sheet = dom.document.createElement('div');
    if (shape !== 'unscoped') sheet.className = 'agy-sheet';
    parent.appendChild(sheet);
    const item = (id) => {
      const el = dom.document.createElement('div');
      el.setAttribute('data-testid', id);
      return sheet.appendChild(el);
    };
    item('new-conversation-button');
    if (shape === 'mixed') item('conversation-view');
    const title = item('home-greeting').appendChild(dom.document.createElement('h1'));
    title.textContent = 'Native';
    vm.runInNewContext(cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, language: 'en' }), dom.sandbox);
    assert.equal(title.textContent, 'Native', shape);
    assert.equal(sheet.hasAttribute('data-ag-cs-in-home'), false, shape);
    assert.equal(dom.document.querySelector('.ag-cs-ripple-host'), null, shape);
    assert.equal(dom.document.querySelector('.ag-cs-home-panel-seat'), null, shape);
    dom.window.__agClaudeStudio.destroy();
  }
});

test('orphan cleanup clears dock variables from the parent without mutating React slot styles', () => {
  const dom = createDomSandbox();
  const parent = dom.body.appendChild(dom.document.createElement('div'));
  const slot = parent.appendChild(dom.document.createElement('div'));
  slot.setAttribute('data-testid', 'sidecar-iframe-slot');
  slot.setAttribute('data-ag-cs-docked-slot', '1');
  slot.style.setProperty('left', '12px');
  parent.style.setProperty('--ag-cs-dock-slot-left', '88px');
  let styleMutations = 0;
  slot.style.removeProperty = slot.style.setProperty = () => { styleMutations++; };

  vm.runInNewContext(cdp.REMOVE_EXPRESSION, dom.sandbox);
  assert.equal(styleMutations, 0);
  assert.equal(parent.style.getPropertyValue('--ag-cs-dock-slot-left'), '');
  assert.equal(slot.hasAttribute('data-ag-cs-docked-slot'), false);
  assert.equal(slot.style.getPropertyValue('left'), '12px');
  assert.equal(slot.parentElement, parent);
});
