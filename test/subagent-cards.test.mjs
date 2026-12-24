import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { matchesSelector } from './helpers/mock-dom.mjs';

const require = createRequire(import.meta.url);
const core = require('../src/subagent-cards-core.js');
const cdp = require('../src/cdp.js');
const createSubagentCards = require('../src/runtime/subagent-cards.js');

function toolStep(name, args, extra = {}) {
  const argumentsJson = typeof args === 'string' ? args : JSON.stringify(args);
  return {
    type: 'CORTEX_STEP_TYPE_GENERIC',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { toolCall: { name, argumentsJson } },
    ...extra,
  };
}

function subSummary(status, {
  parent = 'p1',
  role = 'Helper',
  createdTime = 0,
  stepCount = 1,
  ...rest
} = {}) {
  return {
    status,
    stepCount,
    createdTime,
    trajectoryMetadata: {
      parentConversationId: parent,
      subagentSpec: { typeName: 'browser', role },
    },
    ...rest,
  };
}

test('constants and parseTimestampMs safely parse ISO, numeric, and protobuf timestamps', () => {
  assert.equal(core.DEFAULT_LINGER_MS, 15000);
  assert.equal(core.DEFAULT_MAX_VISIBLE, 6);

  const iso = '2026-11-25T02:00:00Z';
  assert.equal(core.parseTimestampMs(iso), Date.parse(iso));
  assert.equal(core.parseTimestampMs(1700000000000), 1700000000000);
  assert.equal(core.parseTimestampMs(1700000000), 1700000000000);
  assert.equal(core.parseTimestampMs('1700000000'), 1700000000000);
  assert.equal(core.parseTimestampMs('1700000000123'), 1700000000123);
  assert.equal(core.parseTimestampMs({ seconds: '1700000000', nanos: 500000000 }), 1700000000500);
  assert.equal(core.parseTimestampMs({ seconds: 1700000000, nanos: 0 }), 1700000000000);
  assert.equal(core.parseTimestampMs({ seconds: 1700000000n, nanos: 1000000 }), 1700000000001);

  for (const invalid of [null, undefined, '', '   ', 'not-a-date', NaN, Infinity, -5, 0, {}, { seconds: 'abc' }, { seconds: 1700000000, nanos: 'bad' }, []]) {
    assert.equal(core.parseTimestampMs(invalid), 0, `expected 0 for ${JSON.stringify(invalid)}`);
  }
});

test('collectSideQuestionIds collects persisted IDs and title keys across wrapped summaries', () => {
  const ids = core.collectSideQuestionIds({
    parent: {
      summary: {
        annotations: {
          title: 'Main',
          sideQuestionCascadeIds: ['btw-1', ' btw-2 ', ''],
          sideQuestionTitles: { 'draft-1': 'Closed question', '': 'ignore' },
        },
      },
    },
    other: { annotations: { sideQuestionCascadeIds: ['btw-3'] } },
    broken: null,
  });
  assert.deepEqual([...ids].sort(), ['btw-1', 'btw-2', 'btw-3', 'draft-1']);
  assert.equal(core.collectSideQuestionIds(null).size, 0);
  assert.equal(core.collectSideQuestionIds(new Map()).size, 0);
});

test('isInternalHelperSummary detects smart-rename helper tags in all supported scopes', () => {
  for (const tag of ['agy-claude-studio:smart-rename', 'ag-cs-smart-rename']) {
    assert.equal(core.isInternalHelperSummary({ annotations: { tags: [tag] } }), true);
    assert.equal(core.isInternalHelperSummary({ metadata: { tags: ['x', tag] } }), true);
    assert.equal(core.isInternalHelperSummary({ trajectoryMetadata: { tags: [tag] } }), true);
    assert.equal(core.isInternalHelperSummary({ summary: { metadata: { tags: [tag] } } }), true);
  }
  assert.equal(core.isInternalHelperSummary({ annotations: { tags: ['other'] } }), false);
  assert.equal(core.isInternalHelperSummary({ annotations: { tags: 'agy-claude-studio:smart-rename' } }), false);
  assert.equal(core.isInternalHelperSummary(null), false);
});

test('isSubagentSummary accepts subagent/worker summaries and filters side questions, helpers, and main chats', () => {
  const side = new Set(['sq-1']);
  assert.equal(core.isSubagentSummary('sub-1', { trajectoryMetadata: { subagentSpec: { typeName: 'browser' } } }, side), true);
  assert.equal(core.isSubagentSummary('child-1', { trajectoryMetadata: { parentConversationId: 'p1' } }, side), true);
  assert.equal(core.isSubagentSummary('wrapped', { summary: { trajectoryMetadata: { subagentSpec: {} } } }, side), true);

  assert.equal(core.isSubagentSummary('sq-1', { trajectoryMetadata: { parentConversationId: 'p1' } }, side), false);
  assert.equal(core.isSubagentSummary('flagged', { isSideQuestion: true, trajectoryMetadata: { subagentSpec: {} } }, side), false);
  assert.equal(core.isSubagentSummary('helper', {
    annotations: { tags: ['agy-claude-studio:smart-rename'] },
    trajectoryMetadata: { parentConversationId: 'p1' },
  }, side), false);
  assert.equal(core.isSubagentSummary('main', { annotations: { title: 'Main chat' } }, side), false);
  assert.equal(core.isSubagentSummary('bad', null, side), false);
});

test('normalizeSubagentEntry formats swarm and subagent titles, kind, and typeName', () => {
  const allSummaries = {
    parent: { annotations: { title: '主会话标题' } },
    root: { summary: '根会话标题' },
  };

  const swarm = core.normalizeSubagentEntry('sub-1', {
    summary: {
      status: 2,
      stepCount: 9,
      createdTime: { seconds: '1700000000', nanos: 500000000 },
      lastModifiedTime: '2026-11-25T02:00:05Z',
      trajectoryMetadata: {
        parentConversationId: 'parent',
        subagentSpec: { typeName: 'worker', role: 'Swarm Worker (i18n-sonnet)' },
      },
      agentScript: { name: 'i18n-sonnet' },
    },
  }, allSummaries, 'parent');
  assert.equal(swarm.id, 'sub-1');
  assert.equal(swarm.title, '@i18n-sonnet');
  assert.equal(swarm.kind, 'swarm');
  assert.equal(swarm.typeName, 'worker');
  assert.equal(swarm.state, 'running');
  assert.equal(swarm.stepCount, 9);
  assert.equal(swarm.createdAtMs, 1700000000500);
  assert.equal(swarm.updatedAtMs, Date.parse('2026-11-25T02:00:05Z'));
  assert.equal(swarm.parentConversationId, 'parent');
  assert.equal(swarm.rootConversationId, 'parent');
  assert.equal(swarm.parentTitle, '主会话标题');
  assert.equal(swarm.isCurrentConversation, true);

  const roleSwarm = core.normalizeSubagentEntry('sub-2', {
    trajectoryMetadata: { subagentSpec: { typeName: 'browser', role: 'Swarm Worker (editor)' } },
  }, allSummaries, '');
  assert.equal(roleSwarm.title, '@editor');
  assert.equal(roleSwarm.kind, 'swarm');
  assert.equal(roleSwarm.typeName, 'browser');

  const atTitleSwarm = core.normalizeSubagentEntry('sub-3', {
    annotations: { title: '@audit' },
    trajectoryMetadata: { subagentSpec: { typeName: 'browser', role: '' } },
  }, allSummaries, '');
  assert.equal(atTitleSwarm.title, '@audit');
  assert.equal(atTitleSwarm.kind, 'swarm');

  const roleTitle = core.normalizeSubagentEntry('s1', {
    annotations: { title: 'Annotated' },
    summary: 'Summary text',
    trajectoryMetadata: { subagentSpec: { role: 'Code Reviewer' } },
    agentScript: { name: 'script-name' },
  }, allSummaries, '');
  assert.equal(roleTitle.title, 'Code Reviewer');
  assert.equal(roleTitle.kind, 'subagent');

  const annTitle = core.normalizeSubagentEntry('s2', {
    annotations: { title: 'Settings Inspector' },
    summary: 'Summary text',
    trajectoryMetadata: { subagentSpec: { role: '' } },
    agentScript: { name: 'script-name' },
  }, allSummaries, '');
  assert.equal(annTitle.title, 'Settings Inspector');

  const summaryTitle = core.normalizeSubagentEntry('s3', {
    summary: 'Summary text',
    trajectoryMetadata: { subagentSpec: {} },
    agentScript: { name: 'script-name' },
  }, allSummaries, '');
  assert.equal(summaryTitle.title, 'Summary text');

  const scriptTitle = core.normalizeSubagentEntry('s4', {
    trajectoryMetadata: { subagentSpec: {} },
    agentScript: { name: 'script-name' },
  }, allSummaries, '');
  assert.equal(scriptTitle.title, 'script-name');

  const fallbackTitle = core.normalizeSubagentEntry('s5', {
    trajectoryMetadata: { subagentSpec: {} },
  }, allSummaries, '');
  assert.equal(fallbackTitle.title, 'Subagent');
});

test('normalizeSubagentEntry maps lifecycle states from statuses and termination reasons', () => {
  const stateOf = (extra) => core.normalizeSubagentEntry('id', {
    trajectoryMetadata: { subagentSpec: { role: 'Worker' } },
    ...extra,
  }, {}, '').state;

  assert.equal(stateOf({ status: 2 }), 'running');
  assert.equal(stateOf({ status: 1 }), 'done');
  assert.equal(stateOf({ status: 'RUNNING' }), 'running');
  assert.equal(stateOf({ status: 'CASCADE_RUN_STATUS_RUNNING' }), 'running');
  assert.equal(stateOf({ status: 'CANCELLING' }), 'cancelling');
  assert.equal(stateOf({ status: 1, state: { runState: 'RUN_STATE_CANCELLING' } }), 'cancelling');
  assert.equal(stateOf({ status: 'CANCELLED' }), 'stopped');
  assert.equal(stateOf({ status: 1, latestExecutorTerminationReason: 'EXECUTOR_TERMINATION_REASON_USER_CANCELED' }), 'stopped');
  assert.equal(stateOf({ status: 1, latestExecutorTerminationReason: 'EXECUTOR_TERMINATION_REASON_TERMINAL_CUSTOM_HOOK' }), 'stopped');
  assert.equal(stateOf({ status: 'ERROR' }), 'error');
  assert.equal(stateOf({ status: 1, latestExecutorTerminationReason: 'EXECUTOR_TERMINATION_REASON_ERROR' }), 'error');
  assert.equal(stateOf({ status: 1, fullyIdle: false }), 'running');
  assert.equal(stateOf({ status: 1, hasActiveChildren: true }), 'running');
});

test('normalizeSubagentEntry resolves parent/root titles and current/background ownership', () => {
  const allSummaries = {
    parent: { annotations: { title: 'Parent Chat' } },
    root: { summary: 'Root Chat' },
  };
  const parentEntry = core.normalizeSubagentEntry('a', {
    annotations: { title: 'Worker A' },
    trajectoryMetadata: { parentConversationId: 'parent', subagentSpec: { role: 'Worker A' } },
  }, allSummaries, 'workspace/conversations/parent');
  assert.equal(parentEntry.parentTitle, 'Parent Chat');
  assert.equal(parentEntry.isCurrentConversation, true);

  const backgroundEntry = core.normalizeSubagentEntry('b', {
    trajectoryMetadata: { parentConversationId: 'parent', subagentSpec: { role: 'Worker B' } },
  }, allSummaries, 'other-conversation');
  assert.equal(backgroundEntry.isCurrentConversation, false);

  const rootFallback = core.normalizeSubagentEntry('c', {
    trajectoryMetadata: { rootConversationId: 'root', subagentSpec: { role: 'Worker C' } },
  }, allSummaries, 'x/y/root');
  assert.equal(rootFallback.parentConversationId, 'root');
  assert.equal(rootFallback.rootConversationId, 'root');
  assert.equal(rootFallback.parentTitle, 'Root Chat');
  assert.equal(rootFallback.isCurrentConversation, true);

  const missingParent = core.normalizeSubagentEntry('d', {
    trajectoryMetadata: {
      parentConversationId: 'missing',
      rootConversationId: 'root',
      subagentSpec: { role: 'Worker D' },
    },
  }, allSummaries, 'root');
  assert.equal(missingParent.parentConversationId, 'missing');
  assert.equal(missingParent.rootConversationId, 'root');
  assert.equal(missingParent.parentTitle, 'Root Chat');
  assert.equal(missingParent.isCurrentConversation, true);

  const partialMatch = core.normalizeSubagentEntry('e', {
    trajectoryMetadata: { parentConversationId: 'parent', subagentSpec: { role: 'Worker E' } },
  }, allSummaries, 'parent-extra');
  assert.equal(partialMatch.isCurrentConversation, false);
});

