import { open as openFile, stat as statFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {
  callConversationService,
  callLanguageServer,
  createHostReadCache,
  snapshotHostEnv,
  summaryCachePolicy,
} from '../../studio/server/host-services.mjs';
import { cdp } from '../../studio/server/shared.mjs';

const require = createRequire(import.meta.url);
const subagentCardsCore = require('../../../src/subagent-cards-core.js');

const LIVE_PROGRESS_TTL_MS = 1500;
const LIVE_PROGRESS_MAX_TARGETS = 6;
const LIVE_PROGRESS_TAIL_STEPS = 16;
const MAX_TIMELINE_EXTRA_BATCHES = 4;
const CLI_SCAN_MAX_PARENTS = 5;
const CLI_SCAN_TAIL_STEPS = 60;
const CLI_SCAN_ACTIVE_TTL_MS = 1500;
const CLI_SCAN_IDLE_TTL_MS = 5000;
const TASK_LOG_TAIL_MAX_BYTES = 32768;
const TASK_LOG_REL_PATH_RE = /^[a-zA-Z0-9_-]+\/\.system_generated\/tasks\/task-\d+\.log$/;
const ACTIVE_ITEM_STATES = new Set(['running', 'cancelling']);

const readLiveSubagentSteps = createHostReadCache(32);
const readParentCliSteps = createHostReadCache(32);

function stripInternalCliFields(item) {
  const result = {};
  if (!item || typeof item !== 'object') return result;
  for (const [key, value] of Object.entries(item)) {
    if (key.startsWith('_')) continue;
    result[key] = value;
  }
  return result;
}

function normalizeTaskLogPath(logPath) {
  let normalized = String(logPath == null ? '' : logPath).trim();
  if (!normalized) return '';
  if (/^file:\/\//i.test(normalized)) {
    normalized = normalized.replace(/^file:\/\//i, '');
    if (process.platform === 'win32' && /^\/[A-Za-z]:[\\/]/.test(normalized)) {
      normalized = normalized.slice(1);
    }
  }
  if (!normalized || normalized.includes('..')) return '';
  return normalized;
}

async function readSafeTaskLogTail(
  logPath,
  { homeDir = os.homedir(), maxBytes = TASK_LOG_TAIL_MAX_BYTES } = {}
) {
  let fh = null;
  try {
    const normalized = normalizeTaskLogPath(logPath);
    if (!normalized) return '';
    const brainRoot = path.resolve(homeDir, '.gemini', 'antigravity', 'brain');
    const resolved = path.resolve(normalized);
    if (!resolved.startsWith(brainRoot + path.sep)) return '';
    const rel = path.relative(brainRoot, resolved).split(path.sep).join('/');
    if (!TASK_LOG_REL_PATH_RE.test(rel)) return '';
    const st = await statFile(resolved);
    if (!st.isFile()) return '';
    const size = Number(st.size) || 0;
    if (size <= 0) return '';
    const rawBudget = Number(maxBytes);
    const budget = Number.isFinite(rawBudget) && rawBudget > 0 ? Math.floor(rawBudget) : TASK_LOG_TAIL_MAX_BYTES;
    const start = Math.max(0, size - budget);
    const length = Math.min(budget, size - start);
    fh = await openFile(resolved, 'r');
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await fh.read(buffer, 0, length, start);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fh) {
      try {
        await fh.close();
      } catch {
        // ignore close errors
      }
    }
  }
}

function resolveParentTitle(parentId, summary, allSummaries, activeId) {
  if (!parentId || !summary) return '';
  const entry = subagentCardsCore.normalizeSubagentEntry(parentId, summary, allSummaries, activeId);
  const title = String(entry.title || '').trim();
  return title === 'Subagent' ? '' : title;
}

function readSubagentConfig(readConfigFn) {
  let cfg = {};
  try {
    if (typeof readConfigFn === 'function') cfg = readConfigFn() || {};
  } catch {
    cfg = {};
  }
  return {
    language: String(cfg.language || 'zh-CN'),
    palette: String(cfg.palette || 'host'),
    paletteFollowSystem: cfg.paletteFollowSystem === true,
  };
}

function mergeConversationTitles(summaries, convos) {
  const merged = { ...summaries };
  for (const conv of convos) {
    const id = String(conv?.id || '').trim();
    if (!id) continue;
    const title = String(conv?.annotations?.title || conv?.state?.summary || '').trim();
    if (!title) continue;
    const existing = merged[id];
    if (!existing || typeof existing !== 'object') {
      merged[id] = { annotations: { title } };
      continue;
    }
    const first =
      existing.summary && typeof existing.summary === 'object' && !Array.isArray(existing.summary)
        ? existing.summary
        : existing;
    const inner =
      first.summary && typeof first.summary === 'object' && !Array.isArray(first.summary)
        ? first.summary
        : first;
    const existingTitle = String(inner?.annotations?.title || inner?.summary || '').trim();
    if (existingTitle) continue;
    if (first !== existing) {
      merged[id] = { ...existing, summary: { ...first, annotations: { ...(first.annotations || {}), title } } };
    } else {
      merged[id] = { ...existing, annotations: { ...(existing.annotations || {}), title } };
    }
  }
  return merged;
}

function compareSubagentItems(a, b) {
  const activeA = ACTIVE_ITEM_STATES.has(a.state);
  const activeB = ACTIVE_ITEM_STATES.has(b.state);
  if (activeA !== activeB) return activeA ? -1 : 1;
  const currentA = Boolean(a.isCurrentConversation);
  const currentB = Boolean(b.isCurrentConversation);
  if (currentA !== currentB) return currentA ? -1 : 1;
  if (activeA) {
    const diff = (Number(b.createdAtMs) || 0) - (Number(a.createdAtMs) || 0);
    if (diff) return diff;
  } else {
    const timeA = Number(a.updatedAtMs) || Number(a.createdAtMs) || 0;
    const timeB = Number(b.updatedAtMs) || Number(b.createdAtMs) || 0;
    if (timeB !== timeA) return timeB - timeA;
  }
  return String(a.id || '').localeCompare(String(b.id || ''));
}

function extractStepsPayload(data) {
  if (!data || typeof data !== 'object') return { steps: null, totalSteps: 0, hasMore: null };
  let steps = null;
  if (Array.isArray(data.steps)) steps = data.steps;
  else if (Array.isArray(data.trajectorySlice?.stepsInSlice)) steps = data.trajectorySlice.stepsInSlice;
  else if (Array.isArray(data.trajectory?.steps)) steps = data.trajectory.steps;
  const totalRaw =
    data.totalSteps ?? data.stepCount ?? data.trajectorySlice?.totalSteps ?? data.trajectory?.stepCount;
  const totalNum = Number(totalRaw);
  const totalSteps = Number.isFinite(totalNum) && totalNum > 0 ? Math.floor(totalNum) : 0;
  const hasMoreRaw = data.hasMore ?? data.trajectorySlice?.hasMore;
  const hasMore = typeof hasMoreRaw === 'boolean' ? hasMoreRaw : null;
  return { steps, totalSteps, hasMore };
}

async function getSubagentsListApi({
  env = process.env,
  fetchFn = typeof fetch === 'function' ? fetch : null,
  activeConversationId = '',
  fresh = false,
  maxItems = 40,
  readConfigFn,
} = {}) {
  env = snapshotHostEnv(env);
  const activeId = String(activeConversationId || '').trim();
  const isFresh = Boolean(fresh);
  const config = readSubagentConfig(readConfigFn);
  const requestedMax = maxItems == null ? 40 : Number(maxItems);
  const limit = Number.isFinite(requestedMax) && requestedMax >= 0 ? Math.floor(requestedMax) : 40;

  const [listRes, sumRes] = await Promise.all([
    Promise.resolve(
      callConversationService(
        'ListConversations',
        { pageSize: 30, includeArchived: false },
        { env, fetchFn, fresh: isFresh, respectFailureCooldown: true }
      )
    ).catch(() => ({ ok: false, reason: 'fetch_failed' })),
    Promise.resolve(
      callLanguageServer('GetAllCascadeTrajectories', {}, { env, fetchFn, timeoutMs: 4500, fresh: isFresh })
    ).catch(() => ({
      ok: false,
      reason: 'fetch_failed',
    })),
  ]);

  const rawIndex = sumRes.ok ? sumRes.data?.trajectorySummaries : null;
  const hasSummaries = Boolean(rawIndex && typeof rawIndex === 'object' && !Array.isArray(rawIndex));
  if (!hasSummaries) {
    return {
      ok: true,
      available: false,
      source: 'none',
      reason: sumRes.reason || listRes.reason || 'unavailable',
      ...config,
      activeConversationId: activeId,
      runningCount: 0,
      totalCount: 0,
      items: [],
      checkedAt: new Date().toISOString(),
    };
  }

  const convos = Array.isArray(listRes.data?.conversations) ? listRes.data.conversations : [];
  const summaries = rawIndex;
  const lookupSummaries = mergeConversationTitles(summaries, convos);
  const sideQuestionIds = subagentCardsCore.collectSideQuestionIds(summaries);

  const summaryById = new Map();
  const allItems = [];
  for (const [id, rawSummary] of Object.entries(summaries)) {
    if (!subagentCardsCore.isSubagentSummary(id, rawSummary, sideQuestionIds)) continue;
    summaryById.set(id, rawSummary);
    const entry = subagentCardsCore.normalizeSubagentEntry(id, rawSummary, lookupSummaries, activeId);
    allItems.push({
      ...entry,
      kind: entry.kind || 'subagent',
      liveStepCount: entry.stepCount,
      progress: null,
    });
  }

  const cliCandidates = [];
  for (const [id, rawSummary] of Object.entries(summaries)) {
    if (sideQuestionIds.has(id)) continue;
    if (subagentCardsCore.isSubagentSummary(id, rawSummary, sideQuestionIds)) continue;
    const entry = subagentCardsCore.normalizeSubagentEntry(id, rawSummary, lookupSummaries, activeId);
    cliCandidates.push({
      id,
      rawSummary,
      isActive: Boolean(activeId && id === activeId),
      isRunning: entry.state === 'running',
      sortTime: Number(entry.updatedAtMs) || Number(entry.createdAtMs) || 0,
      stepCount: entry.stepCount,
      parentTitle: entry.title === 'Subagent' ? '' : entry.title,
    });
  }
  cliCandidates.sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    if (a.isRunning !== b.isRunning) return a.isRunning ? -1 : 1;
    if (b.sortTime !== a.sortTime) return b.sortTime - a.sortTime;
    return a.id.localeCompare(b.id);
  });
  const cliParents = cliCandidates.slice(0, CLI_SCAN_MAX_PARENTS);
  if (cliParents.length > 0) {
    const now = Date.now();
    const cliLists = await Promise.all(
      cliParents.map(async (parent) => {
        const stepOffset = Math.max(0, parent.stepCount - CLI_SCAN_TAIL_STEPS);
        const req = { cascadeId: parent.id, stepOffset };
        const policy = summaryCachePolicy(parent.rawSummary);
        const ttlMs = parent.isActive || parent.isRunning ? CLI_SCAN_ACTIVE_TTL_MS : CLI_SCAN_IDLE_TTL_MS;
        let steps = [];
        try {
          steps = await readParentCliSteps(
            { env, fetchFn },
            ['GetCascadeTrajectorySteps', req],
            {
              version: policy.version,
              ttlMs,
              usable: (value) => Array.isArray(value) && value.length > 0,
              fresh: isFresh,
            },
            async () => {
              const res = await Promise.resolve(
                callLanguageServer('GetCascadeTrajectorySteps', req, {
                  env,
                  fetchFn,
                  timeoutMs: 4000,
                  fresh: isFresh,
                })
              ).catch(() => ({ ok: false }));
              if (!res.ok) return [];
              const payload = extractStepsPayload(res.data);
              return Array.isArray(payload.steps) ? payload.steps : [];
            }
          );
        } catch {
          steps = [];
        }
        if (!Array.isArray(steps) || steps.length === 0) return [];
        return subagentCardsCore
          .extractCliAgentsFromSteps(steps, {
            stepOffset,
            parentConversationId: parent.id,
            parentTitle: parent.parentTitle,
            isCurrentConversation: parent.isActive,
            now,
          })
          .map(stripInternalCliFields);
      })
    );
    for (const entries of cliLists) {
      for (const entry of entries) allItems.push(entry);
    }
  }

  allItems.sort(compareSubagentItems);
  const runningCount = allItems.filter((item) => ACTIVE_ITEM_STATES.has(item.state)).length;
  const totalCount = allItems.length;
  const items = allItems.slice(0, limit);

  const targets = items
    .filter((item) => item.kind !== 'cli-agent' && ACTIVE_ITEM_STATES.has(item.state))
    .slice(0, LIVE_PROGRESS_MAX_TARGETS);
  if (targets.length > 0) {
    await Promise.all(
      targets.map(async (item) => {
        const summary = summaryById.get(item.id);
        const stepOffset = Math.max(0, item.stepCount - LIVE_PROGRESS_TAIL_STEPS);
        const req = { cascadeId: item.id, stepOffset };
        const policy = summaryCachePolicy(summary);
        let steps = [];
        try {
          steps = await readLiveSubagentSteps(
            { env, fetchFn },
            ['GetCascadeTrajectorySteps', req],
            {
              version: policy.version,
              ttlMs: LIVE_PROGRESS_TTL_MS,
              usable: (value) => Array.isArray(value) && value.length > 0,
              fresh: isFresh,
            },
            async () => {
              const res = await Promise.resolve(
                callLanguageServer('GetCascadeTrajectorySteps', req, {
                  env,
                  fetchFn,
                  timeoutMs: 4000,
                  fresh: isFresh,
                })
              ).catch(() => ({ ok: false }));
              return res.ok && Array.isArray(res.data?.steps) ? res.data.steps : [];
            }
          );
        } catch {
          steps = [];
        }
        if (!Array.isArray(steps) || steps.length === 0) return;
        item.progress = subagentCardsCore.extractSubagentProgressFromSteps(steps);
        item.liveStepCount = Math.max(item.stepCount, stepOffset + steps.length);
      })
    );
  }

  return {
    ok: true,
    available: true,
    source: listRes.ok ? 'language_server+conversation_service' : 'language_server',
    ...config,
    activeConversationId: activeId,
    runningCount,
    totalCount,
    items,
    checkedAt: new Date().toISOString(),
  };
}

