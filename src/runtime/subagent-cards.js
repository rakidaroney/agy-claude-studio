(function (factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else (globalThis.__agCsRuntimeParts ||= []).push(factory);
})(function createSubagentCards(runtime) {
  const TICK_INTERVAL_MS = 1000;
  const PROGRESS_MIN_INTERVAL_MS = 1500;
  const PROGRESS_MAX_CONCURRENT = 2;
  const PROGRESS_TIMEOUT_MS = 2500;
  const DOCK_TOP_PX = 56;
  const DOCK_BOTTOM_RESERVED_PX = 120;
  const DOCK_MIN_MAX_HEIGHT_PX = 160;
  const FALLBACK_LINGER_MS = 15000;
  const FALLBACK_MAX_VISIBLE = 6;
  const RIGHT_PANE_SELECTORS = [
    '.ag-cs-pinned-dock',
    '[data-testid="side-panel-v2"]',
    '[data-side-panel-strip]',
    '[data-testid="sidecar-iframe-slot"]',
  ];

  const lastChanceCore = (() => {
    try {
      if (typeof globalThis !== 'undefined' && globalThis.__agCsSubagentCardsCore) {
        return globalThis.__agCsSubagentCardsCore;
      }
    } catch {}
    try {
      if (typeof require === 'function') return require('../subagent-cards-core.js');
    } catch {}
    return null;
  })();

  let subagentCardsCore = lastChanceCore;
  let dockEl = null;
  let headEl = null;
  let listEl = null;
  let pulseEl = null;
  let titleEl = null;
  let countEl = null;
  let hiddenEl = null;
  let toggleBtn = null;
  let cardEls = new Map();
  let cardState = null;
  let currentVisibleCards = [];
  let currentTotalVisible = 0;
  let currentHiddenCount = 0;
  let lastSummaries = null;
  let lastActiveConversationId = '';
  let lastSummariesAvailable = false;
  let collapsed = false;
  let mounted = false;
  let tickTimer = null;
  let resizeHandler = null;
  let resizeAttached = false;
  let lifecycleGen = 0;
  let progressFetchState = new Map();
  let inFlightProgress = new Map();
  let pendingProgressJobs = [];
  let activeProgressRequests = 0;
  const pausedIds = new Set();

  function getCore() {
    if (!subagentCardsCore) subagentCardsCore = lastChanceCore;
    if (!subagentCardsCore) {
      try {
        if (typeof globalThis !== 'undefined' && globalThis.__agCsSubagentCardsCore) {
          subagentCardsCore = globalThis.__agCsSubagentCardsCore;
        }
      } catch {}
    }
    return subagentCardsCore;
  }

  function setTimer(fn, ms) {
    if (typeof runtime.setTimeout === 'function') return runtime.setTimeout(fn, ms);
    return globalThis.setTimeout(fn, ms);
  }

  function clearTimer(id) {
    if (id == null) return;
    try {
      if (typeof runtime.clearTimeout === 'function') {
        runtime.clearTimeout(id);
        return;
      }
      globalThis.clearTimeout(id);
    } catch {}
  }

  function getLangSafe() {
    try {
      if (typeof runtime.getLang === 'function') {
        const lang = runtime.getLang();
        if (lang) return lang;
      }
    } catch {}
    try {
      if (runtime.cfg && runtime.cfg.language) return runtime.cfg.language;
    } catch {}
    try {
      const docLang = document?.documentElement?.lang;
      if (docLang) return docLang;
    } catch {}
    return 'zh-CN';
  }

  function getCopy() {
    const core = getCore();
    if (core && typeof core.getSubagentCardsCopy === 'function') {
      return core.getSubagentCardsCopy(getLangSafe());
    }
    return {
      title: '子代理',
      subagentLabel: '子代理',
      swarmLabel: 'Swarm',
      states: { running: '运行中', cancelling: '停止中', done: '已完成', stopped: '已停止', error: '出错' },
      activity: {},
      pin: '钉住',
      unpin: '取消钉住',
      pinned: '已钉住',
      dismiss: '关闭',
      expand: '展开',
      collapse: '收起',
      currentConversation: '当前会话',
      backgroundConversation: '后台会话',
      untitledParent: '未命名会话',
    };
  }

  function getLingerMs() {
    const core = getCore();
    const value = Number(core && core.DEFAULT_LINGER_MS);
    return Number.isFinite(value) && value >= 0 ? value : FALLBACK_LINGER_MS;
  }

  function getMaxVisible() {
    const core = getCore();
    const value = Number(core && core.DEFAULT_MAX_VISIBLE);
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : FALLBACK_MAX_VISIBLE;
  }

  function isActiveCardState(state) {
    return state === 'running' || state === 'cancelling';
  }

  function countActiveCards(cards) {
    let count = 0;
    for (let i = 0; i < cards.length; i += 1) {
      if (cards[i] && isActiveCardState(cards[i].state)) count += 1;
    }
    return count;
  }

  function setHiddenFlag(el, hidden) {
    if (!el) return;
    el.hidden = Boolean(hidden);
    if (hidden) el.setAttribute('hidden', '');
    else el.removeAttribute('hidden');
  }

  function normalizeId(value) {
    const core = getCore();
    if (core && typeof core.normalizeCascadeId === 'function') return core.normalizeCascadeId(value);
    try {
      if (typeof runtime.normalizeCascadeId === 'function') return runtime.normalizeCascadeId(value);
    } catch {}
    const raw = String(value == null ? '' : value).trim();
    return raw;
  }

  function sameId(a, b) {
    try {
      if (typeof runtime.sameCascadeId === 'function') return runtime.sameCascadeId(a, b);
    } catch {}
    const left = normalizeId(a);
    const right = normalizeId(b);
    if (!left || !right) return false;
    if (left === right) return true;
    const tailA = left.split('/').filter(Boolean).pop() || '';
    const tailB = right.split('/').filter(Boolean).pop() || '';
    return Boolean(tailA && tailB && tailA === tailB);
  }

  function safeEnsureHooks() {
    try {
      if (typeof runtime.ensureHooks === 'function') return runtime.ensureHooks(true) || null;
    } catch {}
    return null;
  }

  function getHostStore() {
    const hooks = safeEnsureHooks();
    if (hooks && hooks.store) return hooks.store;
    try {
      if (typeof runtime.findHostReduxStore === 'function') return runtime.findHostReduxStore() || null;
    } catch {}
    return null;
  }

  function resolveActiveConversationId(store, explicit, hasExplicit) {
    if (hasExplicit) return String(explicit == null ? '' : explicit).trim();
    try {
      if (typeof runtime.foregroundConversationId === 'function') {
        const id = runtime.foregroundConversationId(store);
        if (typeof id === 'string' && id.trim()) return id.trim();
      }
    } catch {}
    try {
      if (typeof runtime.resolveActiveConversationIdForHost === 'function') {
        const id = runtime.resolveActiveConversationIdForHost('', store);
        if (typeof id === 'string' && id.trim()) return id.trim();
      }
    } catch {}
    try {
      const state = store && typeof store.getState === 'function' ? store.getState() : null;
      const cid = state?.conversation?.convoState?.cascadeId;
      if (typeof cid === 'string' && cid.trim()) return cid.trim();
    } catch {}
    return '';
  }

  function collectSource() {
    if (!getCore()) return { available: false };
    try {
      if (typeof runtime.getSubagentSummaries === 'function') {
        const injected = runtime.getSubagentSummaries();
        if (injected && typeof injected === 'object') {
          const isWrapper = Boolean(
            Object.prototype.hasOwnProperty.call(injected, 'summaries') &&
            injected.summaries &&
            typeof injected.summaries === 'object' &&
            !Array.isArray(injected.summaries)
          );
          if (isWrapper) {
            const hasExplicit = Object.prototype.hasOwnProperty.call(injected, 'activeConversationId');
            return {
              available: true,
              summaries: injected.summaries,
              activeConversationId: resolveActiveConversationId(getHostStore(), injected.activeConversationId, hasExplicit),
            };
          }
          return {
            available: true,
            summaries: injected,
            activeConversationId: resolveActiveConversationId(getHostStore(), null, false),
          };
        }
      }
    } catch {}
    const store = getHostStore();
    if (!store) return { available: false };
    let state = null;
    try {
      state = typeof store.getState === 'function' ? store.getState() : null;
    } catch {}
    if (!state || typeof state !== 'object') return { available: false };
    const fallback = state.cascadeTrajectorySummaries && typeof state.cascadeTrajectorySummaries === 'object'
      ? state.cascadeTrajectorySummaries
      : {};
    const primary = state.trajectorySummaries && state.trajectorySummaries.summaries &&
      typeof state.trajectorySummaries.summaries === 'object'
      ? state.trajectorySummaries.summaries
      : {};
    return {
      available: true,
      summaries: { ...fallback, ...primary },
      activeConversationId: resolveActiveConversationId(store, null, false),
    };
  }

  function createCardRecord(id) {
    const doc = document;
    const el = doc.createElement('div');
    el.className = 'ag-cs-subagent-card';
    el.setAttribute('data-subagent-id', id);
    el.setAttribute('role', 'group');

    const top = doc.createElement('div');
    top.className = 'ag-cs-subagent-card-top';
    const dot = doc.createElement('span');
    dot.className = 'ag-cs-subagent-dot';
    const title = doc.createElement('span');
    title.className = 'ag-cs-subagent-title';
    const kind = doc.createElement('span');
    kind.className = 'ag-cs-subagent-kind';
    const actions = doc.createElement('span');
    actions.className = 'ag-cs-subagent-actions';
    const pinBtn = doc.createElement('button');
    pinBtn.type = 'button';
    pinBtn.className = 'ag-cs-subagent-pin';
    const dismissBtn = doc.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'ag-cs-subagent-dismiss';
    actions.appendChild(pinBtn);
    actions.appendChild(dismissBtn);
    top.appendChild(dot);
    top.appendChild(title);
    top.appendChild(kind);
    top.appendChild(actions);

    const parentRow = doc.createElement('div');
    parentRow.className = 'ag-cs-subagent-parent';
    const scope = doc.createElement('span');
    scope.className = 'ag-cs-subagent-scope';
    const parentTitle = doc.createElement('span');
    parentTitle.className = 'ag-cs-subagent-parent-title';
    parentRow.appendChild(scope);
    parentRow.appendChild(parentTitle);

    const progress = doc.createElement('div');
    progress.className = 'ag-cs-subagent-progress';
    const activityRow = doc.createElement('div');
    activityRow.className = 'ag-cs-subagent-activity';
    const activityLabel = doc.createElement('span');
    activityLabel.className = 'ag-cs-subagent-activity-label';
    const activityDetail = doc.createElement('span');
    activityDetail.className = 'ag-cs-subagent-activity-detail';
    activityRow.appendChild(activityLabel);
    activityRow.appendChild(activityDetail);

    const bar = doc.createElement('div');
    bar.className = 'ag-cs-subagent-bar';
    const barFill = doc.createElement('div');
    barFill.className = 'ag-cs-subagent-bar-fill';
    bar.appendChild(barFill);
    const barMeta = doc.createElement('div');
    barMeta.className = 'ag-cs-subagent-bar-meta';
    const barCount = doc.createElement('span');
    barCount.className = 'ag-cs-subagent-bar-count';
    const barTitle = doc.createElement('span');
    barTitle.className = 'ag-cs-subagent-bar-title';
    barMeta.appendChild(barCount);
    barMeta.appendChild(barTitle);

    const meta = doc.createElement('div');
    meta.className = 'ag-cs-subagent-meta';
    const stepsEl = doc.createElement('span');
    stepsEl.className = 'ag-cs-subagent-steps';
    const elapsedEl = doc.createElement('span');
    elapsedEl.className = 'ag-cs-subagent-elapsed';
    const expireEl = doc.createElement('span');
    expireEl.className = 'ag-cs-subagent-expire';
    meta.appendChild(stepsEl);
    meta.appendChild(elapsedEl);
    meta.appendChild(expireEl);

    progress.appendChild(activityRow);
    progress.appendChild(bar);
    progress.appendChild(barMeta);
    progress.appendChild(meta);
    el.appendChild(top);
    el.appendChild(parentRow);
    el.appendChild(progress);

    const rec = {
      id,
      el,
      dot,
      title,
      kind,
      actions,
      pinBtn,
      dismissBtn,
      parentRow,
      scope,
      parentTitle,
      activityRow,
      activityLabel,
      activityDetail,
      bar,
      barFill,
      barMeta,
      barCount,
      barTitle,
      meta,
      stepsEl,
      elapsedEl,
      expireEl,
    };

    el.addEventListener('mouseenter', () => {
      pausedIds.add(id);
      const card = cardState && cardState.cards ? cardState.cards.get(id) : null;
      if (card) updateCardEl(rec, card, Date.now(), getCopy());
    });
    el.addEventListener('mouseleave', () => {
      pausedIds.delete(id);
      if (lastSummariesAvailable) reconcileAndRender(lastSummaries, lastActiveConversationId);
    });
    pinBtn.addEventListener('click', (ev) => {
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      const card = cardState && cardState.cards ? cardState.cards.get(id) : null;
      if (!card) return;
      card.pinned = !card.pinned;
      if (lastSummariesAvailable) reconcileAndRender(lastSummaries, lastActiveConversationId);
      else updateCardEl(rec, card, Date.now(), getCopy());
    });
    dismissBtn.addEventListener('click', (ev) => {
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      const card = cardState && cardState.cards ? cardState.cards.get(id) : null;
      if (!card) return;
      card.dismissed = true;
      if (lastSummariesAvailable) reconcileAndRender(lastSummaries, lastActiveConversationId);
      else {
        try { rec.el.remove(); } catch {}
        cardEls.delete(id);
        pausedIds.delete(id);
        if (cardEls.size === 0) unmountDock();
      }
    });
    parentRow.addEventListener('click', (ev) => {
      const card = cardState && cardState.cards ? cardState.cards.get(id) : null;
      if (!card || !card.parentConversationId) return;
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      jumpToParentConversation(card);
    });

    return rec;
  }

  function formatStepsLabel(lang, count) {
    const n = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
    if (lang === 'en') return n + ' ' + (n === 1 ? 'step' : 'steps');
    if (lang === 'ja') return n + ' ステップ';
    return '第 ' + n + ' 步';
  }

  function formatAutoHideLabel(lang, seconds) {
    const s = Math.max(0, Math.floor(Number(seconds) || 0));
    if (lang === 'en') return 'Auto-hide ' + s + 's';
    if (lang === 'ja') return '自動非表示 ' + s + 's';
    if (lang === 'zh-TW' || lang === 'yue') return '自動收起 ' + s + 's';
    return '自动收起 ' + s + 's';
  }

  function updateCardEl(rec, card, now, copy, lang, lingerMs) {
    if (!rec || !card || !rec.el) return;
    const copySafe = copy || getCopy();
    const langSafe = lang || getLangSafe();
    let linger = lingerMs;
    if (linger == null) linger = getLingerMs();
    const el = rec.el;
    const state = card.state || 'running';
    const active = isActiveCardState(state);

    el.setAttribute('data-state', state);
    if (card.pinned) el.classList.add('is-pinned');
    else el.classList.remove('is-pinned');
    rec.dot.setAttribute('data-state', state);
    rec.title.textContent = card.title || '';
    rec.title.title = card.title || '';
    rec.kind.textContent = card.kind === 'swarm' ? copySafe.swarmLabel : copySafe.subagentLabel;

    const pinned = Boolean(card.pinned);
    rec.pinBtn.textContent = pinned ? copySafe.unpin : copySafe.pin;
    rec.pinBtn.title = pinned ? copySafe.unpin : copySafe.pin;
    rec.pinBtn.setAttribute('aria-label', pinned ? copySafe.unpin : copySafe.pin);
    rec.pinBtn.setAttribute('aria-pressed', pinned ? 'true' : 'false');
    if (pinned) rec.pinBtn.classList.add('is-pinned');
    else rec.pinBtn.classList.remove('is-pinned');

    rec.dismissBtn.textContent = '×';
    rec.dismissBtn.title = copySafe.dismiss;
    rec.dismissBtn.setAttribute('aria-label', copySafe.dismiss);

    const isCurrent = Boolean(card.isCurrentConversation);
    rec.scope.textContent = isCurrent ? copySafe.currentConversation : copySafe.backgroundConversation;
    if (isCurrent) {
      rec.scope.classList.add('is-current');
      rec.scope.classList.remove('is-bg');
    } else {
      rec.scope.classList.remove('is-current');
      rec.scope.classList.add('is-bg');
    }
    const parentLabel = card.parentTitle || copySafe.untitledParent;
    rec.parentTitle.textContent = parentLabel;
    rec.parentTitle.title = parentLabel;
    if (card.parentConversationId) rec.parentRow.classList.add('is-clickable');
    else rec.parentRow.classList.remove('is-clickable');

    const progress = card.progress && typeof card.progress === 'object' ? card.progress : null;
    const activity = progress && progress.activity && typeof progress.activity === 'object' ? progress.activity : null;
    const focusText = progress && typeof progress.focusText === 'string' ? progress.focusText : '';
    let activityLabel = copySafe.states[state] || '';
    if (active && activity && activity.kind && copySafe.activity[activity.kind]) {
      activityLabel = copySafe.activity[activity.kind];
    }
    const detailText = active
      ? ((activity && activity.detail) || focusText || '')
      : (focusText || (activity && activity.detail) || '');
    rec.activityLabel.textContent = activityLabel;
    rec.activityLabel.title = activityLabel;
    rec.activityDetail.textContent = detailText;
    rec.activityDetail.title = detailText;

    const checklist = progress && progress.checklist && Number(progress.checklist.total) > 0
      ? progress.checklist
      : null;
    if (checklist) {
      const total = Number(checklist.total) || 0;
      const done = Math.max(0, Math.min(total, Number(checklist.done) || 0));
      const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0;
      const complete = total > 0 && done >= total;
      rec.bar.className = 'ag-cs-subagent-bar is-checklist' + (complete ? ' is-done' : '');
      rec.bar.setAttribute('data-mode', 'checklist');
      rec.bar.setAttribute('role', 'progressbar');
      rec.bar.setAttribute('aria-valuemin', '0');
      rec.bar.setAttribute('aria-valuemax', String(total));
      rec.bar.setAttribute('aria-valuenow', String(done));
      rec.barFill.className = 'ag-cs-subagent-bar-fill' + (complete ? ' is-done' : '');
      rec.barFill.style.width = pct + '%';
      rec.barCount.textContent = done + '/' + total;
      const currentTitle = typeof checklist.currentTitle === 'string' ? checklist.currentTitle : '';
      rec.barTitle.textContent = currentTitle;
      rec.barTitle.title = currentTitle;
      setHiddenFlag(rec.barMeta, false);
    } else {
      rec.bar.removeAttribute('data-mode');
      rec.bar.removeAttribute('aria-valuemin');
      rec.bar.removeAttribute('aria-valuemax');
      rec.bar.removeAttribute('aria-valuenow');
      if (active) {
        rec.bar.className = 'ag-cs-subagent-bar is-indeterminate';
        rec.barFill.className = 'ag-cs-subagent-bar-fill is-indeterminate';
        rec.barFill.style.width = '';
      } else {
        const stateClass = state === 'stopped' ? 'is-stopped' : state === 'error' ? 'is-error' : 'is-done';
        rec.bar.className = 'ag-cs-subagent-bar ' + stateClass;
        rec.barFill.className = 'ag-cs-subagent-bar-fill ' + stateClass;
        rec.barFill.style.width = '100%';
      }
      rec.barCount.textContent = '';
      rec.barTitle.textContent = '';
      rec.barTitle.title = '';
      setHiddenFlag(rec.barMeta, true);
    }

    const stepCount = Number.isFinite(Number(card.stepCount)) && Number(card.stepCount) > 0
      ? Math.floor(Number(card.stepCount))
      : 0;
    rec.stepsEl.textContent = formatStepsLabel(langSafe, stepCount);
    const startedAt = Number.isFinite(Number(card.startedAtMs))
      ? Number(card.startedAtMs)
      : (Number.isFinite(Number(card.createdAtMs)) ? Number(card.createdAtMs) : now);
    const completedAt = Number.isFinite(Number(card.completedAt)) ? Number(card.completedAt) : now;
    const elapsedMs = Math.max(0, (active ? now : completedAt) - startedAt);
    const core = getCore();
    rec.elapsedEl.textContent = core && typeof core.formatElapsedCompact === 'function'
      ? core.formatElapsedCompact(elapsedMs)
      : Math.floor(elapsedMs / 1000) + 's';

    let expireText = '';
    if (pinned) {
      expireText = copySafe.pinned;
    } else if (!active && Number.isFinite(Number(card.completedAt))) {
      const remaining = Math.max(0, Number(card.completedAt) + linger - now);
      expireText = formatAutoHideLabel(langSafe, Math.ceil(remaining / 1000));
    }
    rec.expireEl.textContent = expireText;
    rec.expireEl.title = expireText;
    setHiddenFlag(rec.expireEl, !expireText);
  }

  function renderCardList(cards, now, lingerMs) {
    if (!listEl) return;
    const copy = getCopy();
    const lang = getLangSafe();
    const seen = new Set();
    for (let i = 0; i < cards.length; i += 1) {
      const card = cards[i];
      if (!card || !card.id) continue;
      seen.add(card.id);
      let rec = cardEls.get(card.id);
      if (!rec) {
        rec = createCardRecord(card.id);
        cardEls.set(card.id, rec);
        listEl.appendChild(rec.el);
      }
      updateCardEl(rec, card, now, copy, lang, lingerMs);
    }
    for (const [id, rec] of Array.from(cardEls.entries())) {
      if (seen.has(id)) continue;
      try { rec.el.remove(); } catch {}
      cardEls.delete(id);
      pausedIds.delete(id);
    }
    let orderOk = listEl.children.length === cards.length;
    if (orderOk) {
      for (let i = 0; i < cards.length; i += 1) {
        const rec = cardEls.get(cards[i] && cards[i].id);
        if (!rec || listEl.children[i] !== rec.el) {
          orderOk = false;
          break;
        }
      }
    }
    if (!orderOk) {
      for (let i = 0; i < cards.length; i += 1) {
        const rec = cardEls.get(cards[i] && cards[i].id);
        if (rec && rec.el) listEl.appendChild(rec.el);
      }
    }
  }

  function renderDockHeader(cards, hiddenCount) {
    if (!dockEl) return;
    const copy = getCopy();
    const runningCount = countActiveCards(cards);
    if (pulseEl) {
      if (runningCount > 0) pulseEl.classList.add('is-active');
      else pulseEl.classList.remove('is-active');
    }
    if (titleEl) titleEl.textContent = copy.title;
    if (countEl) {
      countEl.textContent = runningCount > 0
        ? runningCount + ' ' + copy.states.running
        : String(cards.length);
    }
    if (hiddenEl) {
      const hiddenText = hiddenCount > 0 ? '+' + hiddenCount : '';
      hiddenEl.textContent = hiddenText;
      hiddenEl.title = hiddenText;
      setHiddenFlag(hiddenEl, hiddenCount <= 0);
    }
    dockEl.setAttribute('data-running', String(runningCount));
    dockEl.setAttribute('data-count', String(cards.length));
    dockEl.setAttribute('aria-label', copy.title + (runningCount > 0 ? ' · ' + runningCount + ' ' + copy.states.running : ''));
  }

  function applyCollapsedState() {
    if (!dockEl || !listEl) return;
    const copy = getCopy();
    if (collapsed) dockEl.classList.add('is-collapsed');
    else dockEl.classList.remove('is-collapsed');
    dockEl.setAttribute('data-collapsed', collapsed ? '1' : '0');
    setHiddenFlag(listEl, collapsed);
    if (listEl.style) listEl.style.display = collapsed ? 'none' : '';
    if (toggleBtn) {
      const label = collapsed ? copy.expand : copy.collapse;
      toggleBtn.textContent = label;
      toggleBtn.title = label;
      toggleBtn.setAttribute('aria-label', label);
      toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    }
  }

  function onToggleCollapsed(ev) {
    if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
    if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
    collapsed = !collapsed;
    applyCollapsedState();
    positionSubagentDock();
  }

  function ensureDockDom() {
    if (dockEl && dockEl.isConnected !== false) return dockEl;
    if (dockEl) {
      try { dockEl.remove(); } catch {}
      dockEl = null;
    }
    if (!document || !document.body) return null;
    const doc = document;
    const dock = doc.createElement('div');
    dock.className = 'ag-cs-subagent-dock';
    dock.setAttribute('data-ag-cs-subagent-dock', '1');
    dock.setAttribute('role', 'region');

    const head = doc.createElement('div');
    head.className = 'ag-cs-subagent-dock-head';
    const headMain = doc.createElement('div');
    headMain.className = 'ag-cs-subagent-dock-head-main';
    const pulse = doc.createElement('span');
    pulse.className = 'ag-cs-subagent-pulse';
    const title = doc.createElement('span');
    title.className = 'ag-cs-subagent-dock-title';
    const count = doc.createElement('span');
    count.className = 'ag-cs-subagent-dock-count';
    const hidden = doc.createElement('span');
    hidden.className = 'ag-cs-subagent-dock-hidden';
    headMain.appendChild(pulse);
    headMain.appendChild(title);
    headMain.appendChild(count);
    headMain.appendChild(hidden);
    const toggle = doc.createElement('button');
    toggle.type = 'button';
    toggle.className = 'ag-cs-subagent-dock-toggle';
    toggle.addEventListener('click', onToggleCollapsed);
    head.appendChild(headMain);
    head.appendChild(toggle);

    const list = doc.createElement('div');
    list.className = 'ag-cs-subagent-list';

    dock.appendChild(head);
    dock.appendChild(list);
    doc.body.appendChild(dock);

    dockEl = dock;
    headEl = head;
    listEl = list;
    pulseEl = pulse;
    titleEl = title;
    countEl = count;
    hiddenEl = hidden;
    toggleBtn = toggle;
    cardEls = new Map();
    mounted = true;
    attachResizeListener();
    return dock;
  }

  function unmountDock() {
    stopTickTimer();
    detachResizeListener();
    if (dockEl) {
      try { dockEl.remove(); } catch {}
    }
    dockEl = null;
    headEl = null;
    listEl = null;
    pulseEl = null;
    titleEl = null;
    countEl = null;
    hiddenEl = null;
    toggleBtn = null;
    cardEls = new Map();
    mounted = false;
  }

  function attachResizeListener() {
    if (resizeAttached) return;
    try {
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        resizeHandler = () => {
          if (mounted && dockEl) positionSubagentDock();
        };
        window.addEventListener('resize', resizeHandler);
        resizeAttached = true;
      }
    } catch {}
  }

  function detachResizeListener() {
    if (!resizeAttached) return;
    try {
      if (resizeHandler && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', resizeHandler);
      }
    } catch {}
    resizeHandler = null;
    resizeAttached = false;
  }

  function startTickTimer() {
    if (tickTimer != null) return;
    tickTimer = setTimer(onTick, TICK_INTERVAL_MS);
  }

  function stopTickTimer() {
    if (tickTimer == null) return;
    clearTimer(tickTimer);
    tickTimer = null;
  }

  function onTick() {
    tickTimer = null;
    if (runtime.destroyed || runtime.cfg && runtime.cfg.subagentCards === false || !document || !document.body) {
      teardownSubagentCards();
      return;
    }
    try {
      syncSubagentCards();
    } catch {}
    if (mounted && currentVisibleCards.length > 0 && tickTimer == null) startTickTimer();
  }

  function extractStepsFromState(state) {
    if (!state || typeof state !== 'object') return null;
    if (Array.isArray(state.trajectorySlice && state.trajectorySlice.stepsInSlice)) {
      return state.trajectorySlice.stepsInSlice;
    }
    if (Array.isArray(state.steps)) return state.steps;
    if (Array.isArray(state.trajectory && state.trajectory.steps)) return state.trajectory.steps;
    return null;
  }

  function tryReadProviderSteps(id) {
    if (typeof runtime.findCascadeAgentStateProvider !== 'function') return null;
    let provider = null;
    try {
      provider = runtime.findCascadeAgentStateProvider(id, null, { fastOnly: true });
    } catch {
      provider = null;
    }
    if (!provider || typeof provider.getState !== 'function') return null;
    try {
      return extractStepsFromState(provider.getState());
    } catch {
      return null;
    }
  }

  function extractStepsFromResponse(res) {
    if (!res || typeof res !== 'object') return null;
    if (Array.isArray(res.steps)) return res.steps;
    if (res.data && Array.isArray(res.data.steps)) return res.data.steps;
    if (res.response && Array.isArray(res.response.steps)) return res.response.steps;
    if (res.trajectory && Array.isArray(res.trajectory.steps)) return res.trajectory.steps;
    if (res.trajectorySlice && Array.isArray(res.trajectorySlice.stepsInSlice)) {
      return res.trajectorySlice.stepsInSlice;
    }
    return null;
  }

  function canUseSameOriginRpc() {
    if (typeof fetch !== 'function') return false;
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return false;
    } catch {
      return false;
    }
    let host = '';
    try {
      const loc = typeof location !== 'undefined' ? location : globalThis.location;
      host = String(loc && loc.hostname || '').toLowerCase();
    } catch {}
    if (host !== 'localhost' && host !== '127.0.0.1') return false;
    try {
      return Boolean(localStorage.getItem('agy_session_csrf_token'));
    } catch {
      return false;
    }
  }

  function withTimeout(promise, ms) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimer(() => {
        if (settled) return;
        settled = true;
        resolve(null);
      }, ms);
      Promise.resolve(promise).then(
        (value) => {
          if (settled) return;
          settled = true;
          clearTimer(timer);
          resolve(value);
        },
        (err) => {
          if (settled) return;
          settled = true;
          clearTimer(timer);
          reject(err);
        }
      );
    });
  }

  async function fetchStepsViaSameOriginRpc(id, stepOffset) {
    if (!canUseSameOriginRpc()) return null;
    let csrf = '';
    try {
      csrf = String(localStorage.getItem('agy_session_csrf_token') || '').trim();
    } catch {}
    if (!csrf) return null;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl
      ? setTimer(() => {
          try { ctrl.abort(); } catch {}
        }, PROGRESS_TIMEOUT_MS)
      : null;
    try {
      const res = await fetch('/exa.language_server_pb.LanguageServerService/GetCascadeTrajectorySteps', {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': csrf,
          'x-codeium-csrf-token': csrf,
        },
        body: JSON.stringify({ cascadeId: id, stepOffset }),
        signal: ctrl ? ctrl.signal : undefined,
      });
      if (!res || !res.ok) return null;
      const data = await res.json();
      return extractStepsFromResponse(data);
    } catch {
      return null;
    } finally {
      if (timer != null) clearTimer(timer);
    }
  }

  async function fetchStepsForCard(id, stepCount) {
    const offset = Math.max(0, (Number(stepCount) || 0) - 16);
    const hooks = safeEnsureHooks();
    const svc = hooks && hooks.svc;
    if (svc && typeof svc.getCascadeTrajectorySteps === 'function') {
      try {
        const res = await withTimeout(
          Promise.resolve().then(() => svc.getCascadeTrajectorySteps({ cascadeId: id, stepOffset: offset })),
          PROGRESS_TIMEOUT_MS
        );
        const steps = extractStepsFromResponse(res);
        if (Array.isArray(steps)) return steps;
      } catch {}
    }
    return fetchStepsViaSameOriginRpc(id, offset);
  }

  function shouldSkipProgressFetch(id, versionKey, now) {
    const rec = progressFetchState.get(id);
    if (!rec) return false;
    if (rec.versionKey !== versionKey) return false;
    return now - rec.lastAtMs < PROGRESS_MIN_INTERVAL_MS;
  }

  function applyProgressToCard(id, steps, versionKey, now) {
    const core = getCore();
    const card = cardState && cardState.cards ? cardState.cards.get(id) : null;
    if (!card || !core || typeof core.extractSubagentProgressFromSteps !== 'function') return;
    let progress = null;
    try {
      progress = core.extractSubagentProgressFromSteps(steps);
    } catch {
      return;
    }
    card.progress = progress;
    card.progressVersion = (Number(card.progressVersion) || 0) + 1;
    progressFetchState.set(id, { versionKey, lastAtMs: now });
    const rec = cardEls.get(id);
    if (rec) updateCardEl(rec, card, Date.now(), getCopy());
  }

  function enqueueProgressJob(id, versionKey, stepCount, now) {
    if (inFlightProgress.has(id)) return;
    for (let i = 0; i < pendingProgressJobs.length; i += 1) {
      if (pendingProgressJobs[i].id === id) {
        pendingProgressJobs[i].versionKey = versionKey;
        pendingProgressJobs[i].stepCount = stepCount;
        return;
      }
    }
    pendingProgressJobs.push({ id, versionKey, stepCount, requestedAt: now, gen: lifecycleGen });
    pumpProgressQueue();
  }

  function pumpProgressQueue() {
    while (activeProgressRequests < PROGRESS_MAX_CONCURRENT && pendingProgressJobs.length > 0) {
      const job = pendingProgressJobs.shift();
      const card = cardState && cardState.cards ? cardState.cards.get(job.id) : null;
      if (!card || !isActiveCardState(card.state)) continue;
      if (inFlightProgress.has(job.id)) continue;
      const gen = job.gen;
      activeProgressRequests += 1;
      inFlightProgress.set(job.id, job.versionKey);
      Promise.resolve()
        .then(() => fetchStepsForCard(job.id, job.stepCount))
        .then((steps) => {
          if (gen !== lifecycleGen || runtime.destroyed) return;
          if (!Array.isArray(steps)) return;
          const latest = cardState && cardState.cards ? cardState.cards.get(job.id) : null;
          if (!latest) return;
          applyProgressToCard(job.id, steps, job.versionKey, Date.now());
        })
        .catch(() => {})
        .finally(() => {
          if (gen !== lifecycleGen) return;
          activeProgressRequests = Math.max(0, activeProgressRequests - 1);
          inFlightProgress.delete(job.id);
          pumpProgressQueue();
        });
    }
  }

  function scheduleProgressFetches(cards, now) {
    for (let i = 0; i < cards.length; i += 1) {
      const card = cards[i];
      if (!card || !card.id || !isActiveCardState(card.state)) continue;
      const versionKey = (Number(card.stepCount) || 0) + ':' + (Number(card.updatedAtMs) || 0);
      if (shouldSkipProgressFetch(card.id, versionKey, now)) continue;
      const providerSteps = tryReadProviderSteps(card.id);
      if (Array.isArray(providerSteps)) {
        applyProgressToCard(card.id, providerSteps, versionKey, now);
        continue;
      }
      enqueueProgressJob(card.id, versionKey, card.stepCount, now);
    }
  }

  function propHasConversationId(value, targetId, depth) {
    if (!value || typeof value !== 'object' || depth > 2) return false;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        if (propHasConversationId(value[i], targetId, depth + 1)) return true;
      }
      return false;
    }
    const directKeys = ['cascadeId', 'conversationId', 'convoId', 'id'];
    for (let i = 0; i < directKeys.length; i += 1) {
      const v = value[directKeys[i]];
      if (typeof v === 'string' && sameId(v, targetId)) return true;
    }
    const nestedKeys = ['conversation', 'item', 'row', 'data', 'value', 'convo', 'summary'];
    for (let i = 0; i < nestedKeys.length; i += 1) {
      const v = value[nestedKeys[i]];
      if (v && typeof v === 'object' && propHasConversationId(v, targetId, depth + 1)) return true;
    }
    return false;
  }

  function fiberRowMatches(row, targetId) {
    try {
      const keys = Object.keys(row).filter((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactProps$'));
      for (let k = 0; k < keys.length; k += 1) {
        const key = keys[k];
        const entry = row[key];
        if (!entry || typeof entry !== 'object') continue;
        if (key.startsWith('__reactProps$')) {
          if (propHasConversationId(entry, targetId, 0)) return true;
          continue;
        }
        let fiber = entry.current || entry;
        for (let depth = 0; fiber && depth < 12; depth += 1, fiber = fiber.return) {
          if (propHasConversationId(fiber.memoizedProps, targetId, 0)) return true;
        }
      }
    } catch {}
    return false;
  }

  function readRowCascadeId(row) {
    try {
      const raw = row.getAttribute('data-cascade-id') ||
        row.getAttribute('data-conversation-id') ||
        (row.dataset && row.dataset.cascadeId) ||
        '';
      return normalizeId(raw);
    } catch {
      return '';
    }
  }

  function jumpToParentConversation(card) {
    const targetId = String(card && card.parentConversationId || '').trim();
    if (!targetId) return false;
    try {
      const rows = Array.from(document.querySelectorAll('[data-testid="conversation-row-sidebar"]'));
      let match = null;
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        const cid = readRowCascadeId(row);
        if (cid && sameId(cid, targetId)) {
          match = row;
          break;
        }
        if (fiberRowMatches(row, targetId)) {
          match = row;
          break;
        }
      }
      if (!match && card.parentTitle) {
        const title = String(card.parentTitle).trim();
        if (title) {
          for (let i = 0; i < rows.length; i += 1) {
            const text = String(rows[i] && rows[i].textContent || '').trim();
            if (text && text.includes(title)) {
              match = rows[i];
              break;
            }
          }
        }
      }
      if (match && typeof match.click === 'function') {
        match.click();
        return true;
      }
    } catch {}
    return false;
  }

  function isElementVisible(el, rect) {
    if (!el || !rect) return false;
    const width = Number(rect.width);
    const height = Number(rect.height);
    if (!(width > 0) || !(height > 0)) return false;
    if (el.hidden === true) return false;
    try {
      if (el.getAttribute && el.getAttribute('hidden') != null) return false;
      if (el.getAttribute && el.getAttribute('data-ag-cs-dock-hidden') === '1') return false;
      if (el.getAttribute && el.getAttribute('data-visible') === 'false') return false;
      if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return false;
      if (el.style && (el.style.display === 'none' || el.style.visibility === 'hidden')) return false;
      if (typeof getComputedStyle === 'function') {
        const cs = getComputedStyle(el);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
      }
    } catch {}
    return true;
  }

  function getRectSafe(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return null;
    try {
      const rect = el.getBoundingClientRect();
      if (!rect || typeof rect !== 'object') return null;
      const width = Number(rect.width);
      const height = Number(rect.height);
      const left = Number(rect.left);
      if (!Number.isFinite(width) || !Number.isFinite(height) || !Number.isFinite(left)) return null;
      const rightRaw = Number(rect.right);
      const right = Number.isFinite(rightRaw) ? rightRaw : left + width;
      return {
        left,
        top: Number(rect.top) || 0,
        width,
        height,
        right,
        bottom: Number(rect.bottom) || (Number(rect.top) || 0) + height,
      };
    } catch {
      return null;
    }
  }

  function positionSubagentDock() {
    const vw = Number(window && window.innerWidth) || 1280;
    const vh = Number(window && window.innerHeight) || 800;
    let minBoundary = Infinity;

    try {
      for (let s = 0; s < RIGHT_PANE_SELECTORS.length; s += 1) {
        const nodes = document.querySelectorAll(RIGHT_PANE_SELECTORS[s]);
        for (let i = 0; i < nodes.length; i += 1) {
          const node = nodes[i];
          const rect = getRectSafe(node);
          if (!isElementVisible(node, rect)) continue;
          const center = rect.left + rect.width / 2;
          if (center <= vw / 2) continue;
          if (rect.left < minBoundary) minBoundary = rect.left;
        }
      }
    } catch {}

    try {
      const convs = document.querySelectorAll('[data-testid="conversation-view"]');
      for (let i = 0; i < convs.length; i += 1) {
        const conv = convs[i];
        if (!conv || conv.closest?.('[data-testid="subagent-tab-conversation"], [data-testid="side-panel-v2"]')) continue;
        const rect = getRectSafe(conv);
        if (!isElementVisible(conv, rect)) continue;
        if (rect.right > vw * 0.5 && rect.right <= vw + 1 && rect.right < minBoundary) {
          minBoundary = rect.right;
        }
      }
    } catch {}

    let rightOffset = 16;
    if (Number.isFinite(minBoundary)) {
      rightOffset = Math.max(16, Math.round(vw - minBoundary) + 12);
    }
    const dockWidth = collapsed ? 208 : 276;
    rightOffset = Math.min(rightOffset, Math.max(16, vw - dockWidth - 16));
    const top = DOCK_TOP_PX;
    const maxHeight = Math.max(DOCK_MIN_MAX_HEIGHT_PX, Math.round(vh - DOCK_BOTTOM_RESERVED_PX));

    if (dockEl) {
      dockEl.style.top = top + 'px';
      dockEl.style.right = rightOffset + 'px';
      dockEl.style.maxHeight = maxHeight + 'px';
    }
    return { rightOffset, top, maxHeight };
  }

  function reconcileAndRender(summaries, activeConversationId) {
    const core = getCore();
    if (!core || typeof core.reconcileSubagentCards !== 'function') return;
    const now = Date.now();
    const lingerMs = getLingerMs();
    const maxVisible = getMaxVisible();
    let result;
    try {
      result = core.reconcileSubagentCards(cardState, summaries || {}, {
        now,
        activeConversationId: activeConversationId || '',
        lingerMs,
        maxVisible,
        pausedIds,
      });
    } catch {
      return;
    }
    if (!result || typeof result !== 'object') return;
    cardState = result.state;
    currentVisibleCards = Array.isArray(result.visibleCards) ? result.visibleCards : [];
    currentTotalVisible = Number.isFinite(Number(result.totalVisible))
      ? Number(result.totalVisible)
      : currentVisibleCards.length;
    currentHiddenCount = Number.isFinite(Number(result.hiddenCount)) ? Number(result.hiddenCount) : 0;

    if (cardState && cardState.cards instanceof Map) {
      for (const id of Array.from(pausedIds)) {
        if (!cardState.cards.has(id)) pausedIds.delete(id);
      }
      for (const id of Array.from(progressFetchState.keys())) {
        if (!cardState.cards.has(id)) progressFetchState.delete(id);
      }
    }

    if (currentVisibleCards.length === 0) {
      unmountDock();
      return;
    }
    ensureDockDom();
    if (!dockEl) return;
    renderDockHeader(currentVisibleCards, currentHiddenCount);
    renderCardList(currentVisibleCards, now, lingerMs);
    applyCollapsedState();
    positionSubagentDock();
    startTickTimer();
    scheduleProgressFetches(currentVisibleCards, now);
  }

  function syncSubagentCards() {
    if (
      runtime.destroyed ||
      (runtime.cfg && runtime.cfg.subagentCards === false) ||
      typeof document === 'undefined' ||
      !document ||
      !document.body
    ) {
      teardownSubagentCards();
      return;
    }
    const source = collectSource();
    if (source.available) {
      lastSummaries = source.summaries;
      lastActiveConversationId = source.activeConversationId || '';
      lastSummariesAvailable = true;
    }
    if (!lastSummariesAvailable) return;
    reconcileAndRender(lastSummaries, lastActiveConversationId);
  }

  function teardownSubagentCards() {
    lifecycleGen += 1;
    unmountDock();
    try {
      if (typeof document !== 'undefined' && document && typeof document.querySelectorAll === 'function') {
        const strays = document.querySelectorAll('[data-ag-cs-subagent-dock="1"]');
        for (let i = 0; i < strays.length; i += 1) {
          try { strays[i].remove(); } catch {}
        }
      }
    } catch {}
    cardState = null;
    currentVisibleCards = [];
    currentTotalVisible = 0;
    currentHiddenCount = 0;
    lastSummaries = null;
    lastActiveConversationId = '';
    lastSummariesAvailable = false;
    collapsed = false;
    mounted = false;
    pausedIds.clear();
    progressFetchState.clear();
    inFlightProgress.clear();
    pendingProgressJobs = [];
    activeProgressRequests = 0;
    headEl = null;
  }

  function getSubagentCardsState() {
    const connected = Boolean(dockEl && dockEl.isConnected !== false);
    return {
      mounted: Boolean(mounted && connected),
      collapsed: Boolean(collapsed),
      count: currentVisibleCards.length,
      runningCount: countActiveCards(currentVisibleCards),
    };
  }

  return {
    syncSubagentCards,
    positionSubagentDock,
    teardownSubagentCards,
    getSubagentCardsState,
  };
});