test('extractSubagentProgressFromSteps returns empty shape and extracts latest valid checklist and focus', () => {
  const empty = { activity: null, focusText: '', checklist: null };
  assert.deepEqual(core.extractSubagentProgressFromSteps(null), empty);
  assert.deepEqual(core.extractSubagentProgressFromSteps([]), empty);
  assert.deepEqual(core.extractSubagentProgressFromSteps([null, undefined, null]), empty);

  const steps = [
    toolStep('update_steps', {
      steps: [
        { title: 'Read code', status: 'completed' },
        { title: 'Fix bug', status: 'in_progress' },
        { title: 'Run tests', status: 'pending' },
      ],
    }),
    toolStep('update_focus', { focus: 'Fixing parser' }),
    toolStep('update_focus', { focus: 'Checking edge cases' }),
    toolStep('update_steps', '{bad json'),
    toolStep('update_steps', { steps: [] }),
  ];
  const progress = core.extractSubagentProgressFromSteps(steps);
  assert.equal(progress.focusText, 'Checking edge cases');
  assert.deepEqual(progress.checklist, {
    done: 1,
    total: 3,
    currentTitle: 'Fix bug',
    items: [
      { title: 'Read code', status: 'completed' },
      { title: 'Fix bug', status: 'in_progress' },
      { title: 'Run tests', status: 'pending' },
    ],
  });

  const viaGeneric = core.extractSubagentProgressFromSteps([
    ...steps,
    toolStep('update_focus', { focus: 'Generic focus' }),
    {
      generic: { toolCall: { name: 'update_steps', argumentsJson: JSON.stringify({ steps: [{ title: 'Ship', status: 'done' }] }) } },
    },
  ]);
  assert.equal(viaGeneric.focusText, 'Generic focus');
  assert.deepEqual(viaGeneric.checklist, {
    done: 1,
    total: 1,
    currentTitle: '',
    items: [{ title: 'Ship', status: 'done' }],
  });

  const pendingOnly = core.extractSubagentProgressFromSteps([
    toolStep('update_steps', { steps: [{ title: 'First', status: 'pending' }, { title: 'Second', status: 'pending' }] }),
  ]);
  assert.equal(pendingOnly.checklist.currentTitle, 'First');

  const sparse = core.extractSubagentProgressFromSteps([
    null,
    toolStep('run_command', { toolSummary: 'Done' }),
    ,
    toolStep('update_focus', { focus: 'Sparse focus' }),
  ]);
  assert.equal(sparse.focusText, 'Sparse focus');
  assert.equal(sparse.activity.kind, 'thinking');
  assert.equal(sparse.activity.detail, 'Sparse focus');
  assert.equal(sparse.checklist, null);
});

test('extractSubagentProgressFromSteps classifies all meaningful tool and planner activities', () => {
  const progressOf = (steps) => core.extractSubagentProgressFromSteps(steps).activity;

  const thinking = progressOf([{
    type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
    status: 'CORTEX_STEP_STATUS_GENERATING',
    plannerResponse: { thinking: 'line1\n**analyzing**' },
    metadata: { createdAt: '2026-11-25T02:00:00Z' },
  }]);
  assert.deepEqual(thinking, {
    kind: 'thinking',
    detail: 'analyzing',
    toolName: '',
    waiting: false,
    startedAt: '2026-11-25T02:00:00Z',
  });

  const responding = progressOf([{
    type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
    status: 'CORTEX_STEP_STATUS_GENERATING',
    plannerResponse: {
      thinking: 'done thinking',
      response: '**现在这一波改动**（右侧栏 [Claude 极简风](file:///x)）已经全部完成。',
    },
  }]);
  assert.equal(responding.kind, 'responding');
  assert.equal(responding.detail, '现在这一波改动（右侧栏 Claude 极简风）已经全部完成。');

  const reading = progressOf([{
    type: 'CORTEX_STEP_TYPE_VIEW_FILE',
    status: 'CORTEX_STEP_STATUS_RUNNING',
    viewFile: { absolutePathUri: 'file:///d:/repo/sidecars/studio/main.mjs', startLine: 9, endLine: 39 },
    metadata: { createdAt: '2026-11-25T02:00:00Z' },
  }]);
  assert.deepEqual(reading, {
    kind: 'reading_file',
    detail: 'main.mjs:10-40',
    toolName: '',
    waiting: false,
    startedAt: '2026-11-25T02:00:00Z',
  });

  const editing = progressOf([{
    type: 'CORTEX_STEP_TYPE_CODE_ACTION',
    status: 'CORTEX_STEP_STATUS_RUNNING',
    codeAction: { actionSpec: { editFile: { path: { absoluteUri: 'file:///d:/repo/src/ui.js' } } } },
  }]);
  assert.equal(editing.kind, 'editing_file');
  assert.equal(editing.detail, 'ui.js');

  const runningCommand = progressOf([toolStep('run_command', { toolSummary: 'Run unit tests' }, {
    status: 'CORTEX_STEP_STATUS_RUNNING',
  })]);
  assert.equal(runningCommand.kind, 'running_command');
  assert.equal(runningCommand.detail, 'Run unit tests');
  assert.equal(runningCommand.toolName, 'run_command');

  const waitingCommand = progressOf([toolStep('command_status', { toolSummary: 'Wait for build' }, {
    type: 'CORTEX_STEP_TYPE_COMMAND_STATUS',
    status: 'CORTEX_STEP_STATUS_RUNNING',
  })]);
  assert.equal(waitingCommand.kind, 'waiting_command');
  assert.equal(waitingCommand.detail, 'Wait for build');

  const searching = progressOf([toolStep('grep_search', { Query: 'subagent' }, {
    status: 'CORTEX_STEP_STATUS_RUNNING',
  })]);
  assert.equal(searching.kind, 'searching');
  assert.equal(searching.detail, 'subagent');

  const webSearch = progressOf([toolStep('search_web', { query: 'antigravity docs' }, {
    status: 'CORTEX_STEP_STATUS_RUNNING',
  })]);
  assert.equal(webSearch.kind, 'web_search');
  assert.equal(webSearch.detail, 'antigravity docs');

  const subagent = progressOf([toolStep('invoke_subagent', { Role: 'Code Reviewer' }, {
    status: 'CORTEX_STEP_STATUS_RUNNING',
  })]);
  assert.equal(subagent.kind, 'subagent');
  assert.equal(subagent.detail, 'Code Reviewer');

  const mcp = progressOf([toolStep('call_mcp_tool', { ToolName: 'search_docs' }, {
    status: 'CORTEX_STEP_STATUS_RUNNING',
  })]);
  assert.equal(mcp.kind, 'mcp_tool');
  assert.equal(mcp.detail, 'search_docs');

  const waiting = progressOf([{
    type: 'CORTEX_STEP_TYPE_GENERIC',
    status: 'CORTEX_STEP_STATUS_WAITING',
    metadata: { toolCall: { name: 'ask_question', argumentsJson: '{}' } },
  }]);
  assert.equal(waiting.kind, 'waiting');
  assert.equal(waiting.waiting, true);

  const genericTool = progressOf([toolStep('custom_tool', {}, {
    status: 'CORTEX_STEP_STATUS_RUNNING',
  })]);
  assert.equal(genericTool.kind, 'tool');
  assert.equal(genericTool.detail, 'custom_tool');

  const running = progressOf([{
    type: 'CORTEX_STEP_TYPE_GENERIC',
    status: 'CORTEX_STEP_STATUS_RUNNING',
  }]);
  assert.equal(running.kind, 'running');
  assert.equal(running.detail, '');
});