async function getCliAgentTimeline(
  cliRef,
  { env, fetchFn, activeId, isFresh, config, homeDir, id }
) {
  const parentId = cliRef.parentConversationId;
  const baseOffset = Math.max(0, cliRef.stepIndex - 1);
  const [sumRes, firstRes] = await Promise.all([
    Promise.resolve(
      callLanguageServer('GetAllCascadeTrajectories', {}, { env, fetchFn, timeoutMs: 4500, fresh: isFresh })
    ).catch(() => ({
      ok: false,
    })),
    Promise.resolve(
      callLanguageServer(
        'GetCascadeTrajectorySteps',
        { cascadeId: parentId, stepOffset: baseOffset },
        { env, fetchFn, timeoutMs: 4000, fresh: isFresh }
      )
    ).catch(() => ({ ok: false })),
  ]);

  const firstPayload = firstRes.ok
    ? extractStepsPayload(firstRes.data)
    : { steps: null, totalSteps: 0, hasMore: null };
  if (!Array.isArray(firstPayload.steps)) {
    return {
      ok: false,
      available: false,
      error: firstRes.reason || 'steps_unavailable',
      ...config,
      checkedAt: new Date().toISOString(),
    };
  }

  let allSteps = firstPayload.steps.slice();
  let payloadHasMore = firstPayload.hasMore;
  let extraBatches = 0;
  while (extraBatches < MAX_TIMELINE_EXTRA_BATCHES) {
    if (payloadHasMore === false) break;
    const totalSteps = firstPayload.totalSteps || 0;
    const continuePaging =
      totalSteps > 0 ? baseOffset + allSteps.length < totalSteps : payloadHasMore === true;
    if (!continuePaging) break;
    const nextRes = await callLanguageServer(
      'GetCascadeTrajectorySteps',
      { cascadeId: parentId, stepOffset: baseOffset + allSteps.length },
      { env, fetchFn, timeoutMs: 4000, fresh: isFresh }
    ).catch(() => ({ ok: false }));
    if (!nextRes.ok) break;
    const nextPayload = extractStepsPayload(nextRes.data);
    if (!Array.isArray(nextPayload.steps) || nextPayload.steps.length === 0) break;
    allSteps = allSteps.concat(nextPayload.steps);
    payloadHasMore = nextPayload.hasMore;
    extraBatches += 1;
  }

  const rawIndex = sumRes.ok ? sumRes.data?.trajectorySummaries : null;
  const summaries = rawIndex && typeof rawIndex === 'object' && !Array.isArray(rawIndex) ? rawIndex : {};
  const parentSummary = Object.prototype.hasOwnProperty.call(summaries, parentId)
    ? summaries[parentId]
    : null;
  const parentTitle = resolveParentTitle(parentId, parentSummary, summaries, activeId);
  const entries = subagentCardsCore.extractCliAgentsFromSteps(allSteps, {
    stepOffset: baseOffset,
    parentConversationId: parentId,
    parentTitle,
    isCurrentConversation: Boolean(activeId && parentId === activeId),
    now: Date.now(),
  });
  const entry = entries.find((candidate) => candidate.stepIndex === cliRef.stepIndex || candidate.id === id);
  if (!entry) {
    return {
      ok: false,
      available: false,
      error: 'cli_agent_not_found',
      ...config,
      checkedAt: new Date().toISOString(),
    };
  }

  let liveLogText = '';
  if (
    entry._taskLogPath &&
    (entry.state === 'running' ||
      !entry._outputText ||
      /running\s+as\s+a\s+background\s+task/i.test(entry._outputText))
  ) {
    liveLogText = await readSafeTaskLogTail(entry._taskLogPath, { homeDir });
  }
  const timeline = subagentCardsCore.buildCliAgentTimeline(entry, { liveLogText });
  return {
    ok: true,
    available: true,
    ...config,
    item: stripInternalCliFields({ ...entry, progress: timeline.progress }),
    timeline,
    progress: timeline.progress,
    checkedAt: new Date().toISOString(),
  };
}

