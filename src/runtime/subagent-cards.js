(function (factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else (globalThis.__agCsRuntimeParts ||= []).push(factory);
})(function createSubagentCards(runtime) {
  const FALLBACK_LINGER_MS = 15000;
  const FALLBACK_MAX_VISIBLE = 6;
  const SUBAGENTS_SIDECAR_ID = 'agy-claude-studio/subagents';
  const SUBAGENTS_IFRAME_SELECTORS = [
    'iframe[src*="agy-claude-studio--subagents"]',
    '[data-testid="sidecar-iframe-slot"][data-sidecar-id="agy-claude-studio/subagents"] > iframe',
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
  let cardState = null;
  let autoOpenedIds = new Set();
  let pendingFocusSubagentId = '';
  let lastFocusedId = '';
  let lastReconcile = { count: 0, runningCount: 0, totalCount: 0 };
  let lastActivity = { runningCount: 0, totalCount: 0 };
  let lastActivitySig = '';
  let lastConversationId = '';
  let seenCliConversations = new Set();
  let cliRunningCount = 0;
  let cliTotalCount = 0;
  let nativeSigPart = '';
  let cliSigPart = '';
  let messageAttached = false;
  const iframeBridges = new Map();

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

  function normalizeId(value) {
    const core = getCore();
    if (core && typeof core.normalizeCascadeId === 'function') return core.normalizeCascadeId(value);
    try {
      if (typeof runtime.normalizeCascadeId === 'function') return runtime.normalizeCascadeId(value);
    } catch {}
    return String(value == null ? '' : value).trim();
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
        const id = runtime.foregroundConversationId();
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

  function focusConversation(conversationId, parentTitle) {
    if (runtime.destroyed) return { ok: false };
    const targetId = String(conversationId == null ? '' : conversationId).trim();
    if (!targetId) return { ok: false };
    if (typeof document === 'undefined' || !document || typeof document.querySelectorAll !== 'function') {
      return { ok: false };
    }
    const title = String(parentTitle == null ? '' : parentTitle).trim();
    try {
      const rows = Array.from(document.querySelectorAll('[data-testid="conversation-row-sidebar"]'));
      let match = null;
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        if (!row) continue;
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
      if (!match && title) {
        for (let i = 0; i < rows.length; i += 1) {
          const text = String((rows[i] && rows[i].textContent) || '').trim();
          if (text && text === title) {
            match = rows[i];
            break;
          }
        }
        if (!match) {
          for (let i = 0; i < rows.length; i += 1) {
            const text = String((rows[i] && rows[i].textContent) || '').trim();
            if (text && text.includes(title)) {
              match = rows[i];
              break;
            }
          }
        }
      }
      if (match && typeof match.click === 'function') {
        match.click();
        lastFocusedId = targetId;
        return { ok: true };
      }
    } catch {}
    return { ok: false };
  }

  function resolveSubagentsIframeTargetOrigin(iframe, slot) {
    const sidecarId = slot?.getAttribute?.('data-sidecar-id') || '';
    if (sidecarId && sidecarId !== SUBAGENTS_SIDECAR_ID) return null;
    const iframeUrl = iframe?.getAttribute?.('src') || iframe?.src || '';
    const slotUrl = slot?.getAttribute?.('data-sidecar-url') || '';
    const rawUrl = iframeUrl || slotUrl;
    if (!rawUrl) return null;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.username || parsed.password) return null;
      if (iframeUrl && slotUrl) {
        const parsedSlot = new URL(slotUrl);
        if (parsed.protocol !== parsedSlot.protocol) return null;
        if (
          parsed.origin && parsed.origin !== 'null' &&
          parsedSlot.origin && parsedSlot.origin !== 'null' &&
          parsed.origin !== parsedSlot.origin
        ) {
          return null;
        }
        if (parsed.protocol === 'plugin:' && parsed.hostname !== parsedSlot.hostname) return null;
      }
      const isHttp = /^https?:$/i.test(parsed.protocol);
      const isLoopback = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname);
      const pluginHostMatches = /^agy-claude-studio--subagents(?:$|-)/i.test(parsed.hostname || '');
      const pathMatches = /^\/agy-claude-studio--subagents(?:\/|$)/i.test(parsed.pathname || '');
      if (isHttp && parsed.origin && parsed.origin !== 'null') {
        if (pluginHostMatches || (isLoopback && (sidecarId === SUBAGENTS_SIDECAR_ID || pathMatches))) {
          return parsed.origin;
        }
        try {
          if (
            typeof location !== 'undefined' && location &&
            location.origin && location.origin !== 'null' && parsed.origin === location.origin
          ) {
            return parsed.origin;
          }
        } catch {}
        return null;
      }
      if (parsed.protocol === 'plugin:' && pluginHostMatches) {
        return 'plugin://' + parsed.hostname;
      }
    } catch {}
    return null;
  }

  function isSubagentsIframeVisible(iframe) {
    try {
      if (iframe && typeof iframe.getBoundingClientRect === 'function') {
        const rect = iframe.getBoundingClientRect();
        const width = Number(rect && rect.width);
        const height = Number(rect && rect.height);
        if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)) return false;
      }
      if (typeof getComputedStyle === 'function') {
        const style = getComputedStyle(iframe);
        if (style && style.visibility === 'hidden') return false;
      }
    } catch {}
    return true;
  }

  function findAllSubagentsIframes() {
    if (typeof document === 'undefined' || !document || typeof document.querySelectorAll !== 'function') return [];
    const candidates = [];
    const seen = new Set();
    const push = (iframe) => {
      if (!iframe || seen.has(iframe)) return;
      seen.add(iframe);
      candidates.push(iframe);
    };
    for (let i = 0; i < SUBAGENTS_IFRAME_SELECTORS.length; i += 1) {
      try {
        const nodes = document.querySelectorAll(SUBAGENTS_IFRAME_SELECTORS[i]);
        for (let j = 0; j < nodes.length; j += 1) {
          const node = nodes[j];
          if (!node || node.tagName !== 'IFRAME') continue;
          if (i === 1) {
            const slot = node.closest?.('[data-testid="sidecar-iframe-slot"]');
            if (!slot || slot.getAttribute?.('data-sidecar-id') !== SUBAGENTS_SIDECAR_ID) continue;
          }
          push(node);
        }
      } catch {}
    }
    if (!candidates.length) {
      try {
        const nodes = document.querySelectorAll('iframe');
        for (let i = 0; i < nodes.length; i += 1) {
          const iframe = nodes[i];
          const src = iframe?.getAttribute?.('src') || iframe?.src || '';
          if (/agy-claude-studio--subagents/i.test(src)) push(iframe);
        }
      } catch {}
    }
    const entries = [];
    for (let i = 0; i < candidates.length; i += 1) {
      const iframe = candidates[i];
      if (iframe?.isConnected === false) continue;
      const slot = iframe?.closest?.('[data-testid="sidecar-iframe-slot"]') || null;
      const sidecarId = slot?.getAttribute?.('data-sidecar-id') || '';
      if (sidecarId && sidecarId !== SUBAGENTS_SIDECAR_ID) continue;
      const origin = resolveSubagentsIframeTargetOrigin(iframe, slot);
      if (!origin) continue;
      const win = iframe?.contentWindow;
      if (!win || typeof win.postMessage !== 'function') continue;
      entries.push({ iframe, slot, origin, win, visible: isSubagentsIframeVisible(iframe) });
    }
    entries.sort((a, b) => Number(b.visible) - Number(a.visible));
    return entries;
  }

  function postToSubagentsFrame(info, payload) {
    if (!info || !info.win || typeof info.win.postMessage !== 'function' || !info.origin || info.origin === '*') {
      return false;
    }
    try {
      info.win.postMessage(payload, info.origin);
      return true;
    } catch {
      return false;
    }
  }

  function computeThemeSnapshot() {
    let theme = 'light';
    try {
      if (typeof runtime.isDarkTheme === 'function') theme = runtime.isDarkTheme() ? 'dark' : 'light';
    } catch {}
    let palette = 'host';
    try {
      if (typeof runtime.getEffectivePalette === 'function') palette = runtime.getEffectivePalette() || 'host';
    } catch {}
    const followSystem = Boolean(runtime.cfg && runtime.cfg.paletteFollowSystem === true);
    return {
      payload: { type: 'ag-cs:host-theme', theme, palette, followSystem },
      sig: theme + '|' + palette + '|' + (followSystem ? '1' : '0'),
    };
  }

  function getBridgeState(iframe) {
    if (!iframe) return null;
    let state = iframeBridges.get(iframe);
    if (!state) {
      state = {
        iframe,
        loadHandler: null,
        themeSig: '',
        conversationKey: null,
        activitySig: '',
      };
      iframeBridges.set(iframe, state);
    }
    return state;
  }

  function postTheme(info, { force = false } = {}) {
    if (!info) return false;
    const state = getBridgeState(info.iframe);
    if (!state) return false;
    const snap = computeThemeSnapshot();
    if (!force && state.themeSig === snap.sig) return false;
    if (!postToSubagentsFrame(info, snap.payload)) return false;
    state.themeSig = snap.sig;
    return true;
  }

  function postConversation(info, { force = false } = {}) {
    if (!info) return false;
    const state = getBridgeState(info.iframe);
    if (!state) return false;
    const cid = String(lastConversationId || '').trim();
    if (!force && state.conversationKey === cid) return false;
    if (!postToSubagentsFrame(info, { type: 'ag-cs:active-conversation', conversationId: cid })) return false;
    state.conversationKey = cid;
    return true;
  }

  function postActivity(info, { force = false } = {}) {
    if (!info) return false;
    const state = getBridgeState(info.iframe);
    if (!state) return false;
    if (!force && state.activitySig === lastActivitySig) return false;
    if (
      !postToSubagentsFrame(info, {
        type: 'ag-cs:subagent-activity',
        runningCount: lastActivity.runningCount,
        totalCount: lastActivity.totalCount,
      })
    ) {
      return false;
    }
    state.activitySig = lastActivitySig;
    return true;
  }

  function postPendingFocus(info) {
    const id = pendingFocusSubagentId;
    if (!id || !info) return false;
    if (!postToSubagentsFrame(info, { type: 'ag-cs:focus-subagent', subagentId: id })) return false;
    pendingFocusSubagentId = '';
    lastFocusedId = id;
    return true;
  }

  function detachIframeBridge(iframe) {
    const state = iframeBridges.get(iframe);
    if (!state) return;
    if (state.loadHandler && typeof iframe.removeEventListener === 'function') {
      try {
        iframe.removeEventListener('load', state.loadHandler);
      } catch {}
    }
    iframeBridges.delete(iframe);
  }

  function detachAllIframeBridges() {
    for (const iframe of Array.from(iframeBridges.keys())) {
      detachIframeBridge(iframe);
    }
    iframeBridges.clear();
  }

  function bindIframeBridge(iframe) {
    if (!iframe) return null;
    const state = getBridgeState(iframe);
    if (state.loadHandler || typeof iframe.addEventListener !== 'function') return state;
    const onLoad = () => {
      if (runtime.destroyed || iframeBridges.get(iframe) !== state) return;
      state.themeSig = '';
      state.conversationKey = null;
      state.activitySig = '';
      syncSubagentsBridge();
    };
    state.loadHandler = onLoad;
    try {
      iframe.addEventListener('load', onLoad);
    } catch {}
    return state;
  }

  function syncSubagentsBridge() {
    if (runtime.destroyed) {
      detachAllIframeBridges();
      return false;
    }
    ensureMessageListener();
    const infos = findAllSubagentsIframes();
    const activeIframes = new Set(infos.map((info) => info.iframe));
    for (const iframe of Array.from(iframeBridges.keys())) {
      if (!activeIframes.has(iframe) || iframe.isConnected === false) detachIframeBridge(iframe);
    }
    if (!infos.length) return false;
    for (let i = 0; i < infos.length; i += 1) {
      const info = infos[i];
      bindIframeBridge(info.iframe);
      postTheme(info);
      postConversation(info);
      postActivity(info);
    }
    if (pendingFocusSubagentId) postPendingFocus(infos[0]);
    return true;
  }

  function onWindowSubagentsMessage(ev) {
    if (runtime.destroyed || !ev || !ev.data || typeof ev.data !== 'object' || Array.isArray(ev.data)) return;
    const type = ev.data.type;
    if (type !== 'ag-cs:request-host-theme' && type !== 'ag-cs:request-active-conversation') return;
    if (!ev.source || ev.source === window) return;
    const infos = findAllSubagentsIframes();
    let info = null;
    for (let i = 0; i < infos.length; i += 1) {
      if (infos[i].win === ev.source) {
        info = infos[i];
        break;
      }
    }
    if (!info) return;
    const origin = String(ev.origin || '');
    if (origin && origin !== info.origin) {
      const opaquePluginOrigin = origin === 'null' && info.origin.startsWith('plugin://');
      if (!opaquePluginOrigin) return;
    }
    if (type === 'ag-cs:request-host-theme') {
      postTheme(info, { force: true });
      return;
    }
    const store = getHostStore();
    lastConversationId = resolveActiveConversationId(store, null, false);
    postConversation(info, { force: true });
  }

  function ensureMessageListener() {
    if (messageAttached) return;
    try {
      if (typeof window !== 'undefined' && window && typeof window.addEventListener === 'function') {
        window.addEventListener('message', onWindowSubagentsMessage);
        messageAttached = true;
      }
    } catch {}
  }

  function detachMessageListener() {
    if (!messageAttached) return;
    try {
      if (typeof window !== 'undefined' && window && typeof window.removeEventListener === 'function') {
        window.removeEventListener('message', onWindowSubagentsMessage);
      }
    } catch {}
    messageAttached = false;
  }

  function updateCombinedActivity() {
    const nativeRunning = Number(lastReconcile.runningCount) || 0;
    const nativeTotal = Number(lastReconcile.totalCount) || 0;
    lastActivity = {
      runningCount: nativeRunning + cliRunningCount,
      totalCount: nativeTotal + cliTotalCount,
    };
    lastActivitySig =
      lastActivity.runningCount + '|' + lastActivity.totalCount + '|' + nativeSigPart + '|' + cliSigPart;
  }

  function reconcileFromSource(source) {
    const core = getCore();
    if (!core || typeof core.reconcileSubagentCards !== 'function') return;
    const wasInitialized = Boolean(cardState && cardState.initialized);
    let result;
    try {
      result = core.reconcileSubagentCards(cardState, source.summaries || {}, {
        now: Date.now(),
        activeConversationId: source.activeConversationId || '',
        lingerMs: getLingerMs(),
        maxVisible: getMaxVisible(),
      });
    } catch {
      return;
    }
    if (!result || !result.state || typeof result.state !== 'object') return;
    cardState = result.state;
    const cards = cardState.cards instanceof Map ? cardState.cards : new Map();
    const visible = Array.isArray(result.visibleCards) ? result.visibleCards : [];

    const newlyActiveIds = [];
    if (!wasInitialized) {
      for (const id of cards.keys()) autoOpenedIds.add(id);
      const seen = cardState.seenFinishedIds;
      if (seen && typeof seen.forEach === 'function') {
        seen.forEach((id) => autoOpenedIds.add(id));
      }
    } else {
      for (const [id, card] of cards) {
        if (!card || autoOpenedIds.has(id)) continue;
        autoOpenedIds.add(id);
        if (isActiveCardState(card.state)) newlyActiveIds.push(id);
      }
    }

    const runningCount = countActiveCards(visible);
    lastReconcile = { count: visible.length, runningCount, totalCount: cards.size };
    const parts = [];
    for (const [id, card] of cards) {
      if (!card) continue;
      parts.push(id + ':' + (card.state || '') + ':' + (Number(card.stepCount) || 0));
    }
    parts.sort();
    nativeSigPart = parts.join(',');
    updateCombinedActivity();

    if (newlyActiveIds.length > 0) {
      pendingFocusSubagentId = newlyActiveIds[newlyActiveIds.length - 1];
      try {
        if (typeof runtime.openSubagentsPane === 'function') {
          runtime.openSubagentsPane({ forceSwitch: true });
        }
      } catch {}
    }
  }

  function onActiveTrajectoryPayload(cascadeId, payload) {
    if (runtime.destroyed || (runtime.cfg && runtime.cfg.subagentCards === false)) return;
    const cid = normalizeId(cascadeId);
    if (!cid || !payload || typeof payload !== 'object') return;
    const core = getCore();
    if (!core || typeof core.extractCliAgentsFromSteps !== 'function') return;
    let steps = null;
    let baseOffset = 0;
    if (payload.trajectory && Array.isArray(payload.trajectory.steps)) {
      steps = payload.trajectory.steps;
      baseOffset = 0;
    } else if (Array.isArray(payload.steps)) {
      steps = payload.steps;
      baseOffset = Number(payload.stepOffset) || 0;
    } else if (payload.trajectorySlice && Array.isArray(payload.trajectorySlice.stepsInSlice)) {
      steps = payload.trajectorySlice.stepsInSlice;
      baseOffset = Number(payload.trajectorySlice.startStepIndex) || 0;
    }
    if (!steps) return;
    const tailStart = Math.max(0, steps.length - 30);
    const tailOffset = baseOffset + tailStart;
    const tailSteps = steps.slice(tailStart);
    let entries = [];
    try {
      entries = core.extractCliAgentsFromSteps(tailSteps, {
        stepOffset: tailOffset,
        parentConversationId: cid,
        isCurrentConversation: true,
        now: Date.now(),
      }) || [];
    } catch {
      entries = [];
    }

    const newlyActiveIds = [];
    if (!seenCliConversations.has(cid)) {
      seenCliConversations.add(cid);
      for (const entry of entries) {
        if (entry && entry.id) autoOpenedIds.add(entry.id);
      }
    } else {
      for (const entry of entries) {
        if (!entry || !entry.id) continue;
        if (!autoOpenedIds.has(entry.id)) {
          autoOpenedIds.add(entry.id);
          if (isActiveCardState(entry.state)) newlyActiveIds.push(entry.id);
        }
      }
    }

    cliRunningCount = countActiveCards(entries);
    cliTotalCount = entries.length;
    const parts = [];
    for (const entry of entries) {
      if (!entry) continue;
      parts.push(entry.id + ':' + (entry.state || '') + ':' + (Number(entry.stepIndex) || 0));
    }
    parts.sort();
    cliSigPart = 'cli:' + cliRunningCount + '|' + cliTotalCount + '|' + parts.join(',');
    updateCombinedActivity();

    if (newlyActiveIds.length > 0) {
      pendingFocusSubagentId = newlyActiveIds[newlyActiveIds.length - 1];
      try {
        if (typeof runtime.openSubagentsPane === 'function') {
          runtime.openSubagentsPane({ forceSwitch: true });
        }
      } catch {}
    }
    syncSubagentsBridge();
  }

  function getCustomSubagentsIconUri() {
    try {
      const uri =
        typeof globalThis !== 'undefined' && typeof globalThis.__agCsSubagentsIconUri === 'string'
          ? globalThis.__agCsSubagentsIconUri
          : '';
      return /^data:image\//i.test(uri) ? uri : '';
    } catch {
      return '';
    }
  }

  function syncSubagentsTabIcon() {
    const iconUri = getCustomSubagentsIconUri();
    if (!iconUri) return;
    if (typeof document === 'undefined' || !document || typeof document.querySelectorAll !== 'function') return;
    let imgs;
    try {
      imgs = document.querySelectorAll('button[data-tab-id="sidecar__agy-claude-studio/subagents__/"] img');
    } catch {
      return;
    }
    for (let i = 0; i < imgs.length; i += 1) {
      const img = imgs[i];
      if (!img) continue;
      try {
        const current = img.getAttribute('src') || img.src || '';
        if (current === iconUri) continue;
        if (!img.hasAttribute('data-ag-cs-orig-src')) {
          img.setAttribute('data-ag-cs-orig-src', current);
        }
        img.setAttribute('data-ag-cs-subagents-icon', '1');
        img.src = iconUri;
      } catch {}
    }
  }

  function restoreSubagentsTabIcons() {
    if (typeof document === 'undefined' || !document || typeof document.querySelectorAll !== 'function') return;
    let imgs;
    try {
      imgs = document.querySelectorAll('img[data-ag-cs-subagents-icon="1"]');
    } catch {
      return;
    }
    for (let i = 0; i < imgs.length; i += 1) {
      const img = imgs[i];
      if (!img) continue;
      try {
        const orig = img.getAttribute('data-ag-cs-orig-src');
        if (orig !== null) img.src = orig;
        img.removeAttribute('data-ag-cs-subagents-icon');
        img.removeAttribute('data-ag-cs-menu-subagents-icon');
        img.removeAttribute('data-ag-cs-orig-src');
      } catch {}
    }
  }

  function syncSubagentCards() {
    if (
      runtime.destroyed ||
      (runtime.cfg && runtime.cfg.subagentCards === false) ||
      typeof document === 'undefined' ||
      !document
    ) {
      teardownSubagentCards();
      return;
    }
    ensureMessageListener();
    syncSubagentsTabIcon();
    const source = collectSource();
    if (source.available) {
      lastConversationId = source.activeConversationId || '';
      reconcileFromSource(source);
    } else {
      lastConversationId = resolveActiveConversationId(getHostStore(), null, false);
    }
    syncSubagentsBridge();
  }

  function positionSubagentDock() {}

  function teardownSubagentCards() {
    detachMessageListener();
    detachAllIframeBridges();
    restoreSubagentsTabIcons();
    try {
      if (typeof document !== 'undefined' && document && typeof document.querySelectorAll === 'function') {
        const strays = document.querySelectorAll('[data-ag-cs-subagent-dock="1"]');
        for (let i = 0; i < strays.length; i += 1) {
          try {
            strays[i].remove();
          } catch {}
        }
      }
    } catch {}
    cardState = null;
    autoOpenedIds = new Set();
    pendingFocusSubagentId = '';
    lastFocusedId = '';
    lastReconcile = { count: 0, runningCount: 0, totalCount: 0 };
    lastActivity = { runningCount: 0, totalCount: 0 };
    lastActivitySig = '';
    lastConversationId = '';
    seenCliConversations = new Set();
    cliRunningCount = 0;
    cliTotalCount = 0;
    nativeSigPart = '';
    cliSigPart = '';
  }

  function getSubagentCardsState() {
    const enabled = !(
      runtime.destroyed ||
      (runtime.cfg && runtime.cfg.subagentCards === false)
    );
    return {
      enabled,
      mode: 'aux-pane',
      count: lastReconcile.count,
      runningCount: lastReconcile.runningCount,
      autoOpenedCount: autoOpenedIds.size,
      lastFocusedId: lastFocusedId || '',
    };
  }

  return {
    syncSubagentCards,
    onActiveTrajectoryPayload,
    positionSubagentDock,
    teardownSubagentCards,
    focusConversation,
    getSubagentCardsState,
  };
});