test('extractSubagentProgressFromSteps keeps the active tool and handles between-step activity', () => {
  const trailingBookkeeping = core.extractSubagentProgressFromSteps([
    { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { toolCalls: [{ name: 'run_command' }] } },
    toolStep('run_command', { toolSummary: 'Search effort badge' }),
    toolStep('run_command', { toolSummary: 'Check style.css' }, { status: 'CORTEX_STEP_STATUS_RUNNING' }),
    { type: 'CORTEX_STEP_TYPE_EPHEMERAL_MESSAGE', status: 'CORTEX_STEP_STATUS_DONE' },
    toolStep('update_focus', {}, { status: 'CORTEX_STEP_STATUS_RUNNING' }),
  ]).activity;
  assert.equal(trailingBookkeeping.kind, 'running_command');
  assert.equal(trailingBookkeeping.detail, 'Check style.css');

  const betweenSteps = core.extractSubagentProgressFromSteps([
    { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', metadata: { createdAt: '2026-11-25T02:00:00Z' } },
  ]).activity;
  assert.deepEqual(betweenSteps, {
    kind: 'waiting',
    detail: '',
    toolName: '',
    waiting: false,
    startedAt: '2026-11-25T02:00:00Z',
  });

  const pendingAfterUser = core.extractSubagentProgressFromSteps([
    { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE' },
    { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_PENDING', plannerResponse: {} },
  ]).activity;
  assert.equal(pendingAfterUser.kind, 'waiting');

  const afterToolsDone = core.extractSubagentProgressFromSteps([
    toolStep('update_focus', { focus: 'Removing unused Outputs section' }),
    toolStep('run_command', { toolSummary: 'Run unit tests' }),
    { type: 'CORTEX_STEP_TYPE_EPHEMERAL_MESSAGE', status: 'CORTEX_STEP_STATUS_DONE' },
  ]).activity;
  assert.equal(afterToolsDone.kind, 'thinking');
  assert.equal(afterToolsDone.detail, 'Removing unused Outputs section');
});

test('reconcileSubagentCards initialization only promotes active children and records historic ended IDs', () => {
  const summary = subSummary(1);
  const summaries = {
    p1: { status: 2, annotations: { title: 'Main Chat', sideQuestionCascadeIds: ['sq1'] } },
    oldDone: subSummary(1, { role: 'Old Done' }),
    oldStopped: subSummary(1, { role: 'Old Stopped', latestExecutorTerminationReason: 'EXECUTOR_TERMINATION_REASON_USER_CANCELED' }),
    oldError: subSummary(1, { role: 'Old Error', latestExecutorTerminationReason: 'EXECUTOR_TERMINATION_REASON_ERROR' }),
    active1: subSummary(2, { role: 'Active 1', createdTime: 500 }),
    active2: subSummary(1, { role: 'Active 2', createdTime: 700, state: { runState: 'RUN_STATE_CANCELLING' } }),
    sq1: subSummary(2, { role: 'Side Question' }),
    helper: {
      status: 2,
      annotations: { tags: ['ag-cs-smart-rename'] },
      trajectoryMetadata: { parentConversationId: 'p1', subagentSpec: { role: 'Rename' } },
    },
    main: { status: 2, annotations: { title: 'Main Chat' } },
  };
  assert.equal(summary.status, 1);

  const res = core.reconcileSubagentCards(null, summaries, { now: 1000, activeConversationId: 'p1' });
  assert.equal(res.state.initialized, true);
  assert.deepEqual([...res.state.cards.keys()].sort(), ['active1', 'active2']);
  for (const id of ['oldDone', 'oldStopped', 'oldError']) {
    assert.equal(res.state.seenFinishedIds.has(id), true, `${id} should be remembered as finished`);
  }
  for (const id of ['sq1', 'helper', 'main']) {
    assert.equal(res.state.seenFinishedIds.has(id), false, `${id} is not a tracked subagent`);
    assert.equal(res.state.cards.has(id), false);
  }
  assert.deepEqual(res.visibleCards.map((card) => card.id), ['active2', 'active1']);
  assert.equal(res.totalVisible, 2);
  assert.equal(res.hiddenCount, 0);
  assert.equal(res.nextExpireInMs, null);

  const first = res.state.cards.get('active1');
  assert.equal(first.title, 'Active 1');
  assert.equal(first.kind, 'subagent');
  assert.equal(first.state, 'running');
  assert.equal(first.pinned, false);
  assert.equal(first.dismissed, false);
  assert.equal(first.expanded, false);
  assert.equal(first.progress, null);
  assert.equal(first.progressVersion, 0);
  assert.equal(first.startedAtMs, 500);
  assert.equal(first.completedAt, null);
  assert.equal(first.parentTitle, 'Main Chat');
  assert.equal(first.isCurrentConversation, true);

  const again = core.reconcileSubagentCards(res.state, summaries, { now: 2000, activeConversationId: 'p1' });
  assert.deepEqual(again.visibleCards.map((card) => card.id), ['active2', 'active1']);
  assert.equal(again.state.cards.has('oldDone'), false);
});

test('reconcileSubagentCards adds new children, keeps completed cards for lingerMs, then never re-pops them', () => {
  const parent = { status: 2, annotations: { title: 'Main Chat' } };
  let res = core.reconcileSubagentCards(null, { p1: parent }, { now: 1000, activeConversationId: 'p1' });
  assert.equal(res.state.cards.size, 0);
  assert.equal(res.visibleCards.length, 0);

  const summaries = {
    p1: parent,
    a: subSummary(1, { role: 'Fresh done', createdTime: 1200, stepCount: 4 }),
    b: subSummary(2, { role: 'Running b', createdTime: 1300 }),
  };
  res = core.reconcileSubagentCards(res.state, summaries, { now: 2000, activeConversationId: 'p1' });
  assert.deepEqual(res.state.cards.get('a').completedAt, 2000);
  assert.equal(res.state.cards.get('a').startedAtMs, 1200);
  assert.equal(res.state.cards.get('a').stepCount, 4);
  assert.equal(res.state.cards.get('b').completedAt, null);
  assert.deepEqual(res.visibleCards.map((card) => card.id), ['b', 'a']);
  assert.equal(res.nextExpireInMs, 15000);

  res = core.reconcileSubagentCards(res.state, summaries, { now: 16999, activeConversationId: 'p1' });
  assert.equal(res.state.cards.has('a'), true);
  assert.equal(res.nextExpireInMs, 1);
  assert.equal(res.visibleCards.length, 2);

  const beforeExpiryState = res.state;
  res = core.reconcileSubagentCards(res.state, summaries, { now: 17000, activeConversationId: 'p1' });
  assert.equal(res.state.cards.has('a'), false);
  assert.equal(res.state.seenFinishedIds.has('a'), true);
  assert.deepEqual([...res.state.cards.keys()], ['b']);
  assert.deepEqual(res.visibleCards.map((card) => card.id), ['b']);
  assert.equal(res.nextExpireInMs, null);
  assert.equal(beforeExpiryState.cards.has('a'), true, 'previous state should not be mutated');
  assert.equal(beforeExpiryState.seenFinishedIds.has('a'), false);

  const stale = core.reconcileSubagentCards(res.state, summaries, { now: 18000, activeConversationId: 'p1' });
  assert.equal(stale.state.cards.has('a'), false);
  assert.deepEqual(stale.visibleCards.map((card) => card.id), ['b']);
});

test('reconcileSubagentCards keeps pinned cards past lingerMs and expires them once unpinned', () => {
  const parent = { status: 2, annotations: { title: 'Main Chat' } };
  let res = core.reconcileSubagentCards(null, {
    p1: parent,
    a: subSummary(2, { role: 'Pin Me', createdTime: 500 }),
  }, { now: 1000, activeConversationId: 'p1' });
  res = core.reconcileSubagentCards(res.state, {
    p1: parent,
    a: subSummary(1, { role: 'Pin Me', createdTime: 500 }),
  }, { now: 2000, activeConversationId: 'p1' });
  assert.equal(res.state.cards.get('a').completedAt, 2000);
  res.state.cards.get('a').pinned = true;

  res = core.reconcileSubagentCards(res.state, {
    p1: parent,
    a: subSummary(1, { role: 'Pin Me', createdTime: 500 }),
  }, { now: 20000, activeConversationId: 'p1' });
  assert.equal(res.state.cards.has('a'), true);
  assert.equal(res.visibleCards.length, 1);
  assert.equal(res.nextExpireInMs, null);
  assert.equal(res.state.cards.get('a').completedAt, 2000);

  res.state.cards.get('a').pinned = false;
  const prev = res.state;
  res = core.reconcileSubagentCards(res.state, {
    p1: parent,
    a: subSummary(1, { role: 'Pin Me', createdTime: 500 }),
  }, { now: 20000, activeConversationId: 'p1' });
  assert.equal(res.state.cards.has('a'), false);
  assert.equal(res.state.seenFinishedIds.has('a'), true);
  assert.equal(res.visibleCards.length, 0);
  assert.equal(prev.cards.has('a'), true, 'previous state should not be mutated on expiry');
});

test('reconcileSubagentCards pauses auto-collapse while pausedIds contains the card', () => {
  const parent = { status: 2, annotations: { title: 'Main Chat' } };
  const running = { p1: parent, a: subSummary(2, { role: 'Paused' }) };
  let res = core.reconcileSubagentCards(null, running, { now: 1000, activeConversationId: 'p1' });
  res = core.reconcileSubagentCards(res.state, {
    p1: parent,
    a: subSummary(1, { role: 'Paused' }),
  }, { now: 2000, activeConversationId: 'p1' });
  assert.equal(res.state.cards.get('a').completedAt, 2000);

  res = core.reconcileSubagentCards(res.state, {
    p1: parent,
    a: subSummary(1, { role: 'Paused' }),
  }, { now: 5000, activeConversationId: 'p1', pausedIds: new Set(['a']) });
  assert.equal(res.state.cards.has('a'), true);
  assert.equal(res.nextExpireInMs, null);

  res = core.reconcileSubagentCards(res.state, {
    p1: parent,
    a: subSummary(1, { role: 'Paused' }),
  }, { now: 20000, activeConversationId: 'p1', pausedIds: new Set(['a']) });
  assert.equal(res.state.cards.has('a'), true);
  assert.equal(res.visibleCards.length, 1);
  assert.equal(res.nextExpireInMs, null);

  res = core.reconcileSubagentCards(res.state, {
    p1: parent,
    a: subSummary(1, { role: 'Paused' }),
  }, { now: 20000, activeConversationId: 'p1', pausedIds: new Set() });
  assert.equal(res.state.cards.has('a'), false);
  assert.equal(res.state.seenFinishedIds.has('a'), true);
});

test('reconcileSubagentCards keeps dismissed cards hidden until they re-activate from a non-running state', () => {
  const parent = { status: 2, annotations: { title: 'Main Chat' } };
  const running = { p1: parent, a: subSummary(2, { role: 'Dismiss Me' }) };
  let res = core.reconcileSubagentCards(null, running, { now: 1000, activeConversationId: 'p1' });
  res.state.cards.get('a').dismissed = true;

  res = core.reconcileSubagentCards(res.state, running, { now: 2000, activeConversationId: 'p1' });
  assert.equal(res.state.cards.get('a').dismissed, true);
  assert.equal(res.visibleCards.length, 0);
  assert.equal(res.totalVisible, 0);

  res = core.reconcileSubagentCards(res.state, {
    p1: parent,
    a: subSummary(1, { role: 'Dismiss Me' }),
  }, { now: 3000, activeConversationId: 'p1' });
  assert.equal(res.state.cards.get('a').dismissed, true);
  assert.equal(res.state.cards.get('a').completedAt, 3000);
  assert.equal(res.visibleCards.length, 0);

  res = core.reconcileSubagentCards(res.state, running, { now: 4000, activeConversationId: 'p1' });
  assert.equal(res.state.cards.get('a').dismissed, false);
  assert.equal(res.state.cards.get('a').state, 'running');
  assert.equal(res.state.cards.get('a').completedAt, null);
  assert.deepEqual(res.visibleCards.map((card) => card.id), ['a']);
});

test('reconcileSubagentCards preserves card-owned fields across summary updates', () => {
  const parent = { status: 2, annotations: { title: 'Main Chat' } };
  let res = core.reconcileSubagentCards(null, {
    p1: parent,
    a: subSummary(2, { role: 'Worker', createdTime: 800, stepCount: 1 }),
  }, { now: 1000, activeConversationId: 'p1' });

  const card = res.state.cards.get('a');
  card.pinned = true;
  card.expanded = true;
  card.dismissed = true;
  card.progress = { checklist: { done: 1, total: 2, currentTitle: 'Next', items: [] } };
  card.progressVersion = 7;

  res = core.reconcileSubagentCards(res.state, {
    p1: parent,
    a: subSummary(2, { role: 'Worker', createdTime: 800, stepCount: 2 }),
  }, { now: 1500, activeConversationId: 'p1' });
  let updated = res.state.cards.get('a');
  assert.equal(updated.stepCount, 2);
  assert.equal(updated.pinned, true);
  assert.equal(updated.expanded, true);
  assert.equal(updated.dismissed, true);
  assert.deepEqual(updated.progress, { checklist: { done: 1, total: 2, currentTitle: 'Next', items: [] } });
  assert.equal(updated.progressVersion, 7);
  assert.equal(updated.startedAtMs, 800);
  assert.equal(updated.completedAt, null);
  assert.equal(res.visibleCards.length, 0);

  res = core.reconcileSubagentCards(res.state, {
    p1: parent,
    a: subSummary(1, { role: 'Worker', createdTime: 800, stepCount: 3 }),
  }, { now: 2000, activeConversationId: 'p1' });
  res = core.reconcileSubagentCards(res.state, {
    p1: parent,
    a: subSummary(1, { role: 'Worker', createdTime: 800, stepCount: 3 }),
  }, { now: 50000, activeConversationId: 'p1' });
  updated = res.state.cards.get('a');
  assert.equal(updated.state, 'done');
  assert.equal(updated.completedAt, 2000);
  assert.equal(updated.pinned, true);
  assert.equal(updated.expanded, true);
  assert.equal(updated.dismissed, true);
  assert.equal(updated.progressVersion, 7);
  assert.equal(updated.startedAtMs, 800);
  assert.equal(res.nextExpireInMs, null);
});

test('reconcileSubagentCards sorts visible cards by state, current conversation, and timestamps with maxVisible cap', () => {
  const parentCurrent = { status: 2, annotations: { title: 'Current' } };
  const parentOther = { status: 2, annotations: { title: 'Other' } };
  const summaries0 = {
    'current-parent': parentCurrent,
    'other-parent': parentOther,
    c1: subSummary(2, { parent: 'current-parent', role: 'C1', createdTime: 300 }),
    c2: subSummary(2, { parent: 'current-parent', role: 'C2', createdTime: 100 }),
    bg1: subSummary(2, { parent: 'other-parent', role: 'BG1', createdTime: 500 }),
    bg2: subSummary(2, { parent: 'other-parent', role: 'BG2', createdTime: 400 }),
    bg3: subSummary(2, { parent: 'other-parent', role: 'BG3', createdTime: 600 }),
  };
  let res = core.reconcileSubagentCards(null, summaries0, { now: 1000, activeConversationId: 'current-parent' });
  assert.deepEqual(res.visibleCards.map((card) => card.id), ['c1', 'c2', 'bg3', 'bg1', 'bg2']);
  assert.equal(res.totalVisible, 5);
  assert.equal(res.hiddenCount, 0);

  const summaries1 = {
    ...summaries0,
    c2: subSummary(1, { parent: 'current-parent', role: 'C2', createdTime: 100 }),
    bg2: subSummary(1, { parent: 'other-parent', role: 'BG2', createdTime: 400 }),
  };
  res = core.reconcileSubagentCards(res.state, summaries1, { now: 2000, activeConversationId: 'current-parent' });
  assert.deepEqual(res.visibleCards.map((card) => card.id), ['c1', 'bg3', 'bg1', 'c2', 'bg2']);

  const summaries2 = {
    ...summaries1,
    c1: subSummary(1, { parent: 'current-parent', role: 'C1', createdTime: 300 }),
    bg1: subSummary(1, { parent: 'other-parent', role: 'BG1', createdTime: 500 }),
  };
  res = core.reconcileSubagentCards(res.state, summaries2, { now: 3500, activeConversationId: 'current-parent' });
  assert.deepEqual(res.visibleCards.map((card) => card.id), ['bg3', 'c1', 'c2', 'bg1', 'bg2']);
  assert.equal(res.nextExpireInMs, 13500);

  const capped = core.reconcileSubagentCards(res.state, summaries2, {
    now: 3500,
    activeConversationId: 'current-parent',
    maxVisible: 2,
  });
  assert.deepEqual(capped.visibleCards.map((card) => card.id), ['bg3', 'c1']);
  assert.equal(capped.totalVisible, 5);
  assert.equal(capped.hiddenCount, 3);
  assert.equal(capped.nextExpireInMs, 13500);

  const hiddenAll = core.reconcileSubagentCards(res.state, summaries2, {
    now: 3500,
    activeConversationId: 'current-parent',
    maxVisible: 0,
  });
  assert.deepEqual(hiddenAll.visibleCards, []);
  assert.equal(hiddenAll.totalVisible, 5);
  assert.equal(hiddenAll.hiddenCount, 5);
});

test('formatElapsedCompact formats compact elapsed durations safely', () => {
  assert.equal(core.formatElapsedCompact(0), '0s');
  assert.equal(core.formatElapsedCompact(-10), '0s');
  assert.equal(core.formatElapsedCompact(NaN), '0s');
  assert.equal(core.formatElapsedCompact(undefined), '0s');
  assert.equal(core.formatElapsedCompact(500), '0s');
  assert.equal(core.formatElapsedCompact(9000), '9s');
  assert.equal(core.formatElapsedCompact(59000), '59s');
  assert.equal(core.formatElapsedCompact(60000), '1m');
  assert.equal(core.formatElapsedCompact(65000), '1m 5s');
  assert.equal(core.formatElapsedCompact(120000), '2m');
  assert.equal(core.formatElapsedCompact(3599000), '59m 59s');
  assert.equal(core.formatElapsedCompact(3600000), '1h');
  assert.equal(core.formatElapsedCompact(3660000), '1h 1m');
  assert.equal(core.formatElapsedCompact(7325000), '2h 2m');
});

test('getSubagentCardsCopy returns complete restrained copy for all five languages and falls back to zh-CN', () => {
  const base = core.getSubagentCardsCopy('zh-CN');
  const languages = ['zh-CN', 'zh-TW', 'yue', 'en', 'ja'];
  const stateKeys = ['running', 'cancelling', 'done', 'stopped', 'error'];
  const activityKinds = [
    'thinking',
    'responding',
    'reading_file',
    'editing_file',
    'running_command',
    'waiting_command',
    'searching',
    'web_search',
    'subagent',
    'mcp_tool',
    'waiting',
    'tool',
    'running',
  ];
  const flatKeys = [
    'title',
    'subagentLabel',
    'swarmLabel',
    'pin',
    'unpin',
    'pinned',
    'dismiss',
    'expand',
    'collapse',
    'currentConversation',
    'backgroundConversation',
    'parentLabel',
    'parentPrefix',
    'untitledParent',
    'progressLabel',
  ];
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

  for (const lang of languages) {
    const copy = core.getSubagentCardsCopy(lang);
    assert.deepEqual(Object.keys(copy).sort(), Object.keys(base).sort());
    assert.deepEqual(Object.keys(copy.states).sort(), [...stateKeys].sort());
    assert.deepEqual(Object.keys(copy.activity).sort(), [...activityKinds].sort());
    for (const key of flatKeys) {
      assert.equal(typeof copy[key], 'string', `${lang}.${key}`);
      assert.ok(copy[key].trim().length > 0, `${lang}.${key} should not be empty`);
      assert.equal(emojiRe.test(copy[key]), false, `${lang}.${key} should not contain emoji`);
    }
    for (const key of stateKeys) {
      assert.equal(typeof copy.states[key], 'string');
      assert.ok(copy.states[key].trim().length > 0);
      assert.equal(emojiRe.test(copy.states[key]), false);
    }
    for (const kind of activityKinds) {
      assert.equal(typeof copy.activity[kind], 'string');
      assert.ok(copy.activity[kind].trim().length > 0);
      assert.equal(emojiRe.test(copy.activity[kind]), false);
    }
  }

  assert.notEqual(core.getSubagentCardsCopy('en').title, base.title);
  assert.notEqual(core.getSubagentCardsCopy('yue').states.running, core.getSubagentCardsCopy('zh-TW').states.running);
  assert.deepEqual(core.getSubagentCardsCopy('unknown-lang'), base);

  const fresh = core.getSubagentCardsCopy('en');
  fresh.states.running = 'Changed';
  assert.equal(core.getSubagentCardsCopy('en').states.running, 'Running');
});

function createDomEnv() {
  let body = null;
  const makeEl = (tag) => {
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      nodeType: 1,
      parentElement: null,
      children: [],
      attrs: Object.create(null),
      style: {},
      _text: '',
      _rect: null,
      hidden: false,
      type: '',
      title: '',
      dataset: {},
      _listeners: new Map(),
    };
    let classes = new Set();
    Object.defineProperty(el, 'className', {
      get() { return Array.from(classes).join(' '); },
      set(value) { classes = new Set(String(value == null ? '' : value).split(/\s+/).filter(Boolean)); },
      enumerable: true,
    });
    Object.defineProperty(el, 'textContent', {
      get() {
        if (el.children.length === 0) return el._text;
        return el._text + el.children.map((child) => child.textContent).join('');
      },
      set(value) {
        el._text = String(value == null ? '' : value);
        for (const child of el.children) child.parentElement = null;
        el.children.length = 0;
      },
      enumerable: true,
    });
    Object.defineProperty(el, 'isConnected', {
      get() {
        let cur = el;
        while (cur) {
          if (cur === body) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      enumerable: true,
    });
    Object.defineProperty(el, 'firstElementChild', {
      get() { return el.children[0] || null; },
    });
    el.classList = {
      add(...names) {
        for (const name of names) if (name) classes.add(String(name));
      },
      remove(...names) {
        for (const name of names) classes.delete(String(name));
      },
      toggle(name, force) {
        const key = String(name);
        const has = classes.has(key);
        const next = force === undefined ? !has : Boolean(force);
        if (next) classes.add(key);
        else classes.delete(key);
        return next;
      },
      contains(name) { return classes.has(String(name)); },
    };
    el.setAttribute = (name, value) => {
      const key = String(name);
      const val = String(value);
      if (key === 'class') el.className = val;
      else el.attrs[key] = val;
      if (key === 'hidden') el.hidden = true;
    };
    el.getAttribute = (name) => {
      const key = String(name);
      if (key === 'class') return el.className;
      return Object.prototype.hasOwnProperty.call(el.attrs, key) ? el.attrs[key] : null;
    };
    el.hasAttribute = (name) => {
      const key = String(name);
      if (key === 'class') return classes.size > 0;
      return Object.prototype.hasOwnProperty.call(el.attrs, key);
    };
    el.removeAttribute = (name) => {
      const key = String(name);
      if (key === 'class') classes = new Set();
      else delete el.attrs[key];
      if (key === 'hidden') el.hidden = false;
    };
    el.appendChild = (child) => {
      if (!child) return child;
      if (child.parentElement) child.parentElement.removeChild(child);
      child.parentElement = el;
      el.children.push(child);
      return child;
    };
    el.removeChild = (child) => {
      const idx = el.children.indexOf(child);
      if (idx >= 0) {
        el.children.splice(idx, 1);
        if (child && typeof child === 'object') child.parentElement = null;
      }
      return child;
    };
    el.remove = () => {
      if (el.parentElement) el.parentElement.removeChild(el);
    };
    el.contains = (node) => {
      if (el === node) return true;
      return el.children.some((child) => child.contains(node));
    };
    el.matches = (sel) => matchesSelector(el, sel);
    el.closest = (sel) => {
      let cur = el;
      while (cur) {
        if (matchesSelector(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    };
    el.querySelectorAll = (sel) => {
      const out = [];
      const walk = (node) => {
        const children = node.children || [];
        for (const child of children) {
          if (matchesSelector(child, sel)) out.push(child);
          walk(child);
        }
      };
      walk(el);
      return out;
    };
    el.querySelector = (sel) => el.querySelectorAll(sel)[0] || null;
    el.addEventListener = (type, fn) => {
      let set = el._listeners.get(type);
      if (!set) {
        set = new Set();
        el._listeners.set(type, set);
      }
      set.add(fn);
    };
    el.removeEventListener = (type, fn) => {
      const set = el._listeners.get(type);
      if (set) set.delete(fn);
    };
    el.dispatch = (type, extra = {}) => {
      const ev = {
        type,
        target: el,
        currentTarget: el,
        defaultPrevented: false,
        preventDefault() { ev.defaultPrevented = true; },
        stopPropagation() { ev.stopped = true; },
        ...extra,
      };
      const set = el._listeners.get(type);
      if (set) for (const fn of Array.from(set)) fn.call(el, ev);
      return ev;
    };
    el.dispatchEvent = (ev) => el.dispatch(ev && ev.type || '', ev);
    el.click = () => el.dispatch('click');
    el.getBoundingClientRect = () => {
      const r = el._rect || { left: 0, top: 0, width: 0, height: 0 };
      const left = Number(r.left) || 0;
      const top = Number(r.top) || 0;
      const width = Number(r.width) || 0;
      const height = Number(r.height) || 0;
      return {
        left,
        top,
        width,
        height,
        right: r.right != null ? Number(r.right) : left + width,
        bottom: r.bottom != null ? Number(r.bottom) : top + height,
      };
    };
    return el;
  };

  body = makeEl('body');
  const docListeners = new Map();
  const documentMock = {
    body,
    documentElement: { lang: 'zh-CN' },
    createElement: (tag) => makeEl(tag),
    createTextNode: (text) => ({
      nodeType: 3,
      children: [],
      textContent: String(text == null ? '' : text),
      parentElement: null,
      contains(node) { return node === this; },
      remove() {},
    }),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    querySelector: (sel) => body.querySelector(sel),
    addEventListener: (type, fn) => {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type, fn) => {
      const set = docListeners.get(type);
      if (set) set.delete(fn);
    },
    listenerCount: (type) => {
      const set = docListeners.get(type);
      return set ? set.size : 0;
    },
    dispatch: (type, extra = {}) => {
      const ev = {
        type,
        target: documentMock,
        currentTarget: documentMock,
        defaultPrevented: false,
        preventDefault() { ev.defaultPrevented = true; },
        stopPropagation() { ev.stopped = true; },
        ...extra,
      };
      const set = docListeners.get(type);
      if (set) for (const fn of Array.from(set)) fn.call(documentMock, ev);
      return ev;
    },
  };

  const windowListeners = new Map();
  const windowMock = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: (type, fn) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type, fn) => {
      const set = windowListeners.get(type);
      if (set) set.delete(fn);
    },
    listenerCount: (type) => {
      const set = windowListeners.get(type);
      return set ? set.size : 0;
    },
    dispatch: (type, extra = {}) => {
      const ev = {
        type,
        target: windowMock,
        currentTarget: windowMock,
        defaultPrevented: false,
        preventDefault() { ev.defaultPrevented = true; },
        stopPropagation() { ev.stopped = true; },
        ...extra,
      };
      const set = windowListeners.get(type);
      if (set) for (const fn of Array.from(set)) fn.call(windowMock, ev);
      return ev;
    },
  };

  const storage = new Map();
  const localStorageMock = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, val) => { storage.set(key, String(val)); },
    removeItem: (key) => { storage.delete(key); },
    clear: () => storage.clear(),
  };

  const fetchCalls = [];
  const fetchMock = async (url, opts) => {
    fetchCalls.push({ url, opts });
    throw new Error('unexpected fetch');
  };

  const locationMock = { protocol: 'http:', hostname: 'localhost', pathname: '/', origin: 'http://localhost' };

  return {
    document: documentMock,
    window: windowMock,
    localStorage: localStorageMock,
    location: locationMock,
    fetch: fetchMock,
    fetchCalls,
    getComputedStyle: (el) => ({
      display: (el && el.style && el.style.display) || '',
      visibility: (el && el.style && el.style.visibility) || '',
    }),
    body,
    makeEl,
    appendHost(tag, opts = {}) {
      const el = makeEl(tag);
      if (opts.className) el.className = opts.className;
      if (opts.attrs) {
        for (const key of Object.keys(opts.attrs)) el.setAttribute(key, opts.attrs[key]);
      }
      if (opts.rect) el._rect = { ...opts.rect };
      body.appendChild(el);
      return el;
    },
  };
}

function installDomGlobals(env, clock) {
  const keys = ['document', 'window', 'localStorage', 'location', 'fetch', 'getComputedStyle'];
  const saved = new Map();
  for (const key of keys) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    try {
      Object.defineProperty(globalThis, key, {
        value: env[key],
        configurable: true,
        writable: true,
        enumerable: true,
      });
    } catch {
      try { globalThis[key] = env[key]; } catch {}
    }
  }
  const savedNow = Date.now;
  Date.now = () => clock.now;
  return () => {
    Date.now = savedNow;
    for (const key of keys) {
      const desc = saved.get(key);
      try {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete globalThis[key];
      } catch {}
    }
  };
}

function createFakeClock() {
  const clock = { now: 1000000 };
  const timers = new Map();
  let nextId = 1;
  const setTimeoutFn = (fn, ms) => {
    const delay = Math.max(0, Number(ms) || 0);
    const id = nextId++;
    timers.set(id, { fn, at: clock.now + delay });
    return id;
  };
  const clearTimeoutFn = (id) => {
    timers.delete(id);
  };
  const advance = (ms) => {
    const target = clock.now + Math.max(0, Number(ms) || 0);
    let guard = 0;
    while (true) {
      let chosenId = null;
      let chosen = null;
      for (const [id, timer] of timers) {
        if (timer.at > target) continue;
        if (!chosen || timer.at < chosen.at || (timer.at === chosen.at && id < chosenId)) {
          chosenId = id;
          chosen = timer;
        }
      }
      if (!chosen) break;
      timers.delete(chosenId);
      clock.now = chosen.at;
      chosen.fn();
      guard += 1;
      if (guard > 10000) throw new Error('fake timer loop exceeded');
    }
    clock.now = target;
  };
  return { clock, timers, setTimeoutFn, clearTimeoutFn, advance };
}

function createRendererFixture(t, options = {}) {
  const env = createDomEnv();
  const fakeClock = createFakeClock();
  const restoreGlobals = installDomGlobals(env, fakeClock.clock);
  const state = {
    activeConversationId: options.activeConversationId || 'p1',
    language: options.language || 'zh-CN',
    dark: Boolean(options.dark),
    palette: options.palette || 'host',
  };
  const hostState = {
    cascadeTrajectorySummaries: {},
    trajectorySummaries: { summaries: {} },
    conversation: { convoState: { cascadeId: state.activeConversationId } },
  };
  const openCalls = [];
  const store = { getState: () => hostState };
  const runtime = {
    cfg: {
      subagentCards: options.subagentCards !== false,
      language: state.language,
      paletteFollowSystem: Boolean(options.paletteFollowSystem),
    },
    destroyed: Boolean(options.destroyed),
    initialConfig: { language: state.language },
    setTimeout: fakeClock.setTimeoutFn,
    clearTimeout: fakeClock.clearTimeoutFn,
    getLang: () => state.language,
    ensureHooks: () => ({ svc: {}, store }),
    findHostReduxStore: () => store,
    foregroundConversationId: () => state.activeConversationId,
    resolveActiveConversationIdForHost: () => state.activeConversationId,
    normalizeCascadeId: (value) => String(value == null ? '' : value).trim(),
    sameCascadeId: (a, b) => {
      const left = String(a == null ? '' : a).trim();
      const right = String(b == null ? '' : b).trim();
      if (!left || !right) return false;
      if (left === right) return true;
      const tailA = left.split('/').filter(Boolean).pop() || '';
      const tailB = right.split('/').filter(Boolean).pop() || '';
      return Boolean(tailA && tailA === tailB);
    },
    isDarkTheme: () => state.dark,
    getEffectivePalette: () => state.palette,
    openSubagentsPane: (opts) => {
      openCalls.push(opts);
      return { ok: true, status: 'opened' };
    },
  };
  const api = createSubagentCards(runtime);
  const fixture = {
    env,
    runtime,
    api,
    hostState,
    store,
    state,
    openCalls,
    clock: fakeClock.clock,
    advance: fakeClock.advance,
    setSummaries(summaries) {
      hostState.trajectorySummaries = { summaries };
    },
    setCascadeSummaries(summaries) {
      hostState.cascadeTrajectorySummaries = summaries;
    },
    setActiveConversationId(id) {
      state.activeConversationId = id;
      hostState.conversation.convoState.cascadeId = id;
    },
    dispose() {
      try { api.teardownSubagentCards(); } catch {}
      restoreGlobals();
    },
  };
  t.after(() => fixture.dispose());
  return fixture;
}

function appendSubagentsIframe(env, {
  src = 'http://localhost:4020/agy-claude-studio--subagents/',
  slotUrl = src,
  sidecarId = 'agy-claude-studio/subagents',
  slotTestId = 'sidecar-iframe-slot',
} = {}) {
  const slot = env.makeEl('div');
  slot.setAttribute('data-testid', slotTestId);
  if (sidecarId) slot.setAttribute('data-sidecar-id', sidecarId);
  if (slotUrl) slot.setAttribute('data-sidecar-url', slotUrl);
  const iframe = env.makeEl('iframe');
  iframe.setAttribute('src', src);
  const posted = [];
  let failPosts = 0;
  const contentWindow = {
    postMessage(message, targetOrigin) {
      if (failPosts > 0) {
        failPosts -= 1;
        throw new Error('cold iframe');
      }
      posted.push({ message, targetOrigin });
    },
  };
  Object.defineProperty(iframe, 'contentWindow', { value: contentWindow, configurable: true });
  slot.appendChild(iframe);
  env.body.appendChild(slot);
  return {
    slot,
    iframe,
    contentWindow,
    posted,
    failNextPosts(count = 1) {
      failPosts = count;
    },
    messagesOfType(type) {
      return posted
        .filter((entry) => entry.message && entry.message.type === type)
        .map((entry) => entry.message);
    },
    dispatchLoad() {
      iframe.dispatch('load');
    },
  };
}

test('aux pane coordinator never mounts a floating dock and initializes existing subagents without opening the pane', (t) => {
  const f = createRendererFixture(t);
  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main Chat' } },
    'old-running': subSummary(2, { parent: 'p1', role: 'Old Worker' }),
  });
  f.api.syncSubagentCards();

  assert.equal(f.env.document.querySelector('.ag-cs-subagent-dock'), null);
  assert.equal(f.env.document.querySelector('[data-ag-cs-subagent-dock="1"]'), null);
  assert.equal(f.openCalls.length, 0, 'existing subagents on startup must not steal focus');
  assert.deepEqual(f.api.getSubagentCardsState(), {
    enabled: true,
    mode: 'aux-pane',
    count: 1,
    runningCount: 1,
    autoOpenedCount: 1,
    lastFocusedId: '',
  });
  f.api.positionSubagentDock();
  assert.equal(f.env.document.querySelector('.ag-cs-subagent-dock'), null);
});