async function getSubagentTimelineApi({
  env = process.env,
  fetchFn = typeof fetch === 'function' ? fetch : null,
  cascadeId = '',
  activeConversationId = '',
  fresh = false,
  readConfigFn,
  homeDir,
} = {}) {
  env = snapshotHostEnv(env);
  const id = String(cascadeId || '').trim();
  if (!id) return { ok: false, error: 'missing_cascade_id' };
  const activeId = String(activeConversationId || '').trim();
  const isFresh = Boolean(fresh);
  const config = readSubagentConfig(readConfigFn);

  const cliRef = subagentCardsCore.parseCliAgentId(id);
  if (cliRef) {
    return getCliAgentTimeline(cliRef, { env, fetchFn, activeId, isFresh, config, homeDir, id });
  }

  const stepsReq = { cascadeId: id, stepOffset: 0 };
  const [sumRes, stepsRes] = await Promise.all([
    Promise.resolve(
      callLanguageServer('GetAllCascadeTrajectories', {}, { env, fetchFn, timeoutMs: 4500, fresh: isFresh })
    ).catch(() => ({
      ok: false,
    })),
    Promise.resolve(
      callLanguageServer('GetCascadeTrajectorySteps', stepsReq, {
        env,
        fetchFn,
        timeoutMs: 4000,
        fresh: isFresh,
      })
    ).catch(() => ({ ok: false })),
  ]);

  const firstPayload = stepsRes.ok ? extractStepsPayload(stepsRes.data) : { steps: null, totalSteps: 0, hasMore: null };
  if (!Array.isArray(firstPayload.steps)) {
    return {
      ok: false,
      available: false,
      error: stepsRes.reason || 'steps_unavailable',
      ...config,
      checkedAt: new Date().toISOString(),
    };
  }

  const rawIndex = sumRes.ok ? sumRes.data?.trajectorySummaries : null;
  const summaries = rawIndex && typeof rawIndex === 'object' && !Array.isArray(rawIndex) ? rawIndex : {};
  const summary = Object.prototype.hasOwnProperty.call(summaries, id) ? summaries[id] : null;
  const entry = subagentCardsCore.normalizeSubagentEntry(id, summary, summaries, activeId);

  let allSteps = firstPayload.steps.slice();
  const expectedSteps = Math.max(Number(entry.stepCount) || 0, firstPayload.totalSteps || 0);
  let payloadHasMore = firstPayload.hasMore;
  let extraBatches = 0;
  while (extraBatches < MAX_TIMELINE_EXTRA_BATCHES) {
    if (payloadHasMore === false) break;
    const continuePaging =
      expectedSteps > 0 ? allSteps.length > 0 && allSteps.length < expectedSteps : payloadHasMore === true;
    if (!continuePaging) break;
    const nextRes = await callLanguageServer(
      'GetCascadeTrajectorySteps',
      { cascadeId: id, stepOffset: allSteps.length },
      { env, fetchFn, timeoutMs: 4000, fresh: isFresh }
    ).catch(() => ({ ok: false }));
    if (!nextRes.ok) break;
    const nextPayload = extractStepsPayload(nextRes.data);
    if (!Array.isArray(nextPayload.steps) || nextPayload.steps.length === 0) break;
    allSteps = allSteps.concat(nextPayload.steps);
    payloadHasMore = nextPayload.hasMore;
    extraBatches += 1;
  }

  const timeline = subagentCardsCore.extractSubagentTimelineFromSteps(allSteps);
  const item = {
    ...entry,
    liveStepCount: Math.max(entry.stepCount, allSteps.length),
    progress: timeline.progress,
  };
  return {
    ok: true,
    available: true,
    ...config,
    item,
    timeline,
    progress: timeline.progress,
    checkedAt: new Date().toISOString(),
  };
}

