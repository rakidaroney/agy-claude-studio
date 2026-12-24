import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import cdp from '../src/cdp.js';

test('unmountRipple tolerates zero-size .agy-home (field=null) and copy honestly reflects failure and success', async () => {
  const timers = new Set();
  const matchesSel = (node, sel) => {
    if (!node || !sel) return false;
    return sel.split(',').some((p) => {
      const s = p.trim();
      if (!s) return false;
      const parts = s.split(/\s+/);
      const tail = parts[parts.length - 1];
      const matchOne = (el, tok) => {
        if (!el) return false;
        const br = /\[([^\]=]+)(?:="([^"]*)")?\]/.exec(tok);
        const tagPart = tok.split('.')[0].split('[')[0];
        if (tagPart && el.tagName !== tagPart.toUpperCase()) return false;
        const partsDot = tok.split('.');
        for (let i = 1; i < partsDot.length; i++) {
          const cls = partsDot[i].replace(/\[.*$/, '');
          if (cls && !el.classList.contains(cls)) return false;
        }
        if (br) {
          const ok = br[2] === undefined ? el.hasAttribute(br[1]) : el.getAttribute(br[1]) === br[2];
          if (!ok) return false;
        }
        return true;
      };
      if (!matchOne(node, tail)) return false;
      let cur = node.parentElement;
      for (let i = parts.length - 2; i >= 0; i--) {
        while (cur && !matchOne(cur, parts[i])) cur = cur.parentElement;
        if (!cur) return false;
        cur = cur.parentElement;
      }
      return true;
    });
  };

  const makeEl = (tag, opts = {}) => {
    const children = [];
    const attrs = new Map();
    const listeners = new Map();
    const classes = new Set((opts.className || '').split(/\s+/).filter(Boolean));
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      id: opts.id || '',
      style: {
        _props: new Map(),
        setProperty(k, v) { this._props.set(k, String(v)); },
        removeProperty(k) { this._props.delete(k); },
        getPropertyValue(k) { return this._props.get(k) || ''; },
      },
      dataset: {},
      textContent: opts.text || '',
      _html: '',
      _href: '',
      clientWidth: opts.clientWidth ?? 0,
      clientHeight: opts.clientHeight ?? 0,
      parentElement: null,
      parentNode: null,
      children,
      get className() { return Array.from(classes).join(' '); },
      set className(v) { classes.clear(); for (const x of String(v || '').split(/\s+/).filter(Boolean)) classes.add(x); },
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        contains: (x) => classes.has(x),
      },
      get isConnected() {
        let cur = el;
        while (cur.parentElement) cur = cur.parentElement;
        return cur.tagName === 'HTML';
      },
      set innerHTML(v) {
        this._html = String(v);
        children.length = 0;
        for (const m of this._html.matchAll(/data-ctx-act="([^"]+)"/g)) {
          this.appendChild(makeEl('button', { attrs: { 'data-ctx-act': m[1] } }));
        }
      },
      get innerHTML() { return this._html; },
      get href() { return this._href; },
      set href(v) { this._href = String(v); },
      appendChild(ch) { ch.parentElement = ch.parentNode = el; children.push(ch); return ch; },
      insertBefore(ch, ref) { ch.parentElement = ch.parentNode = el; const i = ref ? children.indexOf(ref) : -1; if (i >= 0) children.splice(i, 0, ch); else children.push(ch); return ch; },
      removeChild(ch) { const i = children.indexOf(ch); if (i >= 0) children.splice(i, 1); ch.parentElement = ch.parentNode = null; return ch; },
      removeChild(c) {
        const i = children.indexOf(c);
        if (i >= 0) {
          children.splice(i, 1);
          c.parentElement = null;
        }
        return c;
      },
      remove() { if (el.parentElement) el.parentElement.removeChild(el); },
      setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'id') el.id = String(v); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) { attrs.delete(k); },
      addEventListener(ev, cb) { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(cb); },
      removeEventListener(ev, cb) { const a = listeners.get(ev); if (a) { const i = a.indexOf(cb); if (i >= 0) a.splice(i, 1); } },
      dispatch(ev, p = {}) { for (const fn of [...(listeners.get(ev) || [])]) fn({ type: ev, stopPropagation() {}, preventDefault() {}, ...p }); },
      getBoundingClientRect: () => ({ left: 10, top: 320, right: 430, bottom: 352, width: 420, height: 32 }),
      closest(sel) { let c = el; while (c) { if (matchesSel(c, sel)) return c; c = c.parentElement; } return null; },
      querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const res = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (matchesSel(ch, sel)) res.push(ch);
            walk(ch);
          }
        };
        walk(el);
        return res;
      },
    };
    if (opts.attrs) for (const [k, v] of Object.entries(opts.attrs)) el.setAttribute(k, v);
    return el;
  };

  const html = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body', { className: 'theme-dark' });
  html.appendChild(head);
  html.appendChild(body);

  // Hidden/collapsed zero-size home (.agy-home clientWidth=0, clientHeight=0) -> field remains null
  const home = makeEl('div', { className: 'agy-home', clientWidth: 0, clientHeight: 0 });
  body.appendChild(home);

  const cascadeId = 'mixed-cost-convo-1';
  const convView = makeEl('div', { attrs: { 'data-testid': 'conversation-view', 'data-cascade-id': cascadeId } });
  const box = makeEl('div', { attrs: { 'data-testid': 'agent-input-box' } });
  const card = makeEl('div', { className: 'surface-composer-card' });
  const footer = makeEl('div', { className: 'agy-composer-footer' });
  card.appendChild(footer);
  box.appendChild(card);
  convView.appendChild(box);
  body.appendChild(convView);

  let clipMode = 'reject';
  const mixedTraj = {
    trajectory: {
      steps: [
        { status: 3, metadata: { createdAt: '2026-11-17T12:00:00Z' }, step: { case: 'userInput', value: { query: 'Test mixed pricing' } } },
        { status: 3, metadata: { createdAt: '2026-11-17T12:00:05Z' }, step: { case: 'plannerResponse', value: { response: 'One' } } },
        { status: 3, metadata: { createdAt: '2026-11-17T12:00:10Z' }, step: { case: 'plannerResponse', value: { response: 'Two' } } },
      ],
      generatorMetadata: [
        {
          stepIndices: [1],
          metadata: { value: { modelDisplayName: 'Claude Sonnet 4.5', usage: { inputTokens: '10000', outputTokens: '2000', model: 1001 } } },
        },
        {
          stepIndices: [2],
          metadata: { value: { modelDisplayName: 'claude-opus-99.9', usage: { inputTokens: '20000', outputTokens: '3000', model: 1999 } } },
        },
      ],
    },
  };
  const fakeSvc = { async getCascadeTrajectory() { return mixedTraj; } };
  box.__reactFiber$test = {
    memoizedProps: { cascadeId, getCascadeTrajectory: fakeSvc.getCascadeTrajectory },
    dependencies: { firstContext: { memoizedValue: fakeSvc, next: null } },
    return: null,
  };

  const storage = { _m: {}, getItem(k) { return this._m[k] || null; }, setItem(k, v) { this._m[k] = String(v); } };
  const doc = {
    documentElement: html,
    head,
    body,
    hidden: false,
    readyState: 'complete',
    createElement: (t) => makeEl(t),
    getElementById: () => null,
    querySelector: (s) => html.querySelector(s),
    querySelectorAll: (s) => html.querySelectorAll(s),
    addEventListener() {},
    removeEventListener() {},
  };
  const sandbox = {
    window: null,
    globalThis: null,
    document: doc,
    navigator: {
      language: 'zh-CN',
      clipboard: {
        writeText: () => (clipMode === 'reject' ? Promise.reject(new Error('Clipboard denied')) : Promise.resolve()),
      },
    },
    location: { pathname: `/c/${cascadeId}` },
    localStorage: storage,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false }),
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn) => { const id = setTimeout(() => fn(Date.now()), 5); timers.add(id); return id; },
    cancelAnimationFrame: (id) => { timers.delete(id); clearTimeout(id); },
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
    vm.runInNewContext(
      cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, usageStatsEnabled: true, homeLayout: 'studio', homeRipple: true, ringMode: 'context' }),
      sandbox
    );
    await new Promise((r) => setTimeout(r, 80));

    // 1. Zero-size ripple mounted with field=null -> turning off homeRipple MUST NOT throw TypeError in unmountRipple()
    assert.ok(home.querySelector('.ag-cs-ripple-host'), 'Expected zero-size ripple host attached');
    assert.doesNotThrow(() => {
      sandbox.window.__agClaudeStudio.refreshConfig({ ...cdp.DEFAULT_CONFIG, usageStatsEnabled: true, homeLayout: 'studio', homeRipple: false, ringMode: 'context' });
    });
    assert.equal(home.querySelector('.ag-cs-ripple-host'), null);

    // Re-enable zero-size ripple, then REMOVE_EXPRESSION (destroy -> unmountRipple) must also not throw
    sandbox.window.__agClaudeStudio.refreshConfig({ ...cdp.DEFAULT_CONFIG, usageStatsEnabled: true, homeLayout: 'studio', homeRipple: true, ringMode: 'context' });
    assert.ok(home.querySelector('.ag-cs-ripple-host'));

    // 2. Statistics remain available without pricing UI.
    const ringBtn = footer.querySelector('.ag-cs-context-ring');
    ringBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 40));
    const pop = body.querySelector('.ag-cs-ctx-popover');
    assert.ok(pop);
    assert.doesNotMatch(pop.innerHTML, /部分参考|Ref\. API|ag-cs-ctx-cost/);
    assert.doesNotMatch(pop.innerHTML, /~\$/);

    // Copy failure/success feedback remains, while the export action is absent.
    assert.equal(pop.querySelector('button[data-ctx-act="export"]'), null);
    const copyBtn = pop.querySelector('button[data-ctx-act="copy"]');
    assert.ok(copyBtn);
    copyBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(copyBtn.textContent, '✕ 失败');
    assert.equal(copyBtn.getAttribute('data-action-state'), 'error');
    clipMode = 'resolve';
    copyBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(copyBtn.textContent, '✓ 已复制');
    assert.equal(copyBtn.getAttribute('data-action-state'), 'ok');

    assert.doesNotThrow(() => {
      vm.runInNewContext(cdp.REMOVE_EXPRESSION, sandbox);
    });
  } finally {
    for (const id of timers) clearTimeout(id);
  }
});