test('newly launched running subagent auto-opens the right auxiliary pane once and posts focus plus activity to the subagents iframe', (t) => {
  const f = createRendererFixture(t);
  const frame = appendSubagentsIframe(f.env);
  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main Chat' } },
    'old-run': subSummary(2, { parent: 'p1', role: 'Old Worker', createdTime: 100 }),
  });
  f.api.syncSubagentCards();

  assert.equal(f.openCalls.length, 0);
  assert.equal(frame.messagesOfType('ag-cs:focus-subagent').length, 0);
  assert.ok(frame.posted.length > 0);
  assert.equal(frame.posted.every((entry) => entry.targetOrigin === 'http://localhost:4020'), true);
  assert.deepEqual(frame.messagesOfType('ag-cs:host-theme').at(-1), {
    type: 'ag-cs:host-theme',
    theme: 'light',
    palette: 'host',
    followSystem: false,
  });
  assert.deepEqual(frame.messagesOfType('ag-cs:active-conversation').at(-1), {
    type: 'ag-cs:active-conversation',
    conversationId: 'p1',
  });
  assert.deepEqual(frame.messagesOfType('ag-cs:subagent-activity'), [
    { type: 'ag-cs:subagent-activity', runningCount: 1, totalCount: 1 },
  ]);

  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main Chat' } },
    'old-run': subSummary(2, { parent: 'p1', role: 'Old Worker', createdTime: 100 }),
    'new-run': subSummary(2, { parent: 'p1', role: 'New Worker', createdTime: 200 }),
  });
  f.api.syncSubagentCards();

  assert.deepEqual(f.openCalls, [{ forceSwitch: true }]);
  assert.deepEqual(frame.messagesOfType('ag-cs:focus-subagent'), [
    { type: 'ag-cs:focus-subagent', subagentId: 'new-run' },
  ]);
  const activities = frame.messagesOfType('ag-cs:subagent-activity');
  assert.equal(activities.length, 2);
  assert.deepEqual(activities.at(-1), { type: 'ag-cs:subagent-activity', runningCount: 2, totalCount: 2 });
  assert.equal(frame.posted.every((entry) => entry.targetOrigin === 'http://localhost:4020'), true);
  assert.deepEqual(f.api.getSubagentCardsState(), {
    enabled: true,
    mode: 'aux-pane',
    count: 2,
    runningCount: 2,
    autoOpenedCount: 2,
    lastFocusedId: 'new-run',
  });
});