async function focusParentConversationInHost({ conversationId = '', parentTitle = '', cdpClient = cdp } = {}) {
  const id = String(conversationId || '').trim();
  if (!id) return { ok: false, status: 'missing_conversation_id' };
  const title = String(parentTitle || '').trim();
  let ports = [];
  try {
    ports = cdpClient.readActivePorts();
  } catch {
    return { ok: false, status: 'cdp_unavailable' };
  }
  let lastResult = { ok: false, status: 'cdp_unavailable' };
  for (const port of ports) {
    let pages = [];
    try {
      pages = await cdpClient.listPages(port);
    } catch {
      continue;
    }
    for (const page of pages) {
      if (!page?.webSocketDebuggerUrl || !cdpClient.isAntigravityPageTarget(page)) continue;
      let sess = null;
      try {
        sess = await cdpClient.CdpSession.connect(page.webSocketDebuggerUrl);
        const expr = `(() => { const api = window.__agClaudeStudio; if (!api || typeof api.focusConversation !== "function") return { ok: false, status: "not_injected" }; return api.focusConversation(${JSON.stringify(id)}, ${JSON.stringify(title)}); })()`;
        const res = await sess.evaluate(expr, false);
        if (res && res.ok) return res;
        if (res) lastResult = res;
      } catch {
        // try next window
      } finally {
        sess?.close();
      }
    }
  }
  return lastResult;
}

export {
  getSubagentsListApi,
  getSubagentTimelineApi,
  focusParentConversationInHost,
  readSafeTaskLogTail,
};