test('inject expression enters sidecar-lite mode on plugin://swarm-- iframe without CSS, syncs language via refreshConfig, and tears down cleanly', () => {
  const FILTER_ACCEPT = 1;
  const FILTER_REJECT = 2;
  const FILTER_SKIP = 3;
  const SHOW_ELEMENT = 1;
  const SHOW_TEXT = 4;

  function makeText(text) {
    return {
      nodeType: 3,
      nodeValue: String(text),
      parentElement: null,
      parentNode: null,
      isConnected: true,
      childNodes: [],
      children: [],
    };
  }

  function matchesSimple(node, simple) {
    let rest = simple.trim();
    if (!rest) return false;
    const tagM = /^[a-zA-Z0-9_-]+/.exec(rest);
    if (tagM) {
      if (node.tagName !== tagM[0].toUpperCase()) return false;
      rest = rest.slice(tagM[0].length);
    }
    while (rest) {
      if (rest[0] === '#') {
        const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
        if (!m || node.id !== m[1]) return false;
        rest = rest.slice(m[0].length);
      } else if (rest[0] === '.') {
        const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
        if (!m || !node.classList.contains(m[1])) return false;
        rest = rest.slice(m[0].length);
      } else if (rest[0] === '[') {
        const m = /^\[([^\]=*^$]+)(?:="([^"]*)")?\]/.exec(rest);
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

  function matchesSelector(node, sel) {
    if (!node || node.nodeType !== 1) return false;
    return sel.split(',').some((part) => {
      const tokens = part.trim().split(/\s+/).filter(Boolean);
      if (!tokens.length || !matchesSimple(node, tokens[tokens.length - 1])) return false;
      let cur = node.parentElement;
      let idx = tokens.length - 2;
      while (cur && idx >= 0) {
        if (matchesSimple(cur, tokens[idx])) idx--;
        cur = cur.parentElement;
      }
      return idx < 0;
    });
  }

  function makeEl(tag, opts = {}) {
    const attrs = new Map(Object.entries(opts.attrs || {}));
    const classes = new Set((opts.className || '').split(/\s+/).filter(Boolean));
    const childNodes = [];
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      id: opts.id || attrs.get('id') || '',
      parentElement: null,
      parentNode: null,
      isConnected: true,
      childNodes,
      get children() {
        return childNodes.filter((c) => c.nodeType === 1);
      },
      get lastElementChild() {
        const ch = this.children;
        return ch[ch.length - 1] || null;
      },
      classList: {
        contains: (c) => classes.has(c),
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
      },
      appendChild(n) {
        const item = typeof n === 'string' ? makeText(n) : n;
        item.parentElement = this;
        item.parentNode = this;
        childNodes.push(item);
        return item;
      },
      append(...nodes) {
        for (const n of nodes) this.appendChild(n);
        return this;
      },
      removeChild(c) {
        const i = children.indexOf(c);
        if (i >= 0) {
          children.splice(i, 1);
          c.parentElement = null;
        }
        return c;
      },
      remove() {
        if (!this.parentNode) return;
        const idx = this.parentNode.childNodes.indexOf(this);
        if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
        this.parentNode = null;
        this.parentElement = null;
        this.isConnected = false;
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'id') this.id = String(v);
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      matches(sel) {
        return matchesSelector(this, sel);
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (matchesSelector(cur, sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.childNodes) {
            if (c.nodeType === 1) {
              if (matchesSelector(c, sel)) out.push(c);
              walk(c);
            }
          }
        };
        walk(this);
        return out;
      },
      get textContent() {
        return childNodes.map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
      },
      set textContent(v) {
        childNodes.length = 0;
        this.appendChild(makeText(v));
      },
    };
    if (opts.text) el.appendChild(makeText(opts.text));
    return el;
  }

  class MockMutationObserver {
    observe() {}
    disconnect() {}
  }

  const html = makeEl('html', { attrs: { lang: 'en' } });
  const head = makeEl('head');
  const body = makeEl('body');
  html.append(head, body);

  const tabBoard = makeEl('button', { text: 'Board' });
  const select = makeEl('select', { id: 'f-agent' });
  const optAll = makeEl('option', { text: 'From anyone' });
  const optCoord = makeEl('option', { text: 'From coordinator' });
  select.append(optAll, optCoord);
  const msgBody = makeEl('div', { className: 'msg-body' });
  const postText = makeEl('p', { text: 'Board' });
  msgBody.append(postText);
  const optOutNode = makeEl('span', { className: 'keep-en', text: 'Board' });
  const termNode = makeEl('button', { text: 'Status' });
  body.append(tabBoard, select, msgBody, optOutNode, termNode);

  const doc = {
    nodeType: 9,
    documentElement: html,
    head,
    body,
    get childNodes() {
      return [html];
    },
    defaultView: { MutationObserver: MockMutationObserver },
    getElementById(id) {
      return html.querySelectorAll(`#${id}`)[0] || null;
    },
    createElement(tag) {
      return makeEl(tag);
    },
    querySelectorAll(sel) {
      return html.querySelectorAll(sel);
    },
    addEventListener() {},
    removeEventListener() {},
    createTreeWalker(root, whatToShow, filter) {
      const list = [];
      const accept = (n) => {
        if (n.nodeType === 1 && !(whatToShow & SHOW_ELEMENT)) return FILTER_SKIP;
        if (n.nodeType === 3 && !(whatToShow & SHOW_TEXT)) return FILTER_SKIP;
        if (filter && typeof filter.acceptNode === 'function') return filter.acceptNode(n);
        return FILTER_ACCEPT;
      };
      const traverse = (node) => {
        for (const ch of node.childNodes) {
          const res = accept(ch);
          if (res === FILTER_REJECT) continue;
          if (res === FILTER_ACCEPT) list.push(ch);
          if (ch.nodeType === 1) traverse(ch);
        }
      };
      traverse(root);
      let idx = -1;
      return {
        currentNode: null,
        nextNode() {
          idx += 1;
          if (idx >= list.length) return false;
          this.currentNode = list[idx];
          return true;
        },
      };
    },
  };

  const sandbox = {
    console,
    document: doc,
    location: { protocol: 'plugin:', href: 'plugin://swarm--swarm_board-42226/?token=test' },
    NodeFilter: { SHOW_ELEMENT, SHOW_TEXT, FILTER_ACCEPT, FILTER_REJECT },
    MutationObserver: MockMutationObserver,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const codeHash = cdp.computeHash(cdp.readRuntimeBundle());
  const injectRes = vm.runInNewContext(
    cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, language: 'zh-CN' }),
    sandbox
  );

  assert.equal(injectRes.status, 'ok');
  assert.equal(doc.getElementById(cdp.STYLE_ID), null, 'sidecar must not inject main style.css');
  assert.equal(sandbox.window.__agClaudeStudio.sidecar, true);
  assert.equal(sandbox.window.__agClaudeStudio.getState().language, 'zh-CN');
  assert.equal(tabBoard.textContent, '看板');
  assert.equal(optAll.textContent, '来自所有人');
  assert.equal(optCoord.textContent, '来自 coordinator');
  assert.equal(postText.textContent, 'Board');

  // Lightweight config sync switches language live in Swarm sidecar
  const refreshRes = vm.runInNewContext(
    cdp.buildConfigScriptExpression(
      { ...cdp.DEFAULT_CONFIG, language: 'ja', translationDepth: 'keep-terms', i18nIgnoreSelectors: ['.keep-en'] },
      codeHash
    ),
    sandbox
  );
  assert.equal(refreshRes.status, 'refreshed');
  assert.equal(sandbox.window.__agClaudeStudio.getState().language, 'ja');
  assert.equal(html.getAttribute('data-ag-cs-lang'), 'ja');
  assert.equal(sandbox.window.__agCsI18n.translationDepth, 'keep-terms');
  assert.equal(tabBoard.textContent, 'ボード');
  assert.equal(optAll.textContent, 'すべての投稿者');
  assert.equal(optCoord.textContent, '送信者: coordinator');
  assert.equal(optOutNode.textContent, 'Board', 'i18nIgnoreSelectors must protect .keep-en');
  assert.equal(termNode.textContent, 'Status', 'keep-terms must preserve technical term');

  // Delta with default language (zh-CN), default depth (full), and default empty selectors restores defaults
  const restoreRes = vm.runInNewContext(
    cdp.buildConfigScriptExpression(
      { ...cdp.DEFAULT_CONFIG, language: 'zh-CN', translationDepth: 'full', i18nIgnoreSelectors: [] },
      codeHash
    ),
    sandbox
  );
  assert.equal(restoreRes.status, 'refreshed');
  assert.equal(doc.getElementById(cdp.STYLE_ID), null, 'sidecar must still not inject main style.css');
  assert.equal(sandbox.window.__agClaudeStudio.getState().language, 'zh-CN');
  assert.equal(html.getAttribute('data-ag-cs-lang'), 'zh-CN');
  assert.equal(sandbox.window.__agCsI18n.translationDepth, 'full');
  assert.equal(tabBoard.textContent, '看板');
  assert.equal(optAll.textContent, '来自所有人');
  assert.equal(optCoord.textContent, '来自 coordinator');
  assert.equal(optOutNode.textContent, '看板', 'clearing i18nIgnoreSelectors back to [] must resume translation');
  assert.equal(termNode.textContent, '状态', 'restoring translationDepth=full must translate technical term');

  // Remove expression restores DOM text and cleans globals
  vm.runInNewContext(cdp.REMOVE_EXPRESSION, sandbox);
  assert.equal(tabBoard.textContent, 'Board');
  assert.equal(optAll.textContent, 'From anyone');
  assert.equal(optCoord.textContent, 'From coordinator');
  assert.equal(optOutNode.textContent, 'Board');
  assert.equal(termNode.textContent, 'Status');
  assert.equal(html.getAttribute('lang'), 'en');
  assert.equal(sandbox.window.__agClaudeStudio, undefined);
  assert.equal(sandbox.globalThis.__agCsSidecarCore, undefined);
});