test('onActiveTrajectoryPayload seeds historical CLI agents without opening and auto-opens for a new running CLI step', (t) => {
  const f = createRendererFixture(t);
  const frame = appendSubagentsIframe(f.env);
  f.api.syncSubagentCards();
  assert.equal(typeof f.api.onActiveTrajectoryPayload, 'function');

  const historicalStep = {
    type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { createdAt: '2026-12-22T02:00:00Z' },
    runCommand: {
      commandLine: 'qodercli -p "Old task" --model sonnet',
      combinedOutput: 'Command exited with code 0\n\nCommand output:\nold result',
    },
  };

  f.api.onActiveTrajectoryPayload('p1', {
    trajectory: { steps: [historicalStep] },
  });
  assert.equal(f.openCalls.length, 0, 'historical CLI commands must not steal focus');
  assert.equal(frame.messagesOfType('ag-cs:focus-subagent').length, 0);
  assert.equal(f.api.getSubagentCardsState().autoOpenedCount, 1);

  const runningStep = {
    type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
    status: 'CORTEX_STEP_STATUS_RUNNING',
    metadata: { createdAt: '2026-12-22T03:00:00Z', toolSummary: 'New task' },
    runCommand: { commandLine: 'qodercli -p "New task" --model sonnet' },
  };
  f.api.onActiveTrajectoryPayload('p1', {
    steps: [historicalStep, runningStep],
    stepOffset: 0,
  });

  assert.deepEqual(f.openCalls, [{ forceSwitch: true }]);
  assert.deepEqual(frame.messagesOfType('ag-cs:focus-subagent'), [
    { type: 'ag-cs:focus-subagent', subagentId: 'cli:p1:1' },
  ]);
  assert.equal(f.api.getSubagentCardsState().lastFocusedId, 'cli:p1:1');
  assert.equal(f.api.getSubagentCardsState().autoOpenedCount, 2);
});

test('repeated updates for the same subagent never reopen the pane or resend focus', (t) => {
  const f = createRendererFixture(t);
  const frame = appendSubagentsIframe(f.env);
  f.setSummaries({ p1: { status: 2, annotations: { title: 'Main' } } });
  f.api.syncSubagentCards();

  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main' } },
    'new-run': subSummary(2, { parent: 'p1', role: 'Worker', stepCount: 1 }),
  });
  f.api.syncSubagentCards();
  assert.equal(f.openCalls.length, 1);
  assert.equal(frame.messagesOfType('ag-cs:focus-subagent').length, 1);

  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main' } },
    'new-run': subSummary(2, { parent: 'p1', role: 'Worker', stepCount: 2 }),
  });
  f.api.syncSubagentCards();
  f.api.syncSubagentCards();
  assert.equal(f.openCalls.length, 1);
  assert.equal(frame.messagesOfType('ag-cs:focus-subagent').length, 1);
  assert.equal(f.api.getSubagentCardsState().autoOpenedCount, 1);

  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main' } },
    'new-run': subSummary(1, { parent: 'p1', role: 'Worker', stepCount: 3 }),
  });
  f.api.syncSubagentCards();
  assert.equal(f.openCalls.length, 1);
  assert.equal(frame.messagesOfType('ag-cs:focus-subagent').length, 1);
});

test('interleaved native sync and CLI trajectory payloads keep activity signature stable without duplicate messages', (t) => {
  const f = createRendererFixture(t);
  const frame = appendSubagentsIframe(f.env);
  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main Chat' } },
    'native-run': subSummary(2, { parent: 'p1', role: 'Native Worker', createdTime: 100 }),
  });
  f.api.syncSubagentCards();

  const runningStep = {
    type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
    status: 'CORTEX_STEP_STATUS_RUNNING',
    metadata: { createdAt: '2026-12-22T03:00:00Z', toolSummary: 'CLI task' },
    runCommand: { commandLine: 'qodercli -p "CLI task" --model sonnet' },
  };
  const payload = { steps: [runningStep], stepOffset: 0 };
  f.api.onActiveTrajectoryPayload('p1', payload);

  const activities = frame.messagesOfType('ag-cs:subagent-activity');
  assert.equal(activities.length, 2);
  assert.deepEqual(activities.at(-1), { type: 'ag-cs:subagent-activity', runningCount: 2, totalCount: 2 });

  for (let i = 0; i < 4; i += 1) {
    f.api.syncSubagentCards();
    f.api.onActiveTrajectoryPayload('p1', payload);
  }
  assert.equal(
    frame.messagesOfType('ag-cs:subagent-activity').length,
    2,
    'unchanged native + CLI activity must not oscillate signatures or resend messages'
  );
});

test('pending focus is delivered once the subagents iframe mounts', (t) => {
  const f = createRendererFixture(t);
  f.setSummaries({ p1: { status: 2, annotations: { title: 'Main' } } });
  f.api.syncSubagentCards();

  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main' } },
    'new-run': subSummary(2, { parent: 'p1', role: 'Cold Worker' }),
  });
  f.api.syncSubagentCards();
  assert.deepEqual(f.openCalls, [{ forceSwitch: true }]);
  assert.equal(f.api.getSubagentCardsState().lastFocusedId, '');

  const frame = appendSubagentsIframe(f.env);
  f.api.syncSubagentCards();
  assert.deepEqual(frame.messagesOfType('ag-cs:focus-subagent'), [
    { type: 'ag-cs:focus-subagent', subagentId: 'new-run' },
  ]);
  assert.equal(f.api.getSubagentCardsState().lastFocusedId, 'new-run');

  f.api.syncSubagentCards();
  assert.equal(frame.messagesOfType('ag-cs:focus-subagent').length, 1);
});

test('pending focus is retried after a cold iframe fires load', (t) => {
  const f = createRendererFixture(t);
  const frame = appendSubagentsIframe(f.env);
  frame.failNextPosts(10);
  f.setSummaries({ p1: { status: 2, annotations: { title: 'Main' } } });
  f.api.syncSubagentCards();

  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main' } },
    'new-run': subSummary(2, { parent: 'p1', role: 'Cold Worker' }),
  });
  f.api.syncSubagentCards();
  assert.equal(frame.posted.length, 0);
  assert.equal(f.api.getSubagentCardsState().lastFocusedId, '');

  frame.failNextPosts(0);
  frame.dispatchLoad();
  assert.deepEqual(frame.messagesOfType('ag-cs:focus-subagent'), [
    { type: 'ag-cs:focus-subagent', subagentId: 'new-run' },
  ]);
  assert.equal(f.api.getSubagentCardsState().lastFocusedId, 'new-run');
  assert.equal(frame.messagesOfType('ag-cs:host-theme').length, 1);
  assert.equal(frame.messagesOfType('ag-cs:subagent-activity').length, 1);
});

test('coordinator answers verified iframe theme and conversation requests and ignores foreign sources', (t) => {
  const f = createRendererFixture(t, { dark: true, palette: 'obsidian-dark', paletteFollowSystem: true });
  const frame = appendSubagentsIframe(f.env);
  f.setSummaries({ p1: { status: 2, annotations: { title: 'Main' } } });
  f.api.syncSubagentCards();
  frame.posted.length = 0;

  f.env.window.dispatch('message', {
    source: frame.contentWindow,
    origin: 'http://localhost:4020',
    data: { type: 'ag-cs:request-host-theme' },
  });
  assert.deepEqual(frame.messagesOfType('ag-cs:host-theme'), [
    { type: 'ag-cs:host-theme', theme: 'dark', palette: 'obsidian-dark', followSystem: true },
  ]);

  f.setActiveConversationId('p2');
  f.env.window.dispatch('message', {
    source: frame.contentWindow,
    origin: 'http://localhost:4020',
    data: { type: 'ag-cs:request-active-conversation' },
  });
  assert.deepEqual(frame.messagesOfType('ag-cs:active-conversation'), [
    { type: 'ag-cs:active-conversation', conversationId: 'p2' },
  ]);

  const before = frame.posted.length;
  f.env.window.dispatch('message', {
    source: f.env.window,
    origin: 'http://localhost:4020',
    data: { type: 'ag-cs:request-host-theme' },
  });
  f.env.window.dispatch('message', {
    source: { postMessage() {} },
    origin: 'http://localhost:4020',
    data: { type: 'ag-cs:request-active-conversation' },
  });
  f.env.window.dispatch('message', {
    source: frame.contentWindow,
    origin: 'http://evil.example',
    data: { type: 'ag-cs:request-host-theme' },
  });
  f.env.window.dispatch('message', {
    source: frame.contentWindow,
    origin: 'http://localhost:4020',
    data: { type: 'ag-cs:unknown-message' },
  });
  assert.equal(frame.posted.length, before);

  frame.posted.length = 0;
  f.state.dark = false;
  f.state.palette = 'claude';
  f.setActiveConversationId('p3');
  f.api.syncSubagentCards();
  assert.deepEqual(frame.messagesOfType('ag-cs:host-theme').at(-1), {
    type: 'ag-cs:host-theme',
    theme: 'light',
    palette: 'claude',
    followSystem: true,
  });
  assert.deepEqual(frame.messagesOfType('ag-cs:active-conversation').at(-1), {
    type: 'ag-cs:active-conversation',
    conversationId: 'p3',
  });
});

test('coordinator ignores subagents iframe candidates on untrusted origins or mismatched sidecar ids', (t) => {
  const f = createRendererFixture(t);
  const evil = appendSubagentsIframe(f.env, { src: 'http://evil.example/agy-claude-studio--subagents/' });
  const studioSlot = appendSubagentsIframe(f.env, {
    src: 'http://localhost:4030/agy-claude-studio--studio/',
    sidecarId: 'agy-claude-studio/studio',
  });
  f.setSummaries({ p1: { status: 2, annotations: { title: 'Main' } } });
  f.api.syncSubagentCards();
  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main' } },
    'new-run': subSummary(2, { parent: 'p1', role: 'Worker' }),
  });
  f.api.syncSubagentCards();
  assert.equal(f.openCalls.length, 1);
  assert.equal(evil.posted.length, 0);
  assert.equal(studioSlot.posted.length, 0);
  assert.equal(f.api.getSubagentCardsState().lastFocusedId, '');
});

