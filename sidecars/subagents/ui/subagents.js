(() => {
  'use strict';

  const core = globalThis.__agCsSubagentCardsCore;
  const root = document.getElementById('subagents-app');
  if (!root || !core) return;

  const doc = document;
  const win = window;

  const LIST_URL = '/api/subagents/list';
  const TIMELINE_URL = '/api/subagents/timeline';
  const FOCUS_PARENT_URL = '/api/subagents/focus-parent';
  const POLL_ACTIVE_MS = 1800;
  const POLL_IDLE_MS = 5000;
  const ACTIVE_STATES = new Set(['running', 'cancelling']);
  const ALLOWED_PALETTES = new Set(['claude', 'claude-dark', 'obsidian', 'obsidian-dark']);

  const UI_COPY = {
    'zh-CN': {
      filterAll: '全部', filterRunning: '运行中', filterCurrent: '当前会话',
      refresh: '刷新', back: '返回列表', idle: '空闲',
      emptyAll: '暂无子代理', emptyRunning: '没有正在运行的子代理', emptyCurrent: '当前会话暂无子代理',
      unavailable: '暂时无法读取子代理，宿主接口不可用',
      loading: '正在加载执行过程…', selectHint: '选择左侧子代理查看执行过程',
    },
    'zh-TW': {
      filterAll: '全部', filterRunning: '運行中', filterCurrent: '目前會話',
      refresh: '重新整理', back: '返回列表', idle: '空閒',
      emptyAll: '暫無子代理', emptyRunning: '沒有正在運行的子代理', emptyCurrent: '目前會話暫無子代理',
      unavailable: '暫時無法讀取子代理，宿主介面不可用',
      loading: '正在載入執行過程…', selectHint: '選擇左側子代理查看執行過程',
    },
    en: {
      filterAll: 'All', filterRunning: 'Running', filterCurrent: 'Current',
      refresh: 'Refresh', back: 'Back', idle: 'Idle',
      emptyAll: 'No subagents', emptyRunning: 'No running subagents', emptyCurrent: 'No subagents in this chat',
      unavailable: 'Subagents are unavailable right now',
      loading: 'Loading execution details…', selectHint: 'Select a subagent to view details',
    },
    ja: {
      filterAll: 'すべて', filterRunning: '実行中', filterCurrent: '現在の会話',
      refresh: '更新', back: '一覧へ戻る', idle: 'アイドル',
      emptyAll: 'サブエージェントはありません', emptyRunning: '実行中のサブエージェントはありません',
      emptyCurrent: 'この会話にサブエージェントはありません',
      unavailable: 'サブエージェントを取得できません',
      loading: '実行プロセスを読み込み中…', selectHint: '左のサブエージェントを選択して詳細を表示',
    },
  };
  UI_COPY.yue = UI_COPY['zh-TW'];

  const state = {
    lang: String(root.getAttribute('data-lang') || 'zh-CN'),
    filter: 'all',
    activeConversationId: '',
    items: [],
    available: true,
    runningCount: 0,
    totalCount: 0,
    selectedId: '',
    selectedItem: null,
    timeline: null,
    lastSig: '',
    followBottom: true,
    expandGen: 0,
    expandedKeys: new Set(),
    collapsedKeys: new Set(),
    pendingFocusId: '',
    inFlight: false,
    pendingRefresh: false,
    consecutiveFailures: 0,
    lastListSig: '',
    lastActivityRefreshAt: 0,
    pollTimer: 0,
    elapsedTimer: 0,
    elapsedRefs: new Map(),
    detailElapsedRef: null,
  };

  const els = {
    pulse: doc.getElementById('sa-pulse'),
    title: doc.getElementById('sa-title'),
    count: doc.getElementById('sa-count'),
    filters: doc.getElementById('sa-filters'),
    refresh: doc.getElementById('sa-refresh'),
    main: doc.getElementById('sa-main'),
    list: doc.getElementById('sa-list'),
    empty: doc.getElementById('sa-empty'),
    detailHead: doc.getElementById('sa-detail-head'),
    checklist: doc.getElementById('sa-detail-checklist'),
    stream: doc.getElementById('sa-stream'),
    jump: doc.getElementById('sa-jump'),
  };

  // ── small DOM helpers ────────────────────────────────────────────────────

  function el(tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  // ── copy / formatting ────────────────────────────────────────────────────

  function getCopy() {
    return core.getSubagentCardsCopy(state.lang);
  }

  function getUi() {
    const base = UI_COPY['zh-CN'];
    const over = UI_COPY[state.lang];
    return over ? Object.assign({}, base, over) : base;
  }

  function formatSteps(count) {
    const n = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
    if (state.lang === 'en') return n + ' ' + (n === 1 ? 'step' : 'steps');
    if (state.lang === 'ja') return n + ' ステップ';
    return '第 ' + n + ' 步';
  }

  function formatElapsed(ms) {
    return core.formatElapsedCompact(ms);
  }

  function tailSegment(value) {
    return String(value == null ? '' : value)
      .trim()
      .replace(/\/+$/, '')
      .split('/')
      .filter(Boolean)
      .pop() || '';
  }

  function sameConversation(a, b) {
    const left = String(a == null ? '' : a).trim();
    const right = String(b == null ? '' : b).trim();
    if (!left || !right) return false;
    if (left === right) return true;
    const lt = tailSegment(left);
    const rt = tailSegment(right);
    return Boolean(lt && rt && lt === rt);
  }

  function isActiveState(name) {
    return ACTIVE_STATES.has(name);
  }

  function isItemActive(item) {
    return Boolean(item) && isActiveState(item.state);
  }

  function itemIsCurrent(item) {
    if (!item) return false;
    const active = state.activeConversationId;
    if (!active) return false;
    return sameConversation(active, item.parentConversationId) || sameConversation(active, item.rootConversationId);
  }

  function stepCountOf(item) {
    const summary = Number(item && item.stepCount) || 0;
    const live = Number(item && item.liveStepCount) || 0;
    return Math.max(summary, live);
  }

  function elapsedMsFor(item, now) {
    if (!item) return 0;
    const start = Number(item.createdAtMs) || 0;
    if (!start) return 0;
    const end = isItemActive(item) ? now : (Number(item.updatedAtMs) || start);
    return Math.max(0, end - start);
  }

  function stateLabelFor(item, copy) {
    if (!item) return '';
    const states = (copy && copy.states) || {};
    let label = states[item.state] || (item.state === 'cancelled' ? states.stopped : '') || '';
    if (item.kind === 'cli-agent' && item.state === 'error' && item.exitCode != null) {
      const prefix = state.lang === 'en' ? 'Exit ' : state.lang === 'ja' ? '終了 ' : '退出码 ';
      label += ' (' + prefix + item.exitCode + ')';
    }
    return label;
  }

  function kindLabelFor(item, copy) {
    if (item && item.kind === 'cli-agent') return item.cliLabel || item.typeName || 'CLI';
    if (item && item.kind === 'swarm') return copy.swarmLabel;
    return copy.subagentLabel;
  }

  function metaPrimaryFor(item) {
    if (item && item.kind === 'cli-agent') return item.model || item.cliLabel || 'CLI';
    return formatSteps(stepCountOf(item));
  }

  function findItem(id) {
    for (let i = 0; i < state.items.length; i += 1) {
      if (state.items[i] && state.items[i].id === id) return state.items[i];
    }
    return null;
  }

  // ── theme / parent messaging ─────────────────────────────────────────────

  function parseLuminance(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) return null;
    const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hex) {
      const h = hex[1];
      let r; let g; let b;
      if (h.length === 3) {
        r = parseInt(h[0] + h[0], 16);
        g = parseInt(h[1] + h[1], 16);
        b = parseInt(h[2] + h[2], 16);
      } else {
        r = parseInt(h.slice(0, 2), 16);
        g = parseInt(h.slice(2, 4), 16);
        b = parseInt(h.slice(4, 6), 16);
      }
      return 0.299 * r + 0.587 * g + 0.114 * b;
    }
    const rgb = s.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/i);
    if (rgb) return 0.299 * Number(rgb[1]) + 0.587 * Number(rgb[2]) + 0.114 * Number(rgb[3]);
    return null;
  }

  function applyTheme(msg) {
    const rootEl = doc.documentElement;
    if (!rootEl) return;
    const cssVars = msg && msg.cssVariables && typeof msg.cssVariables === 'object' && !Array.isArray(msg.cssVariables)
      ? msg.cssVariables
      : null;
    if (cssVars && rootEl.style && typeof rootEl.style.setProperty === 'function') {
      for (const key of Object.keys(cssVars)) {
        if (key.indexOf('--') !== 0) continue;
        const value = cssVars[key];
        if (typeof value === 'string' && value.trim()) rootEl.style.setProperty(key, value.trim());
      }
    }
    let hint = msg && (msg.hostTheme === 'dark' || msg.hostTheme === 'light') ? msg.hostTheme : '';
    if (!hint && msg && (msg.theme === 'dark' || msg.theme === 'light')) hint = msg.theme;
    if (!hint && cssVars && typeof cssVars['--background'] === 'string') {
      const lum = parseLuminance(cssVars['--background']);
      if (lum !== null) hint = lum < 140 ? 'dark' : 'light';
    }
    if (hint) rootEl.setAttribute('data-theme', hint);
    const palette = msg && typeof msg.palette === 'string' ? msg.palette.trim() : '';
    if (ALLOWED_PALETTES.has(palette)) {
      rootEl.setAttribute('data-palette', palette);
      rootEl.setAttribute('data-theme', palette.endsWith('-dark') ? 'dark' : 'light');
    } else if (palette === 'host') {
      rootEl.removeAttribute('data-palette');
    }
  }

  function isAllowedParentOrigin(origin) {
    if (!origin || origin === 'null') return true;
    try {
      if (win.location && win.location.origin && win.location.origin !== 'null' && origin === win.location.origin) return true;
    } catch {}
    return /^(?:vscode-webview|vscode-file|file|plugin):/i.test(origin) ||
      /^https?:\/\/(?:\[::1\]|127\.0\.0\.1|localhost)(?::\d+)?$/i.test(origin);
  }

  function onMessage(ev) {
    if (!ev) return;
    if (ev.source !== win.parent) return;
    if (!isAllowedParentOrigin(ev.origin)) return;
    const msg = ev.data;
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    switch (msg.type) {
      case 'ag-cs:host-theme':
        applyTheme(msg);
        break;
      case 'ag-cs:active-conversation':
        if (typeof msg.conversationId !== 'string') return;
        state.activeConversationId = msg.conversationId.trim();
        renderHeader();
        renderList();
        if (state.selectedId && state.selectedItem) renderDetailHead(state.selectedItem);
        break;
      case 'ag-cs:subagent-activity': {
        const now = Date.now();
        if (!state.pendingFocusId && now - state.lastActivityRefreshAt < 1000) return;
        state.lastActivityRefreshAt = now;
        void refreshAll({ fresh: false });
        break;
      }
      case 'ag-cs:focus-subagent': {
        if (typeof msg.subagentId !== 'string') return;
        const id = msg.subagentId.trim();
        if (!id) return;
        state.filter = 'all';
        state.pendingFocusId = id;
        void refreshAll({ fresh: true });
        break;
      }
      default:
        break;
    }
  }

  function requestFromParent(type) {
    try {
      if (win.parent && win.parent !== win && typeof win.parent.postMessage === 'function') {
        win.parent.postMessage({ type }, '*');
      }
    } catch {}
  }

  // ── network ──────────────────────────────────────────────────────────────

  async function postJson(url, payload) {
    try {
      const bridge = win.sidecar;
      if (!bridge || typeof bridge.fetch !== 'function') return null;
      const res = await bridge.fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload || {}),
      });
      if (!res || typeof res.json !== 'function') return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  async function focusParent(item) {
    if (!item || !item.parentConversationId) return;
    await postJson(FOCUS_PARENT_URL, {
      conversationId: item.parentConversationId,
      parentTitle: item.parentTitle || '',
    });
  }

  // ── header / filters ─────────────────────────────────────────────────────

  function setLang(next, opts) {
    const lang = String(next || '').trim();
    if (!lang || lang === state.lang) return;
    state.lang = lang;
    root.setAttribute('data-lang', lang);
    state.lastListSig = '';
    renderHeader();
    renderFilters();
    if (!opts || !opts.soft) renderList();
  }

  function renderHeader() {
    const copy = getCopy();
    const ui = getUi();
    if (els.title) els.title.textContent = copy.title;
    if (els.pulse) els.pulse.classList.toggle('is-active', state.runningCount > 0);
    if (els.count) {
      els.count.textContent = state.runningCount > 0
        ? state.runningCount + ' ' + (copy.states.running || '')
        : ui.idle;
      els.count.dataset.running = String(state.runningCount);
    }
  }

  function renderFilters() {
    if (!els.filters) return;
    const ui = getUi();
    const labels = { all: ui.filterAll, running: ui.filterRunning, current: ui.filterCurrent };
    const existing = els.filters.children ? Array.from(els.filters.children) : [];
    const needBuild = existing.length !== 3 || !existing.every((btn) => btn && btn.dataset && btn.dataset.filter);
    if (needBuild) {
      clear(els.filters);
      ['all', 'running', 'current'].forEach((key) => {
        const btn = el('button', 'sa-filter');
        btn.type = 'button';
        btn.dataset.filter = key;
        btn.setAttribute('role', 'tab');
        btn.addEventListener('click', () => setFilter(key));
        els.filters.appendChild(btn);
      });
    }
    const buttons = els.filters.children ? Array.from(els.filters.children) : [];
    for (const btn of buttons) {
      const key = btn.dataset.filter;
      if (!key) continue;
      btn.textContent = labels[key] || key;
      const active = key === state.filter;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    }
  }

  function setFilter(key) {
    state.filter = key;
    state.lastListSig = '';
    renderFilters();
    renderList();
  }

  function visibleItems() {
    if (state.filter === 'running') return state.items.filter((item) => isActiveState(item.state));
    if (state.filter === 'current') return state.items.filter((item) => itemIsCurrent(item));
    return state.items.slice();
  }

  function emptyText() {
    const ui = getUi();
    if (!state.available) return ui.unavailable;
    if (state.filter === 'running') return ui.emptyRunning;
    if (state.filter === 'current') return ui.emptyCurrent;
    return ui.emptyAll;
  }

  function showEmpty(text) {
    if (!els.empty) return;
    els.empty.textContent = text || '';
    els.empty.hidden = false;
    if (els.list) els.list.hidden = true;
  }

  function hideEmpty() {
    if (!els.empty) return;
    els.empty.hidden = true;
    els.empty.textContent = '';
    if (els.list) els.list.hidden = false;
  }

  // ── list rendering ───────────────────────────────────────────────────────

  function computeListSignature(items) {
    const parts = [
      state.available ? '1' : '0',
      state.filter,
      state.selectedId || '',
      state.activeConversationId || '',
      state.lang,
    ];
    for (const item of items) {
      if (!item) {
        parts.push('-');
        continue;
      }
      const progress = item.progress && typeof item.progress === 'object' ? item.progress : null;
      const activity = progress && progress.activity && typeof progress.activity === 'object' ? progress.activity : null;
      const checklist = progress && progress.checklist && typeof progress.checklist === 'object' ? progress.checklist : null;
      parts.push([
        item.id || '',
        item.state || '',
        item.title || '',
        item.kind || '',
        item.cliLabel || '',
        item.model || '',
        item.exitCode == null ? '' : item.exitCode,
        item.parentTitle || '',
        Number(item.stepCount) || 0,
        Number(item.liveStepCount) || 0,
        (activity && activity.kind) || '',
        (activity && activity.detail) || '',
        (progress && progress.focusText) || '',
        checklist ? (Number(checklist.done) || 0) : '',
        checklist ? (Number(checklist.total) || 0) : '',
        checklist ? (checklist.currentTitle || '') : '',
      ].join(':'));
    }
    return parts.join('|');
  }

  function renderList() {
    if (!els.list) return;
    const items = state.available ? visibleItems() : [];
    const sig = computeListSignature(items);
    if (
      state.available &&
      items.length > 0 &&
      sig === state.lastListSig &&
      els.list.childNodes.length === items.length
    ) {
      updateElapsedTexts();
      return;
    }
    state.lastListSig = sig;
    const copy = getCopy();
    state.elapsedRefs.clear();
    clear(els.list);
    if (!state.available) {
      showEmpty(getUi().unavailable);
      return;
    }
    if (items.length === 0) {
      showEmpty(emptyText());
      return;
    }
    hideEmpty();
    const now = Date.now();
    for (const item of items) {
      els.list.appendChild(buildCard(item, copy, now));
    }
  }

  function buildCard(item, copy, now) {
    const active = isItemActive(item);
    const current = itemIsCurrent(item);
    const card = el('div', 'sa-card');
    card.dataset.id = item.id;
    card.dataset.state = item.state || 'done';
    if (item.id === state.selectedId) card.classList.add('is-selected');
    card.addEventListener('click', (ev) => {
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      selectItem(item.id);
    });

    const top = el('div', 'sa-card-top');
    const dot = el('span', 'sa-dot');
    dot.dataset.state = item.state || 'done';
    top.appendChild(dot);
    const title = el('span', 'sa-card-title', item.title || '');
    title.title = item.title || '';
    top.appendChild(title);
    top.appendChild(el(
      'span',
      'sa-card-kind' + (item.kind === 'cli-agent' ? ' is-cli' : ''),
      kindLabelFor(item, copy)
    ));
    card.appendChild(top);

    const parentRow = el('div', 'sa-parent');
    const scope = el('span', 'sa-scope ' + (current ? 'is-current' : 'is-bg'),
      current ? copy.currentConversation : copy.backgroundConversation);
    parentRow.appendChild(scope);
    const parentTitle = item.parentTitle || copy.untitledParent;
    const parentBtn = el('button', 'sa-parent-title', parentTitle);
    parentBtn.type = 'button';
    parentBtn.title = parentTitle;
    if (item.parentConversationId) {
      parentRow.classList.add('is-clickable');
      parentBtn.classList.add('is-clickable');
      parentBtn.addEventListener('click', (ev) => {
        if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
        if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        void focusParent(item);
      });
    }
    parentRow.appendChild(parentBtn);
    card.appendChild(parentRow);

    const progress = item.progress && typeof item.progress === 'object' ? item.progress : null;
    const activity = progress && progress.activity && typeof progress.activity === 'object' ? progress.activity : null;
    const focusText = progress && typeof progress.focusText === 'string' ? progress.focusText : '';
    let activityLabel = copy.states[item.state] || '';
    if (active && activity && activity.kind && copy.activity[activity.kind]) activityLabel = copy.activity[activity.kind];
    const detailText = active
      ? ((activity && activity.detail) || focusText || '')
      : (focusText || (activity && activity.detail) || '');

    const progressWrap = el('div', 'sa-progress');
    const actRow = el('div', 'sa-activity');
    const actLabel = el('span', 'sa-activity-label', activityLabel);
    actLabel.title = activityLabel;
    const actDetail = el('span', 'sa-activity-detail', detailText);
    actDetail.title = detailText;
    actRow.appendChild(actLabel);
    actRow.appendChild(actDetail);
    progressWrap.appendChild(actRow);

    const bar = el('div', 'sa-bar');
    const fill = el('div', 'sa-bar-fill');
    bar.appendChild(fill);
    const barMeta = el('div', 'sa-bar-meta');
    const barCount = el('span', 'sa-bar-count');
    const barTitle = el('span', 'sa-bar-title');
    barMeta.appendChild(barCount);
    barMeta.appendChild(barTitle);
    progressWrap.appendChild(bar);
    progressWrap.appendChild(barMeta);
    applyProgressBar(bar, fill, barMeta, barCount, barTitle, progress, active, item.state);
    card.appendChild(progressWrap);

    const meta = el('div', 'sa-card-meta');
    meta.appendChild(el('span', 'sa-steps', metaPrimaryFor(item)));
    const elapsed = el('span', 'sa-elapsed', formatElapsed(elapsedMsFor(item, now)));
    meta.appendChild(elapsed);
    meta.appendChild(el('span', 'sa-state', stateLabelFor(item, copy)));
    card.appendChild(meta);

    state.elapsedRefs.set(item.id, { el: elapsed });
    return card;
  }

  function applyProgressBar(bar, fill, barMeta, barCount, barTitle, progress, active, stateName) {
    const checklist = progress && progress.checklist && Number(progress.checklist.total) > 0 ? progress.checklist : null;
    if (checklist) {
      const total = Number(checklist.total) || 0;
      const done = Math.max(0, Math.min(total, Number(checklist.done) || 0));
      const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0;
      const complete = total > 0 && done >= total;
      bar.className = 'sa-bar';
      bar.dataset.mode = 'checklist';
      fill.className = 'sa-bar-fill' + (complete ? ' is-done' : '');
      fill.style.width = pct + '%';
      barCount.textContent = done + '/' + total;
      const currentTitle = typeof checklist.currentTitle === 'string' ? checklist.currentTitle : '';
      barTitle.textContent = currentTitle;
      barTitle.title = currentTitle;
      barMeta.hidden = false;
      return;
    }
    delete bar.dataset.mode;
    barCount.textContent = '';
    barTitle.textContent = '';
    barTitle.title = '';
    barMeta.hidden = true;
    if (active) {
      bar.className = 'sa-bar is-indeterminate';
      fill.className = 'sa-bar-fill is-indeterminate';
      fill.style.width = '';
    } else {
      const cls = stateName === 'stopped' || stateName === 'cancelled'
        ? 'is-stopped'
        : stateName === 'error' ? 'is-error' : 'is-done';
      bar.className = 'sa-bar';
      fill.className = 'sa-bar-fill ' + cls;
      fill.style.width = '100%';
    }
  }

  // ── detail header + checklist ────────────────────────────────────────────

  function renderDetailHead(item) {
    if (!els.detailHead) return;
    clear(els.detailHead);
    state.detailElapsedRef = null;
    if (!item) return;
    const copy = getCopy();
    const ui = getUi();
    const now = Date.now();
    const current = itemIsCurrent(item);

    const row1 = el('div', 'sa-detail-row');
    const back = el('button', 'sa-back', ui.back);
    back.type = 'button';
    back.addEventListener('click', () => setView('list'));
    row1.appendChild(back);
    const dot = el('span', 'sa-dot');
    dot.dataset.state = item.state || 'done';
    row1.appendChild(dot);
    const title = el('span', 'sa-detail-title', item.title || '');
    title.title = item.title || '';
    row1.appendChild(title);
    if (item.kind === 'cli-agent') {
      row1.appendChild(el('span', 'sa-card-kind is-cli', kindLabelFor(item, copy)));
    }
    const pill = el('span', 'sa-detail-state', stateLabelFor(item, copy));
    pill.dataset.state = item.state === 'cancelled' ? 'stopped' : (item.state || 'done');
    row1.appendChild(pill);
    const refresh = el('button', 'sa-detail-refresh', '\u21BB');
    refresh.type = 'button';
    refresh.title = ui.refresh;
    refresh.setAttribute('aria-label', ui.refresh);
    refresh.addEventListener('click', () => {
      void refreshTimeline({ fresh: true });
    });
    row1.appendChild(refresh);
    els.detailHead.appendChild(row1);

    const row2 = el('div', 'sa-detail-row sa-detail-sub');
    const scope = el('span', 'sa-scope ' + (current ? 'is-current' : 'is-bg'),
      current ? copy.currentConversation : copy.backgroundConversation);
    row2.appendChild(scope);
    const parentTitle = item.parentTitle || copy.untitledParent;
    const parentBtn = el('button', 'sa-detail-parent', parentTitle);
    parentBtn.type = 'button';
    parentBtn.title = parentTitle;
    if (item.parentConversationId) {
      parentBtn.classList.add('is-clickable');
      parentBtn.addEventListener('click', (ev) => {
        if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
        if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        void focusParent(item);
      });
    }
    row2.appendChild(parentBtn);
    row2.appendChild(el('span', 'sa-detail-steps', metaPrimaryFor(item)));
    const elapsed = el('span', 'sa-detail-elapsed', formatElapsed(elapsedMsFor(item, now)));
    row2.appendChild(elapsed);
    state.detailElapsedRef = { el: elapsed };
    els.detailHead.appendChild(row2);
  }

  function renderChecklist() {
    if (!els.checklist) return;
    clear(els.checklist);
    const source = state.timeline && state.timeline.progress
      ? state.timeline.progress
      : (state.selectedItem && state.selectedItem.progress);
    const checklist = source && source.checklist && Number(source.checklist.total) > 0 ? source.checklist : null;
    if (!checklist) {
      els.checklist.hidden = true;
      return;
    }
    els.checklist.hidden = false;
    const total = Number(checklist.total) || 0;
    const done = Math.max(0, Math.min(total, Number(checklist.done) || 0));
    const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0;
    const complete = total > 0 && done >= total;
    const bar = el('div', 'sa-bar');
    const fill = el('div', 'sa-bar-fill' + (complete ? ' is-done' : ''));
    fill.style.width = pct + '%';
    bar.appendChild(fill);
    const meta = el('div', 'sa-bar-meta');
    meta.appendChild(el('span', 'sa-bar-count', done + '/' + total));
    const currentTitle = typeof checklist.currentTitle === 'string' ? checklist.currentTitle : '';
    const titleEl = el('span', 'sa-bar-title', currentTitle);
    titleEl.title = currentTitle;
    meta.appendChild(titleEl);
    els.checklist.appendChild(bar);
    els.checklist.appendChild(meta);
  }

  // ── expansion state ──────────────────────────────────────────────────────

  function isExpanded(key, fallback) {
    if (!key) return Boolean(fallback);
    if (state.expandedKeys.has(key)) return true;
    if (state.collapsedKeys.has(key)) return false;
    return Boolean(fallback);
  }

  function toggleItem(key, currentExpanded) {
    if (!key) return;
    if (currentExpanded) {
      state.expandedKeys.delete(key);
      state.collapsedKeys.add(key);
    } else {
      state.expandedKeys.add(key);
      state.collapsedKeys.delete(key);
    }
    state.expandGen += 1;
    renderStream();
  }

  // ── stream rendering (signature-guarded) ─────────────────────────────────

  function streamSignature() {
    const parts = [state.selectedId || '', String(state.expandGen), state.lang];
    const timeline = state.timeline;
    if (!timeline || !Array.isArray(timeline.items)) {
      parts.push('none');
      return parts.join('|');
    }
    parts.push('n' + timeline.items.length + 's' + (Number(timeline.totalSteps) || 0));
    for (const item of timeline.items) {
      if (!item || typeof item !== 'object') {
        parts.push('-');
        continue;
      }
      parts.push([
        item.kind || '',
        item.id || '',
        item.status || '',
        String(item.text || '').length,
        String(item.argsPreview || '').length,
        String(item.outputPreview || '').length,
        item.active ? 1 : 0,
      ].join(':'));
    }
    return parts.join('|');
  }

  function renderStream() {
    if (!els.stream) return;
    const signature = streamSignature();
    const hasChildren = Boolean(els.stream.children && els.stream.children.length > 0);
    if (hasChildren && signature === state.lastSig) {
      updateJumpButton();
      return;
    }
    state.lastSig = signature;
    const copy = getCopy();
    const ui = getUi();
    const wasFollowing = state.followBottom;
    const prevTop = Number(els.stream.scrollTop) || 0;
    clear(els.stream);
    const timeline = state.timeline;
    if (!timeline) {
      els.stream.appendChild(el('div', 'sa-loading', ui.loading));
      return;
    }
    const items = Array.isArray(timeline.items) ? timeline.items : [];
    if (items.length === 0) {
      els.stream.appendChild(el('div', 'sa-stream-empty', copy.detailEmpty || ''));
      return;
    }
    let lastThinking = null;
    for (let i = items.length - 1; i >= 0; i -= 1) {
      if (items[i] && items[i].kind === 'thinking') {
        lastThinking = items[i];
        break;
      }
    }
    let i = 0;
    while (i < items.length) {
      const item = items[i];
      if (!item || typeof item !== 'object') {
        i += 1;
        continue;
      }
      if (item.kind === 'task') {
        els.stream.appendChild(buildTaskBlock(item, copy));
        i += 1;
        continue;
      }
      if (item.kind === 'response') {
        els.stream.appendChild(buildResponseBlock(item, copy));
        i += 1;
        continue;
      }
      if (item.kind === 'thinking' || item.kind === 'tool') {
        const group = [];
        while (i < items.length) {
          const next = items[i];
          if (!next || typeof next !== 'object') break;
          if (next.kind !== 'thinking' && next.kind !== 'tool') break;
          group.push(next);
          i += 1;
        }
        if (group.length > 0) els.stream.appendChild(buildGroup(group, copy, lastThinking));
        continue;
      }
      i += 1;
    }
    if (wasFollowing) {
      const height = Number(els.stream.scrollHeight);
      if (Number.isFinite(height) && height > 0) els.stream.scrollTop = height;
    } else {
      els.stream.scrollTop = prevTop;
    }
    updateJumpButton();
  }

  function summarizeTaskText(text) {
    const lines = String(text == null ? '' : text).split(/\r?\n/);
    const head = lines.slice(0, 2).join('\n').trim();
    if (lines.length > 2) return head ? head + '\n…' : '…';
    return head;
  }

  function summarizeTaskLine(text) {
    const lines = String(text == null ? '' : text).split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].replace(/\s+/g, ' ').trim();
      if (line) return line;
    }
    return '';
  }

  function thinkingPreview(item) {
    if (typeof item.preview === 'string' && item.preview.trim()) return item.preview.trim();
    const lines = String(item.text || '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (line) return line.slice(0, 96);
    }
    return '';
  }

  function resolveStepIcon(item) {
    const kind = String(item && item.activityKind || 'tool');
    if (kind === 'reading_file') return 'file';
    if (kind === 'editing_file') return 'edit';
    if (kind === 'running_command' || kind === 'waiting_command') return 'terminal';
    if (kind === 'searching' || kind === 'web_search') return 'search';
    if (kind === 'mcp_tool') return 'mcp';
    if (kind === 'subagent') return 'agent';
    if (kind === 'thinking') return 'thought';
    return 'tool';
  }

  function groupSummary(copy, running, toolCount, thinkCount) {
    const parts = [running ? copy.groupRunning : copy.groupDone];
    const fill = (template, count) => String(template || '').replace('{n}', String(count));
    if (toolCount > 0) {
      const template = toolCount === 1 ? (copy.groupToolsOne || copy.groupTools) : (copy.groupTools || copy.groupToolsOne);
      if (template) parts.push(fill(template, toolCount));
    }
    if (thinkCount > 0) {
      const template = thinkCount === 1 ? (copy.groupThinkingOne || copy.groupThinking) : (copy.groupThinking || copy.groupThinkingOne);
      if (template) parts.push(fill(template, thinkCount));
    }
    return parts.filter((part) => part && String(part).trim()).join(' · ');
  }

  function buildTaskBlock(item, copy) {
    const key = String(item.id || 'task:' + (item.stepIndex != null ? item.stepIndex : ''));
    const expanded = isExpanded(key, false);
    const wrap = el('div', 'sa-task' + (expanded ? ' is-expanded' : ''));
    const head = el('button', 'sa-task-head');
    head.type = 'button';
    head.dataset.icon = 'task';
    head.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    head.appendChild(el('span', 'sa-task-label', copy.detailTask || ''));
    const summary = summarizeTaskLine(item.text);
    const preview = el('span', 'sa-task-preview', summary);
    preview.title = summary;
    head.appendChild(preview);
    head.appendChild(el('span', 'sa-task-arrow', ''));
    head.addEventListener('click', (ev) => {
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      toggleItem(key, expanded);
    });
    wrap.appendChild(head);
    wrap.appendChild(el('div', 'sa-task-body', expanded ? String(item.text || '') : summarizeTaskText(item.text)));
    return wrap;
  }

  function buildThinkBlock(item, copy, defaultExpanded) {
    const key = String(item.id || 'thinking:' + (item.stepIndex != null ? item.stepIndex : ''));
    const expanded = isExpanded(key, defaultExpanded);
    const wrap = el('div', 'sa-think' + (expanded ? ' is-expanded' : '') + (item.active ? ' is-active' : ''));
    const head = el('button', 'sa-think-head');
    head.type = 'button';
    head.dataset.icon = 'thought';
    head.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    head.appendChild(el('span', 'sa-think-label', copy.detailThinking || ''));
    const previewText = thinkingPreview(item);
    const preview = el('span', 'sa-think-preview', previewText);
    preview.title = previewText;
    head.appendChild(preview);
    head.appendChild(el('span', 'sa-think-arrow', ''));
    head.addEventListener('click', (ev) => {
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      toggleItem(key, expanded);
    });
    wrap.appendChild(head);
    if (expanded) wrap.appendChild(el('div', 'sa-think-body', item.text || ''));
    return wrap;
  }

  function buildToolBlock(item, copy) {
    const key = String(item.id || 'tool:' + (item.stepIndex != null ? item.stepIndex : ''));
    const argsPreview = typeof item.argsPreview === 'string' ? item.argsPreview : '';
    const outputPreview = typeof item.outputPreview === 'string' ? item.outputPreview : '';
    const hasIo = Boolean(argsPreview || outputPreview);
    const expanded = hasIo && isExpanded(key, false);
    const status = item.status || 'done';
    const wrap = el('div', 'sa-step' + (expanded ? ' is-expanded' : '') + (hasIo ? ' is-expandable' : ''));
    wrap.dataset.status = status;
    const head = el(hasIo ? 'button' : 'div', 'sa-step-head');
    head.dataset.icon = resolveStepIcon(item);
    if (hasIo) {
      head.type = 'button';
      head.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    }
    const mark = el('span', 'sa-step-mark');
    mark.dataset.status = status;
    const kind = item.activityKind || 'tool';
    const actionLabel = (copy.activity && copy.activity[kind]) || kind;
    head.appendChild(el('span', 'sa-step-action', actionLabel));
    const detailText = item.detail || item.toolName || '';
    const detail = el('span', 'sa-step-detail', detailText);
    detail.title = detailText;
    head.appendChild(detail);
    head.appendChild(mark);
    if (hasIo) head.appendChild(el('span', 'sa-step-arrow', ''));
    wrap.appendChild(head);
    if (hasIo && expanded) {
      const io = el('div', 'sa-step-io');
      if (argsPreview) {
        io.appendChild(el('div', 'sa-step-io-label', copy.detailArgs || ''));
        io.appendChild(el('pre', 'sa-pre', argsPreview));
      }
      if (outputPreview) {
        io.appendChild(el('div', 'sa-step-io-label', copy.detailOutput || ''));
        io.appendChild(el('pre', 'sa-pre', outputPreview));
      }
      wrap.appendChild(io);
    }
    if (hasIo) {
      head.addEventListener('click', (ev) => {
        if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
        if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        toggleItem(key, expanded);
      });
    }
    return wrap;
  }

  function buildGroup(items, copy, lastThinking) {
    const first = items[0] || {};
    const key = 'group:' + String(first.id || (first.stepIndex != null ? first.stepIndex : '0'));
    const expanded = isExpanded(key, true);
    let toolCount = 0;
    let thinkCount = 0;
    let running = false;
    for (const entry of items) {
      if (!entry) continue;
      if (entry.kind === 'tool') {
        toolCount += 1;
        if (entry.status === 'running' || entry.status === 'waiting') running = true;
      } else if (entry.kind === 'thinking') {
        thinkCount += 1;
        if (entry.active === true) running = true;
      }
    }
    const summaryText = groupSummary(copy, running, toolCount, thinkCount);
    const wrap = el('div', 'sa-group' + (expanded ? '' : ' is-collapsed'));
    const head = el('button', 'sa-group-head');
    head.type = 'button';
    head.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    const summary = el('span', 'sa-group-summary', summaryText);
    summary.title = summaryText;
    head.appendChild(summary);
    head.appendChild(el('span', 'sa-group-arrow', ''));
    head.addEventListener('click', (ev) => {
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      toggleItem(key, expanded);
    });
    wrap.appendChild(head);
    if (expanded) {
      const card = el('div', 'sa-group-card');
      for (const entry of items) {
        if (!entry) continue;
        if (entry.kind === 'thinking') {
          const defaultExpanded = lastThinking === entry && entry.active === true;
          card.appendChild(buildThinkBlock(entry, copy, defaultExpanded));
        } else if (entry.kind === 'tool') {
          card.appendChild(buildToolBlock(entry, copy));
        }
      }
      wrap.appendChild(card);
    }
    return wrap;
  }

  function buildResponseBlock(item, copy) {
    const wrap = el('div', 'sa-response' + (item.active ? ' is-active' : ''));
    if (copy && copy.detailResponse) wrap.setAttribute('aria-label', copy.detailResponse);
    renderRichResponse(wrap, item.text || '');
    return wrap;
  }

  function appendInlineRichText(parent, text) {
    const source = String(text == null ? '' : text);
    const re = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;
    let lastIndex = 0;
    let match;
    while ((match = re.exec(source))) {
      if (match.index > lastIndex) parent.appendChild(doc.createTextNode(source.slice(lastIndex, match.index)));
      const token = match[0];
      if (token.charAt(0) === '`') {
        const code = doc.createElement('code');
        code.className = 'sa-md-code-inline';
        code.textContent = token.slice(1, -1);
        parent.appendChild(code);
      } else {
        const strong = doc.createElement('strong');
        strong.className = 'sa-md-strong';
        strong.textContent = token.slice(2, -2);
        parent.appendChild(strong);
      }
      lastIndex = match.index + token.length;
    }
    if (lastIndex < source.length) parent.appendChild(doc.createTextNode(source.slice(lastIndex)));
  }

  function renderRichResponse(container, text) {
    const lines = String(text == null ? '' : text).split(/\r?\n/);
    let paragraphLines = [];
    let i = 0;
    const flushParagraph = () => {
      if (paragraphLines.length === 0) return;
      const para = doc.createElement('div');
      para.className = 'sa-md-para';
      appendInlineRichText(para, paragraphLines.join('\n'));
      container.appendChild(para);
      paragraphLines = [];
    };
    while (i < lines.length) {
      const line = lines[i];
      if (/^\s*```/.test(line)) {
        flushParagraph();
        i += 1;
        const codeLines = [];
        while (i < lines.length && !/^\s*```/.test(lines[i])) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        const pre = doc.createElement('pre');
        pre.className = 'sa-md-code sa-md-pre';
        const code = doc.createElement('code');
        code.textContent = codeLines.join('\n');
        pre.appendChild(code);
        container.appendChild(pre);
        continue;
      }
      const headingMatch = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
      if (headingMatch) {
        flushParagraph();
        const heading = doc.createElement('div');
        heading.className = 'sa-md-heading';
        appendInlineRichText(heading, headingMatch[1]);
        container.appendChild(heading);
        i += 1;
        continue;
      }
      const itemMatch = /^\s{0,3}(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (itemMatch) {
        flushParagraph();
        const itemEl = doc.createElement('div');
        itemEl.className = 'sa-md-item';
        appendInlineRichText(itemEl, itemMatch[1]);
        container.appendChild(itemEl);
        i += 1;
        continue;
      }
      if (!line.trim()) {
        flushParagraph();
        i += 1;
        continue;
      }
      paragraphLines.push(line);
      i += 1;
    }
    flushParagraph();
  }

  // ── scroll follow ────────────────────────────────────────────────────────

  function updateJumpButton() {
    if (!els.jump) return;
    const label = getCopy().detailScrollBottom || '';
    els.jump.textContent = label;
    els.jump.title = label;
    els.jump.hidden = state.followBottom;
  }

  function onStreamScroll() {
    if (!els.stream) return;
    const scrollHeight = Number(els.stream.scrollHeight) || 0;
    const clientHeight = Number(els.stream.clientHeight) || 0;
    const scrollTop = Number(els.stream.scrollTop) || 0;
    if (scrollHeight > 0 && clientHeight > 0) {
      state.followBottom = scrollHeight - scrollTop - clientHeight <= 40;
    }
    updateJumpButton();
  }

  function jumpToBottom() {
    state.followBottom = true;
    const height = Number(els.stream && els.stream.scrollHeight);
    if (Number.isFinite(height) && height > 0) els.stream.scrollTop = height;
    updateJumpButton();
  }

  // ── selection + detail refresh ───────────────────────────────────────────

  function setView(view) {
    if (els.main) els.main.dataset.view = view;
  }

  function isWide() {
    try {
      if (win && typeof win.matchMedia === 'function') {
        const m = win.matchMedia('(min-width: 620px)');
        if (m && typeof m.matches === 'boolean') return m.matches;
      }
    } catch {}
    const width = Number(win && win.innerWidth);
    return Number.isFinite(width) && width >= 620;
  }

  function resetSelectionState() {
    state.expandedKeys.clear();
    state.collapsedKeys.clear();
    state.expandGen += 1;
    state.timeline = null;
    state.lastSig = '';
  }

  function selectItem(id) {
    if (!id) return;
    const changed = state.selectedId !== id;
    state.selectedId = id;
    state.lastListSig = '';
    if (changed) resetSelectionState();
    const item = findItem(id);
    if (item) state.selectedItem = item;
    setView('detail');
    renderList();
    renderDetailHead(item || state.selectedItem);
    renderChecklist();
    state.followBottom = true;
    renderStream();
    void refreshTimeline({ fresh: false });
  }

  async function refreshTimeline(options) {
    const opts = options || {};
    const id = state.selectedId;
    if (!id) {
      renderStream();
      return;
    }
    const data = await postJson(TIMELINE_URL, {
      cascadeId: id,
      activeConversationId: state.activeConversationId,
      fresh: Boolean(opts.fresh),
    });
    if (state.selectedId !== id) return;
    if (data && data.ok && data.timeline) {
      if (data.language) setLang(data.language, { soft: true });
      state.timeline = data.timeline;
      const base = findItem(id) || state.selectedItem || {};
      state.selectedItem = data.item ? Object.assign({}, base, data.item) : base;
      renderDetailHead(state.selectedItem);
      renderChecklist();
      renderStream();
    } else if (!state.timeline) {
      state.timeline = { items: [], totalSteps: 0 };
      renderStream();
    }
  }

  // ── list fetch + polling ─────────────────────────────────────────────────

  function applyList(data) {
    if (!data || data.ok === false || data.available === false) {
      state.consecutiveFailures += 1;
      if (state.items.length > 0 && state.consecutiveFailures < 3) {
        state.available = true;
        return false;
      }
      state.available = false;
      state.items = [];
      state.runningCount = 0;
      state.totalCount = 0;
      return false;
    }
    state.consecutiveFailures = 0;
    if (data.language) setLang(data.language, { soft: true });
    if (!state.activeConversationId && typeof data.activeConversationId === 'string') {
      state.activeConversationId = data.activeConversationId.trim();
    }
    state.available = data.available !== false;
    const raw = Array.isArray(data.items) ? data.items.filter((item) => item && typeof item === 'object' && item.id) : [];
    state.items = state.available ? raw : [];
    state.runningCount = Number.isFinite(Number(data.runningCount))
      ? Number(data.runningCount)
      : state.items.filter((item) => isActiveState(item.state)).length;
    state.totalCount = Number.isFinite(Number(data.totalCount)) ? Number(data.totalCount) : state.items.length;
    return true;
  }

  function pickDefaultSelection() {
    for (const item of state.items) {
      if (isItemActive(item)) return item.id;
    }
    return state.items.length ? state.items[0].id : '';
  }

  async function refreshAll(options) {
    const opts = options || {};
    if (state.inFlight) {
      if (opts.fresh || state.pendingFocusId) state.pendingRefresh = true;
      return;
    }
    state.inFlight = true;
    try {
      const data = await postJson(LIST_URL, {
        activeConversationId: state.activeConversationId,
        fresh: Boolean(opts.fresh),
        maxItems: 60,
      });
      if (!applyList(data) && state.items.length > 0) return;

      const prevSelected = state.selectedId;
      const focusRequested = Boolean(state.pendingFocusId);
      let target = state.pendingFocusId || state.selectedId;
      if (state.pendingFocusId) {
        state.pendingFocusId = '';
        state.filter = 'all';
      }
      if (target && !findItem(target)) target = '';
      if (!target && isWide() && state.items.length) target = pickDefaultSelection();
      if (target !== prevSelected) resetSelectionState();
      state.selectedId = target || '';
      if (!state.selectedId && !isWide()) setView('list');
      if (state.selectedId && (focusRequested || !prevSelected)) setView('detail');

      renderHeader();
      renderFilters();
      renderList();

      if (state.selectedId) {
        const item = findItem(state.selectedId);
        if (item) state.selectedItem = item;
        renderDetailHead(state.selectedItem);
        renderChecklist();
        await refreshTimeline({ fresh: Boolean(opts.fresh) });
      } else {
        state.selectedItem = null;
        state.timeline = null;
        state.lastSig = '';
        renderDetailHead(null);
        renderChecklist();
        if (els.stream) {
          clear(els.stream);
          if (isWide()) els.stream.appendChild(el('div', 'sa-stream-empty', getUi().selectHint || ''));
        }
      }
    } finally {
      state.inFlight = false;
      if (state.pendingRefresh && !doc.hidden) {
        state.pendingRefresh = false;
        void refreshAll({ fresh: true });
        return;
      }
      schedulePoll();
    }
  }

  function schedulePoll() {
    if (state.pollTimer) {
      win.clearTimeout(state.pollTimer);
      state.pollTimer = 0;
    }
    if (doc.hidden) return;
    const active = state.runningCount > 0 || isItemActive(state.selectedItem);
    const delay = active ? POLL_ACTIVE_MS : POLL_IDLE_MS;
    state.pollTimer = win.setTimeout(() => {
      state.pollTimer = 0;
      void refreshAll({});
    }, delay);
  }

  function updateElapsedTexts() {
    const now = Date.now();
    for (const [id, ref] of state.elapsedRefs) {
      if (!ref || !ref.el) continue;
      const item = findItem(id);
      if (!item) continue;
      ref.el.textContent = formatElapsed(elapsedMsFor(item, now));
    }
    if (state.detailElapsedRef && state.detailElapsedRef.el && state.selectedItem) {
      state.detailElapsedRef.el.textContent = formatElapsed(elapsedMsFor(state.selectedItem, now));
    }
  }

  function startElapsedTimer() {
    if (state.elapsedTimer) return;
    state.elapsedTimer = win.setInterval(updateElapsedTexts, 1000);
  }

  // ── bindings + start ─────────────────────────────────────────────────────

  function bind() {
    if (els.refresh) {
      els.refresh.addEventListener('click', () => {
        void refreshAll({ fresh: true });
      });
    }
    if (els.jump) els.jump.addEventListener('click', () => jumpToBottom());
    if (els.stream) els.stream.addEventListener('scroll', onStreamScroll);
    win.addEventListener('message', onMessage);
    doc.addEventListener('keydown', (ev) => {
      if (ev && ev.key === 'Escape') setView('list');
    });
    doc.addEventListener('visibilitychange', () => {
      if (doc.hidden) {
        if (state.pollTimer) {
          win.clearTimeout(state.pollTimer);
          state.pollTimer = 0;
        }
        return;
      }
      void refreshAll({});
    });
  }

  function start() {
    root.dataset.ready = '1';
    bind();
    renderHeader();
    renderFilters();
    renderList();
    setView('list');
    requestFromParent('ag-cs:request-host-theme');
    requestFromParent('ag-cs:request-active-conversation');
    startElapsedTimer();
    void refreshAll({});
  }

  start();
})();