test('coordinator targets the visible iframe among multiple mounted subagents iframes for focus and message replies', (t) => {
  const f = createRendererFixture(t);
  const hidden = appendSubagentsIframe(f.env);
  const visible = appendSubagentsIframe(f.env);
  hidden.iframe._rect = { width: 0, height: 0 };
  visible.iframe._rect = { width: 598, height: 994 };
  f.setSummaries({ p1: { status: 2, annotations: { title: 'Main' } } });
  f.api.syncSubagentCards();

  assert.deepEqual(visible.messagesOfType('ag-cs:active-conversation').at(-1), {
    type: 'ag-cs:active-conversation',
    conversationId: 'p1',
  });
  assert.ok(hidden.messagesOfType('ag-cs:host-theme').length > 0, 'hidden iframe still receives theme');
  assert.ok(hidden.messagesOfType('ag-cs:active-conversation').length > 0, 'hidden iframe still receives conversation');

  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main' } },
    'new-run': subSummary(2, { parent: 'p1', role: 'Visible Worker' }),
  });
  f.api.syncSubagentCards();

  assert.deepEqual(visible.messagesOfType('ag-cs:focus-subagent'), [
    { type: 'ag-cs:focus-subagent', subagentId: 'new-run' },
  ]);
  assert.equal(hidden.messagesOfType('ag-cs:focus-subagent').length, 0, 'focus goes to the visible iframe');
  assert.equal(f.api.getSubagentCardsState().lastFocusedId, 'new-run');

  visible.posted.length = 0;
  hidden.posted.length = 0;
  f.env.window.dispatch('message', {
    source: visible.contentWindow,
    origin: 'http://localhost:4020',
    data: { type: 'ag-cs:request-host-theme' },
  });
  f.env.window.dispatch('message', {
    source: visible.contentWindow,
    origin: 'http://localhost:4020',
    data: { type: 'ag-cs:request-active-conversation' },
  });
  assert.equal(visible.messagesOfType('ag-cs:host-theme').length, 1);
  assert.deepEqual(visible.messagesOfType('ag-cs:active-conversation'), [
    { type: 'ag-cs:active-conversation', conversationId: 'p1' },
  ]);
  assert.equal(hidden.posted.length, 0, 'replies go only to the requesting iframe');

  visible.posted.length = 0;
  f.env.window.dispatch('message', {
    source: visible.contentWindow,
    origin: 'http://evil.example',
    data: { type: 'ag-cs:request-host-theme' },
  });
  assert.equal(visible.posted.length, 0, 'origin check is still enforced for the visible iframe');
});

test('focusConversation clicks a matching sidebar row by id, fiber props, or title', (t) => {
  const f = createRendererFixture(t);
  const clicks = [];
  const byId = f.env.appendHost('div', {
    attrs: { 'data-testid': 'conversation-row-sidebar', 'data-cascade-id': 'conv-1' },
  });
  byId.click = () => clicks.push('id');
  const byFiber = f.env.appendHost('div', { attrs: { 'data-testid': 'conversation-row-sidebar' } });
  byFiber.__reactFiber$test = { memoizedProps: { conversationId: 'conv-2' } };
  byFiber.click = () => clicks.push('fiber');
  const byTitle = f.env.appendHost('div', { attrs: { 'data-testid': 'conversation-row-sidebar' } });
  byTitle.textContent = '设计讨论';
  byTitle.click = () => clicks.push('title');

  assert.deepEqual(f.api.focusConversation('conv-1', 'ignored'), { ok: true });
  assert.deepEqual(f.api.focusConversation('conv-2', ''), { ok: true });
  assert.deepEqual(f.api.focusConversation('missing', '设计讨论'), { ok: true });
  assert.deepEqual(clicks, ['id', 'fiber', 'title']);
  assert.equal(f.api.getSubagentCardsState().lastFocusedId, 'missing');
  assert.deepEqual(f.api.focusConversation('nope', '不存在'), { ok: false });
  assert.deepEqual(f.api.focusConversation('', 'x'), { ok: false });
});

test('disabling or tearing down subagentCards removes listeners and resets state', (t) => {
  const f = createRendererFixture(t);
  const frame = appendSubagentsIframe(f.env);
  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main' } },
    'old-run': subSummary(2, { parent: 'p1', role: 'Worker' }),
  });
  f.api.syncSubagentCards();
  assert.equal(f.env.window.listenerCount('message'), 1);
  assert.equal(f.api.getSubagentCardsState().enabled, true);

  f.runtime.cfg.subagentCards = false;
  f.api.syncSubagentCards();
  assert.equal(f.env.window.listenerCount('message'), 0);
  assert.deepEqual(f.api.getSubagentCardsState(), {
    enabled: false,
    mode: 'aux-pane',
    count: 0,
    runningCount: 0,
    autoOpenedCount: 0,
    lastFocusedId: '',
  });

  const before = frame.posted.length;
  f.env.window.dispatch('message', {
    source: frame.contentWindow,
    origin: 'http://localhost:4020',
    data: { type: 'ag-cs:request-host-theme' },
  });
  assert.equal(frame.posted.length, before);

  f.runtime.cfg.subagentCards = true;
  f.api.syncSubagentCards();
  assert.equal(f.env.window.listenerCount('message'), 1);
  assert.equal(f.api.getSubagentCardsState().enabled, true);
  assert.equal(f.api.getSubagentCardsState().autoOpenedCount, 1);
  assert.equal(f.openCalls.length, 0);

  f.api.teardownSubagentCards();
  assert.equal(f.env.window.listenerCount('message'), 0);
  assert.deepEqual(f.api.getSubagentCardsState(), {
    enabled: true,
    mode: 'aux-pane',
    count: 0,
    runningCount: 0,
    autoOpenedCount: 0,
    lastFocusedId: '',
  });
  frame.posted.length = 0;
  frame.dispatchLoad();
  assert.equal(frame.posted.length, 0, 'iframe load listener is detached on teardown');
});

test('extractSubagentTimelineFromSteps parses task prompts, thinking, tools, outputs, errors, and responses', () => {
  const steps = [
    null,
    {
      type: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: { createdAt: '2026-11-25T02:00:00Z' },
      systemMessage: {
        text: [
          '<SYSTEM_MESSAGE>',
          '[Message]',
          'timestamp=2026-11-25T02:00:00Z content=SessionStart hook injected context',
          '[Message]',
          'timestamp=2026-11-25T02:00:01Z content=记忆宫殿 Atlas 记忆同步完成',
          '</SYSTEM_MESSAGE>',
        ].join('\n'),
      },
    },
    {
      type: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: { createdAt: '2026-11-25T02:00:02Z' },
      systemMessage: {
        text:
          '<SYSTEM_MESSAGE>\n[Message] timestamp=2026-11-25T02:00:02Z content=Fix the parser bug in src/parser.js\n</SYSTEM_MESSAGE>',
      },
    },
    { type: 'CORTEX_STEP_TYPE_CHECKPOINT', status: 'CORTEX_STEP_STATUS_DONE' },
    { type: 'CORTEX_STEP_TYPE_EPHEMERAL_MESSAGE', status: 'CORTEX_STEP_STATUS_DONE' },
    {
      type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: { createdAt: '2026-11-25T02:00:03Z' },
      plannerResponse: {
        thinking: 'I should read the parser first.\nThen fix the bug.',
        toolCalls: [
          {
            id: 'call-1',
            name: 'read_file',
            argumentsJson: JSON.stringify({ Path: '/repo/src/parser.js', StartLine: 1 }),
          },
          {
            id: 'call-book',
            name: 'update_steps',
            argumentsJson: JSON.stringify({ steps: [{ title: 'Fix', status: 'pending' }] }),
          },
        ],
      },
    },
    toolStep('update_steps', { steps: [{ title: 'Fix', status: 'in_progress' }] }),
    toolStep('update_focus', { focus: 'Reading parser' }),
    {
      type: 'CORTEX_STEP_TYPE_VIEW_FILE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: {
        createdAt: '2026-11-25T02:00:05Z',
        toolCall: {
          id: 'call-1',
          name: 'read_file',
          argumentsJson: JSON.stringify({
            Path: '/repo/src/parser.js',
            StartLine: 1,
            EndLine: 40,
          }),
        },
      },
      viewFile: { absolutePathUri: 'file:///repo/src/parser.js', content: 'const a = 1;' },
    },
    {
      type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: {
        createdAt: '2026-11-25T02:00:06Z',
        toolCall: {
          name: 'run_command',
          argumentsJson: JSON.stringify({ CommandLine: 'node --test' }),
        },
      },
      runCommand: {
        commandLine: 'node --test',
        combinedOutput: 'not ok 1 - parser failed',
        exitCode: 1,
      },
    },
    {
      type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      status: 'CORTEX_STEP_STATUS_GENERATING',
      metadata: { createdAt: '2026-11-25T02:00:07Z' },
      plannerResponse: {
        thinking: 'Now I will search the docs',
        toolCalls: [
          {
            id: 'call-2',
            name: 'search_web',
            argumentsJson: JSON.stringify({ query: 'parser docs' }),
          },
        ],
      },
    },
    {
      type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: { createdAt: '2026-11-25T02:00:08Z' },
      plannerResponse: {
        response: 'draft response',
        modifiedResponse: 'Final answer v2',
      },
    },
  ];

  const timeline = core.extractSubagentTimelineFromSteps(steps);
  assert.equal(timeline.totalSteps, steps.length);
  assert.equal(timeline.truncatedCount, 0);
  assert.equal(timeline.items.length, 7);

  const tasks = timeline.items.filter((item) => item.kind === 'task');
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].stepIndex, 2);
  assert.equal(tasks[0].text, 'Fix the parser bug in src/parser.js');
  assert.equal(tasks[0].createdAtMs, Date.parse('2026-11-25T02:00:02Z'));

  const thinkings = timeline.items.filter((item) => item.kind === 'thinking');
  assert.equal(thinkings.length, 2);
  assert.equal(thinkings[0].stepIndex, 5);
  assert.equal(thinkings[0].text, 'I should read the parser first.\nThen fix the bug.');
  assert.equal(thinkings[0].preview, 'I should read the parser first.');
  assert.equal(thinkings[0].active, false);
  assert.equal(thinkings[0].createdAtMs, Date.parse('2026-11-25T02:00:03Z'));
  assert.equal(thinkings[1].text, 'Now I will search the docs');
  assert.equal(thinkings[1].active, true);

  const tools = timeline.items.filter((item) => item.kind === 'tool');
  assert.equal(tools.length, 3);
  assert.deepEqual(
    tools.map((item) => item.toolName),
    ['read_file', 'run_command', 'search_web']
  );
  const readTool = tools[0];
  assert.equal(readTool.stepIndex, 8);
  assert.equal(readTool.activityKind, 'reading_file');
  assert.equal(readTool.detail, 'parser.js:1-40');
  assert.equal(readTool.status, 'done');
  assert.match(readTool.argsPreview, /Path: \/repo\/src\/parser\.js/);
  assert.match(readTool.argsPreview, /EndLine: 40/);
  assert.equal(readTool.outputPreview, 'const a = 1;');
  assert.equal(readTool.createdAtMs, Date.parse('2026-11-25T02:00:05Z'));

  const commandTool = tools[1];
  assert.equal(commandTool.activityKind, 'running_command');
  assert.equal(commandTool.detail, 'node --test');
  assert.equal(commandTool.status, 'error');
  assert.match(commandTool.argsPreview, /CommandLine: node --test/);
  assert.equal(commandTool.outputPreview, 'not ok 1 - parser failed');

  const pendingTool = tools[2];
  assert.equal(pendingTool.stepIndex, 10);
  assert.equal(pendingTool.activityKind, 'web_search');
  assert.equal(pendingTool.detail, 'parser docs');
  assert.equal(pendingTool.status, 'running');
  assert.equal(pendingTool.argsPreview, 'query: parser docs');
  assert.equal(pendingTool.outputPreview, '');

  const responses = timeline.items.filter((item) => item.kind === 'response');
  assert.equal(responses.length, 1);
  assert.equal(responses[0].text, 'Final answer v2');
  assert.equal(responses[0].active, false);
  assert.equal(responses[0].createdAtMs, Date.parse('2026-11-25T02:00:08Z'));

  assert.equal(timeline.items.some((item) => item.toolName === 'update_steps'), false);
  assert.equal(timeline.items.some((item) => item.toolName === 'update_focus'), false);
  assert.equal('progress' in timeline, true);
  assert.equal(timeline.progress.focusText, 'Reading parser');
});

test('extractSubagentTimelineFromSteps supports simplified transcripts, USER_INPUT tasks, truncation, and maxItems', () => {
  const simplified = core.extractSubagentTimelineFromSteps([
    ,
    { type: 'USER_INPUT', text: '<USER_REQUEST>Simplify task</USER_REQUEST>', createdAt: '2026-11-25T03:00:00Z' },
    { type: 'PLANNER_RESPONSE', status: 'GENERATING', thinking: 'hmm', response: 'ok' },
    {
      type: 'GENERIC',
      status: 'DONE',
      content: 'tool output',
      tool_calls: [{ name: 'grep_search', arguments: { Query: 'foo' } }],
    },
  ]);
  assert.equal(simplified.totalSteps, 4);
  assert.equal(simplified.items[0].kind, 'task');
  assert.equal(simplified.items[0].text, 'Simplify task');
  assert.equal(simplified.items[0].stepIndex, 1);
  assert.equal(simplified.items[1].kind, 'thinking');
  assert.equal(simplified.items[1].active, true);
  assert.equal(simplified.items[2].kind, 'response');
  assert.equal(simplified.items[2].text, 'ok');
  assert.equal(simplified.items[3].kind, 'tool');
  assert.equal(simplified.items[3].activityKind, 'searching');
  assert.equal(simplified.items[3].toolName, 'grep_search');
  assert.equal(simplified.items[3].detail, 'foo');
  assert.equal(simplified.items[3].argsPreview, 'Query: foo');
  assert.equal(simplified.items[3].outputPreview, 'tool output');

  const longOutput = 'O'.repeat(200);
  const longThinking = 'T'.repeat(200);
  const steps = [
    {
      type: 'CORTEX_STEP_TYPE_USER_INPUT',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: { createdAt: 1700000000000 },
      userInput: { userResponse: 'Run long task' },
    },
    {
      type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: { createdAt: 1700000001000 },
      plannerResponse: { thinking: longThinking },
    },
    ...Array.from({ length: 8 }, (_, idx) => ({
      type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: {
        createdAt: 1700000002000 + idx,
        toolCall: {
          name: 'run_command',
          argumentsJson: JSON.stringify({ CommandLine: `echo ${idx}` }),
        },
      },
      runCommand: {
        commandLine: `echo ${idx}`,
        combinedOutput: `${longOutput}-${idx}`,
        exitCode: 0,
      },
    })),
    {
      type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: { createdAt: 1700000010000 },
      plannerResponse: { response: 'All done' },
    },
  ];

  const base = core.extractSubagentTimelineFromSteps(steps);
  const limited = core.extractSubagentTimelineFromSteps(steps, {
    maxOutputChars: 50,
    maxThinkingChars: 20,
  });
  const thinking = limited.items.find((item) => item.kind === 'thinking');
  assert.equal(thinking.text.length, 20);
  assert.ok(thinking.preview.length <= 96);
  const firstTool = limited.items.find((item) => item.kind === 'tool');
  assert.equal(firstTool.outputPreview.length, 50);
  assert.ok(firstTool.outputPreview.startsWith('OOOO'));
  assert.equal(limited.truncatedCount, 0);

  const capped = core.extractSubagentTimelineFromSteps(steps, { maxItems: 4 });
  assert.equal(capped.items.length, 4);
  assert.equal(capped.items[0].kind, 'task');
  assert.equal(capped.items[0].text, 'Run long task');
  assert.deepEqual(capped.items.slice(1), base.items.slice(-3));
  assert.equal(capped.truncatedCount, base.items.length - 4);
  assert.equal(capped.totalSteps, steps.length);
});

test('mergeSubagentProgress preserves previous checklist and running focus while preferring latest activity', () => {
  const prev = {
    activity: {
      kind: 'running_command',
      detail: 'old',
      toolName: 'run_command',
      waiting: false,
      startedAt: 0,
    },
    focusText: 'Old focus',
    checklist: {
      done: 1,
      total: 2,
      currentTitle: 'Next',
      items: [
        { title: 'A', status: 'done' },
        { title: 'Next', status: 'pending' },
      ],
    },
  };
  const next = {
    activity: {
      kind: 'thinking',
      detail: 'new',
      toolName: '',
      waiting: false,
      startedAt: 0,
    },
    focusText: '',
    checklist: null,
  };

  const merged = core.mergeSubagentProgress(prev, next);
  assert.deepEqual(merged.activity, next.activity);
  assert.equal(merged.focusText, 'Old focus');
  assert.deepEqual(merged.checklist, prev.checklist);

  const nextWithValues = {
    activity: null,
    focusText: 'New focus',
    checklist: { done: 2, total: 2, currentTitle: '', items: [] },
  };
  const mergedWithValues = core.mergeSubagentProgress(prev, nextWithValues);
  assert.deepEqual(mergedWithValues.activity, prev.activity);
  assert.equal(mergedWithValues.focusText, 'New focus');
  assert.deepEqual(mergedWithValues.checklist, nextWithValues.checklist);

  const mergedDone = core.mergeSubagentProgress(prev, { ...next, state: 'done' });
  assert.equal(mergedDone.focusText, '');
  assert.deepEqual(mergedDone.checklist, prev.checklist);
  assert.deepEqual(mergedDone.activity, next.activity);

  const mergedRunning = core.mergeSubagentProgress(prev, { ...next, state: 'running' });
  assert.equal(mergedRunning.focusText, 'Old focus');
  assert.deepEqual(core.mergeSubagentProgress(null, null), {
    activity: null,
    focusText: '',
    checklist: null,
  });
});

test('extractSubagentProgressFromSteps stops focus scanning at USER_INPUT turn boundaries', () => {
  const stale = core.extractSubagentProgressFromSteps([
    { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE' },
    toolStep('update_focus', { focus: 'First turn focus' }),
    { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE' },
  ]);
  assert.equal(stale.focusText, '');

  const currentTurn = core.extractSubagentProgressFromSteps([
    { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE' },
    toolStep('update_focus', { focus: 'First turn focus' }),
    { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE' },
    toolStep('update_focus', { focus: 'Current turn focus' }),
  ]);
  assert.equal(currentTurn.focusText, 'Current turn focus');
});

test('getSubagentCardsCopy provides complete detail panel copy for all five languages', () => {
  const detailKeys = [
    'detailOpen',
    'detailClose',
    'detailRefresh',
    'detailLoading',
    'detailEmpty',
    'detailTask',
    'detailThinking',
    'detailResponse',
    'detailArgs',
    'detailOutput',
    'detailScrollBottom',
    'detailParentJump',
  ];
  const languages = ['zh-CN', 'zh-TW', 'yue', 'en', 'ja'];
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

  for (const lang of languages) {
    const copy = core.getSubagentCardsCopy(lang);
    for (const key of detailKeys) {
      assert.equal(typeof copy[key], 'string', `${lang}.${key}`);
      assert.ok(copy[key].trim().length > 0, `${lang}.${key} should not be empty`);
      assert.equal(emojiRe.test(copy[key]), false, `${lang}.${key} should not contain emoji`);
    }
  }
  assert.equal(core.getSubagentCardsCopy('zh-CN').detailOpen, '查看详情');
  assert.equal(core.getSubagentCardsCopy('en').detailOpen, 'View details');
  assert.equal(core.getSubagentCardsCopy('en').detailParentJump, 'Open parent chat');
  assert.notEqual(
    core.getSubagentCardsCopy('zh-TW').detailClose,
    core.getSubagentCardsCopy('yue').detailClose
  );
});

test('stripAnsi removes CSI/OSC sequences and normalizes line endings', () => {
  assert.equal(
    core.stripAnsi('\u001b[31mred\u001b[0m\r\nline2\rline3\u001b]0;title\u0007'),
    'red\nline2\nline3'
  );
  assert.equal(core.stripAnsi('\u001b[1;32mok\u001b[m\u001b]8;;https://x\u001b\\link'), 'oklink');
  assert.equal(core.stripAnsi(''), '');
  assert.equal(core.stripAnsi(null), '');
});

test('parseCliAgentId parses valid CLI ids and rejects malformed ids', () => {
  assert.deepEqual(core.parseCliAgentId('cli:conv-123:0'), {
    parentConversationId: 'conv-123',
    stepIndex: 0,
  });
  assert.deepEqual(core.parseCliAgentId('cli:conv-123:42'), {
    parentConversationId: 'conv-123',
    stepIndex: 42,
  });

  for (const invalid of [
    null,
    undefined,
    '',
    'cli:conv-1',
    'cli::1',
    'cli:conv-1:-1',
    'cli:conv-1:abc',
    'cli:conv-1:1.5',
    'cli:conv 1:1',
    'cli:conv:1:2',
    'cli:..:1',
    'cli:a..b:1',
    'subconv:conv-1:1',
  ]) {
    assert.equal(core.parseCliAgentId(invalid), null, `expected null for ${JSON.stringify(invalid)}`);
  }
});

test('detectCliAgentCommand detects supported CLIs and extracts model, workdir, and prompt', () => {
  assert.deepEqual(core.detectCliAgentCommand('qodercli -p "Fix bug"'), {
    cliTool: 'qodercli',
    cliLabel: 'Qoder CLI',
    model: '',
    workdir: '',
    promptText: 'Fix bug',
    matchedSegment: 'qodercli -p "Fix bug"',
  });

  const qoder = core.detectCliAgentCommand(
    'FOO=1 timeout 30s env BAR="x y" nohup /usr/local/bin/qodercli --print --model=claude-sonnet -w /repo "Fix parser" > out.log 2>&1 &'
  );
  assert.equal(qoder.cliTool, 'qodercli');
  assert.equal(qoder.cliLabel, 'Qoder CLI');
  assert.equal(qoder.model, 'claude-sonnet');
  assert.equal(qoder.workdir, '/repo');
  assert.equal(qoder.promptText, 'Fix parser');

  const qoderCwd = core.detectCliAgentCommand('nice -n 10 qodercli -m gpt -C /repo -p hi');
  assert.equal(qoderCwd.model, 'gpt');
  assert.equal(qoderCwd.workdir, '/repo');
  assert.equal(qoderCwd.promptText, 'hi');

  const codex = core.detectCliAgentCommand('codex exec -m gpt-5 "fix tests"');
  assert.equal(codex.cliTool, 'codex');
  assert.equal(codex.cliLabel, 'Codex CLI');
  assert.equal(codex.model, 'gpt-5');
  assert.equal(codex.promptText, 'fix tests');

  assert.equal(core.detectCliAgentCommand('codex -p "single"').promptText, 'single');
  assert.equal(core.detectCliAgentCommand('codex --prompt "single"').cliLabel, 'Codex CLI');

  const kimi = core.detectCliAgentCommand('kimi --print --prompt "review"');
  assert.equal(kimi.cliTool, 'kimi');
  assert.equal(kimi.cliLabel, 'Kimi CLI');
  assert.equal(kimi.promptText, 'review');
  assert.equal(core.detectCliAgentCommand('kimi -p "review"').promptText, 'review');

  const grok = core.detectCliAgentCommand('grok --single "explain"');
  assert.equal(grok.cliTool, 'grok');
  assert.equal(grok.cliLabel, 'Grok CLI');
  assert.equal(grok.promptText, 'explain');
  assert.equal(core.detectCliAgentCommand('grok -p "explain"').promptText, 'explain');
  assert.equal(core.detectCliAgentCommand('grok --prompt "explain"').promptText, 'explain');

  const hermes = core.detectCliAgentCommand('hermes chat -q "summarize"');
  assert.equal(hermes.cliTool, 'hermes');
  assert.equal(hermes.cliLabel, 'Hermes CLI');
  assert.equal(hermes.promptText, 'summarize');
  assert.equal(core.detectCliAgentCommand('hermes -z "summarize"').promptText, 'summarize');

  const claude = core.detectCliAgentCommand('claude --print --model opus "hello"');
  assert.equal(claude.cliTool, 'claude');
  assert.equal(claude.cliLabel, 'Claude CLI');
  assert.equal(claude.model, 'opus');
  assert.equal(claude.promptText, 'hello');
});

test('detectCliAgentCommand handles heredocs, quoted separators, and rejects false positives', () => {
  const heredoc = core.detectCliAgentCommand(
    "qodercli -p <<'PROMPT'\nPlease check qodercli and codex mentions here\nPROMPT"
  );
  assert.equal(heredoc.cliTool, 'qodercli');
  assert.equal(heredoc.promptText, 'Please check qodercli and codex mentions here');

  const heredocTabs = core.detectCliAgentCommand(
    'qodercli --print <<-EOF\n\tprompt body\n\tEOF'
  );
  assert.equal(heredocTabs.promptText, 'prompt body');

  const quoted = core.detectCliAgentCommand("cd /repo && qodercli -p 'a; b | c && d'");
  assert.equal(quoted.promptText, 'a; b | c && d');
  assert.equal(quoted.matchedSegment, "qodercli -p 'a; b | c && d'");

  assert.equal(core.detectCliAgentCommand("cat <<'EOF'\nqodercli -p nope\nEOF"), null);
  assert.equal(core.detectCliAgentCommand('node -e \'require("child_process").execSync("qodercli -p hi")\''), null);
  assert.equal(core.detectCliAgentCommand('grep qodercli src/file.js'), null);
  assert.equal(core.detectCliAgentCommand('echo qodercli -p hi'), null);
  assert.equal(core.detectCliAgentCommand(''), null);

  for (const rejected of [
    'qodercli --help',
    'qodercli -h',
    'qodercli --version',
    'qodercli -v',
    'qodercli --list-models',
    'qodercli login',
    'qodercli logout',
    'qodercli auth status',
    'qodercli config set x',
    'qodercli',
    'codex --version',
    'codex login',
    'codex --help',
    'codex',
    'kimi login',
    'kimi doctor',
    'kimi --version',
    'grok doctor',
    'grok --help',
    'hermes --version',
    'hermes --help',
    'hermes',
    'claude --version',
    'claude --help',
    'claude "no print flag"',
  ]) {
    assert.equal(core.detectCliAgentCommand(rejected), null, `expected null for ${rejected}`);
  }
});

test('extractCliAgentsFromSteps extracts running, background, completed, error, and cancelled states', () => {
  const now = Date.parse('2026-11-25T03:00:00Z');
  const steps = [
    {
      type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
      status: 'CORTEX_STEP_STATUS_RUNNING',
      metadata: { createdAt: '2026-11-25T02:00:00Z', toolSummary: 'Fix login flow' },
      runCommand: {
        commandLine: 'qodercli -p "Fix login" --model sonnet -w /repo/app',
      },
    },
    {
      type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: { createdAt: '2026-11-25T02:00:10Z' },
      runCommand: {
        commandLine: 'codex exec "background work"',
        combinedOutput:
          'Tool is running as a background task. Task id is "conv-1/task-2". Output will be saved to file:///home/u/.system_generated/tasks/task-2.log',
      },
    },
    {
      type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: { createdAt: '2026-11-25T02:00:20Z' },
      runCommand: {
        commandLine: 'kimi -p "background done"',
        combinedOutput: {
          full: 'Tool is running as a background task. Task id is "conv-1/task-3".',
          truncated: 'placeholder',
        },
      },
    },
    {
      type: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: {
        createdAt: '2026-11-25T02:01:00Z',
        sourceSteps: [{ stepIndex: 2 }],
      },
      systemMessage: {
        text: [
          '<SYSTEM_MESSAGE>',
          '[Message] sender=conv-1/task-3 content=Task id "conv-1/task-3" finished with result:',
          'Command exited with code 0',
          '',
          'Command output:',
          'background complete',
          '</SYSTEM_MESSAGE>',
        ].join('\n'),
      },
    },
    {
      type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: { createdAt: '2026-11-25T02:00:30Z' },
      runCommand: {
        commandLine: 'grok -p "failing run"',
        combinedOutput: 'Command exited with code 2\n\nCommand output:\nfailed',
        exitCode: 2,
      },
    },
    {
      type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
      status: 4,
      metadata: { createdAt: '2026-11-25T02:00:40Z' },
      runCommand: {
        commandLine: 'claude -p "numeric error"',
        combinedOutput: 'boom',
      },
    },
    {
      type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
      status: 5,
      metadata: { createdAt: '2026-11-25T02:00:50Z' },
      runCommand: {
        commandLine: 'hermes chat -q "numeric cancel"',
      },
    },
    {
      type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
      status: 'CORTEX_STEP_STATUS_DONE',
      userRejected: true,
      metadata: { createdAt: '2026-11-25T02:00:55Z' },
      runCommand: { commandLine: 'claude -p "rejected run"' },
    },
    toolStep('run_command', { CommandLine: 'claude -p "generic shape"' }, {
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: {
        createdAt: '2026-11-25T02:01:10Z',
        toolCall: { name: 'run_command', argumentsJson: JSON.stringify({ CommandLine: 'claude -p "generic shape"' }) },
      },
      generic: { output: 'Command exited with code 0\n\nCommand output:\ndone' },
    }),
    toolStep('run_command', { CommandLine: 'echo not a cli agent' }),
  ];

  const entries = core.extractCliAgentsFromSteps(steps, {
    parentConversationId: 'conv-1',
    parentTitle: 'Main Chat',
    isCurrentConversation: true,
    now,
  });
  assert.equal(entries.length, 8);

  const syncRunning = entries[0];
  assert.equal(syncRunning.id, 'cli:conv-1:0');
  assert.equal(syncRunning.kind, 'cli-agent');
  assert.equal(syncRunning.cliTool, 'qodercli');
  assert.equal(syncRunning.cliLabel, 'Qoder CLI');
  assert.equal(syncRunning.model, 'sonnet');
  assert.equal(syncRunning.workdir, '/repo/app');
  assert.equal(syncRunning.role, 'Fix login flow');
  assert.equal(syncRunning.title, 'Fix login flow');
  assert.equal(syncRunning.typeName, 'Qoder CLI');
  assert.equal(syncRunning.parentConversationId, 'conv-1');
  assert.equal(syncRunning.parentTitle, 'Main Chat');
  assert.equal(syncRunning.rootConversationId, 'conv-1');
  assert.equal(syncRunning.isCurrentConversation, true);
  assert.equal(syncRunning.state, 'running');
  assert.equal(syncRunning.stepCount, 1);
  assert.equal(syncRunning.liveStepCount, 1);
  assert.equal(syncRunning.createdAtMs, Date.parse('2026-11-25T02:00:00Z'));
  assert.equal(syncRunning.updatedAtMs, now);
  assert.equal(syncRunning._promptText, 'Fix login');
  assert.equal(syncRunning._commandLine, 'qodercli -p "Fix login" --model sonnet -w /repo/app');
  assert.equal(syncRunning.progress.activity.kind, 'running_command');
  assert.equal(syncRunning.progress.activity.detail, 'Fix login flow');

  const bgRunning = entries[1];
  assert.equal(bgRunning.cliTool, 'codex');
  assert.equal(bgRunning.state, 'running');
  assert.equal(bgRunning.taskId, 'conv-1/task-2');
  assert.equal(bgRunning._taskLogPath, 'file:///home/u/.system_generated/tasks/task-2.log');
  assert.equal(bgRunning.role, 'background work');

  const bgDone = entries[2];
  assert.equal(bgDone.cliTool, 'kimi');
  assert.equal(bgDone.state, 'done');
  assert.equal(bgDone.exitCode, 0);
  assert.equal(bgDone.taskId, 'conv-1/task-3');
  assert.equal(bgDone.updatedAtMs, Date.parse('2026-11-25T02:01:00Z'));
  assert.match(bgDone._outputText, /background complete/);

  const failed = entries[3];
  assert.equal(failed.cliTool, 'grok');
  assert.equal(failed.state, 'error');
  assert.equal(failed.exitCode, 2);

  assert.equal(entries[4].state, 'error');
  assert.equal(entries[5].state, 'cancelled');
  assert.equal(entries[6].state, 'cancelled');
  assert.equal(entries[7].cliTool, 'claude');
  assert.equal(entries[7].state, 'done');
  assert.equal(entries[7].exitCode, 0);
  assert.equal(entries[7].role, 'generic shape');

  const offsetEntries = core.extractCliAgentsFromSteps(
    [steps[0]],
    { stepOffset: 5, parentConversationId: 'conv-9', now }
  );
  assert.equal(offsetEntries.length, 1);
  assert.equal(offsetEntries[0].id, 'cli:conv-9:5');
  assert.equal(offsetEntries[0].stepIndex, 5);
  assert.equal(offsetEntries[0].title, offsetEntries[0].role);
});

test('extractCliAgentsFromSteps resolves background completion by sender/task id without sourceSteps', () => {
  const now = Date.parse('2026-11-25T04:00:00Z');
  const entries = core.extractCliAgentsFromSteps(
    [
      {
        type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: { createdAt: '2026-11-25T03:00:00Z' },
        runCommand: {
          commandLine: 'qodercli -p <<\'EOF\'\nRun background task\nEOF',
          combinedOutput:
            'Tool is running as a background task. Task id is "conv-7/task-4".\nOutput will be saved to file:///tmp/conv/.system_generated/tasks/task-4.log',
        },
      },
      {
        step: {
          case: 'systemMessage',
          value: {
            text: '[Message] sender=conv-7/task-4 content=Task id "conv-7/task-4" finished with result:\nexit code: 0\nall done',
          },
        },
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: { createdAt: '2026-11-25T03:05:00Z' },
      },
    ],
    { parentConversationId: 'conv-7', now }
  );
  assert.equal(entries.length, 1);
  const entry = entries[0];
  assert.equal(entry.state, 'done');
  assert.equal(entry.exitCode, 0);
  assert.equal(entry.taskId, 'conv-7/task-4');
  assert.equal(entry._taskLogPath, 'file:///tmp/conv/.system_generated/tasks/task-4.log');
  assert.equal(entry._promptText, 'Run background task');
  assert.equal(entry.role, 'Run background task');
  assert.equal(entry.updatedAtMs, Date.parse('2026-11-25T03:05:00Z'));
  assert.match(entry._outputText, /all done/);
});

test('buildCliAgentTimeline builds tool and response items and prefers live log when appropriate', () => {
  const entry = {
    cliTool: 'qodercli',
    cliLabel: 'Qoder CLI',
    cliToolLabel: 'ignored',
    model: 'sonnet',
    workdir: '/repo/app',
    state: 'running',
    stepIndex: 4,
    exitCode: null,
    role: 'Fix login',
    createdAtMs: 1000,
    updatedAtMs: 2000,
    progress: null,
    _promptText: 'Fix login',
    _commandLine: 'qodercli -p "Fix login"',
    _outputText: 'Tool is running as a background task. Task id is "conv/task-1".',
  };
  const liveLogText = [
    '\u001b[32mDuration: 12s\u001b[0m',
    'Command exited with code 0',
    '',
    'Command output:',
    '\u001b[1mAll tests passed\u001b[0m',
  ].join('\n');
  const timeline = core.buildCliAgentTimeline(entry, { liveLogText });
  assert.equal(timeline.totalSteps, 1);
  assert.equal(timeline.taskPrompt, 'Fix login');
  assert.equal(timeline.items.length, 3);

  const task = timeline.items[0];
  assert.equal(task.kind, 'task');
  assert.equal(task.id, 'step-4-task');
  assert.equal(task.stepIndex, 4);
  assert.equal(task.text, 'Fix login');
  assert.equal(task.createdAtMs, 1000);

  const tool = timeline.items[1];
  assert.equal(tool.kind, 'tool');
  assert.equal(tool.toolName, 'run_command');
  assert.equal(tool.activityKind, 'running_command');
  assert.equal(tool.title, 'Qoder CLI · sonnet');
  assert.equal(tool.detail, 'Qoder CLI · sonnet · app');
  assert.equal(tool.status, 'running');
  assert.match(tool.argsText, /CLI: Qoder CLI/);
  assert.match(tool.argsText, /Model: sonnet/);
  assert.match(tool.argsText, /CWD: \/repo\/app/);
  assert.equal(tool.argsText.includes('Exit code'), false);
  assert.equal(tool.argsPreview, tool.argsText);
  assert.match(tool.outputText, /All tests passed/);
  assert.equal(tool.outputPreview, tool.outputText);

  const response = timeline.items[2];
  assert.equal(response.kind, 'response');
  assert.equal(response.text, 'All tests passed');
  assert.equal(response.active, true);
  assert.equal(typeof timeline.progress, 'object');
  assert.equal(timeline.progress.activity.kind, 'running_command');

  const placeholderOnly = core.buildCliAgentTimeline(
    { ...entry, _promptText: '', _outputText: 'Tool is running as a background task. Task id is "conv/task-1".' }
  );
  assert.equal(placeholderOnly.taskPrompt, 'qodercli -p "Fix login"');
  assert.equal(placeholderOnly.items.length, 2);
  assert.deepEqual(placeholderOnly.items.map((item) => item.kind), ['task', 'tool']);

  const completed = core.buildCliAgentTimeline(
    {
      cliTool: 'claude',
      cliLabel: 'Claude CLI',
      workdir: 'C:\\work\\proj',
      state: 'error',
      stepIndex: 7,
      exitCode: 1,
      createdAtMs: 5000,
      updatedAtMs: 6000,
      _commandLine: 'claude -p "run"',
      _outputText: [
        'Duration: 1.2s',
        'Command exited with code 1',
        '',
        'Command output:',
        '\u001b[31merror line\u001b[0m',
      ].join('\r\n'),
    },
    { liveLogText: 'ignored live log' }
  );
  assert.deepEqual(completed.items.map((item) => item.kind), ['task', 'tool', 'response']);
  assert.equal(completed.items[1].status, 'error');
  assert.equal(completed.items[1].detail, 'Claude CLI · proj');
  assert.match(completed.items[1].argsText, /Exit code: 1/);
  assert.equal(completed.items[2].text, 'error line');
  assert.equal(completed.taskPrompt, 'claude -p "run"');

  const longOutput = 'x'.repeat(13000);
  const truncated = core.buildCliAgentTimeline({
    cliLabel: 'Codex CLI',
    state: 'done',
    stepIndex: 1,
    _outputText: longOutput,
  });
  assert.equal(truncated.items[0].outputText.length, 12000);
});

test('readSubagentsIconDataUri returns a bundled webp data URI that pinned plugin icons prefer', () => {
  const uri = cdp.readSubagentsIconDataUri();
  assert.match(uri, /^data:image\/webp;base64,/);
  assert.ok(uri.length <= 16 * 1024, `icon data URI too large: ${uri.length}`);
  assert.equal(cdp.readSubagentsIconDataUri(), uri, 'cached helper should be stable');

  const pinned = cdp.readPinnedPluginIcons(['agy-claude-studio/subagents']);
  assert.equal(pinned['agy-claude-studio/subagents'], uri);
});

test('syncSubagentCards applies the custom subagents tab icon and teardown restores the original src', (t) => {
  const f = createRendererFixture(t);
  const iconUri = 'data:image/webp;base64,AAAA';
  const prevIcon = globalThis.__agCsSubagentsIconUri;
  globalThis.__agCsSubagentsIconUri = iconUri;
  t.after(() => {
    if (prevIcon === undefined) delete globalThis.__agCsSubagentsIconUri;
    else globalThis.__agCsSubagentsIconUri = prevIcon;
  });

  const tab = f.env.appendHost('button', {
    attrs: { 'data-tab-id': 'sidecar__agy-claude-studio/subagents__/' },
  });
  const img = f.env.makeEl('img');
  img.setAttribute('src', 'orig-icon.svg');
  tab.appendChild(img);

  f.setSummaries({ p1: { status: 2, annotations: { title: 'Main' } } });
  f.api.syncSubagentCards();

  assert.equal(img.src, iconUri);
  assert.equal(img.getAttribute('data-ag-cs-subagents-icon'), '1');
  assert.equal(img.getAttribute('data-ag-cs-orig-src'), 'orig-icon.svg');

  f.api.teardownSubagentCards();

  assert.equal(img.src, 'orig-icon.svg');
  assert.equal(img.hasAttribute('data-ag-cs-subagents-icon'), false);
  assert.equal(img.hasAttribute('data-ag-cs-orig-src'), false);
});
