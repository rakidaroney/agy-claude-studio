import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { matchesSelector } from './helpers/mock-dom.mjs';

const require = createRequire(import.meta.url);
const core = require('../src/subagent-cards-core.js');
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
        for (const child of node.children) {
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
      textContent: String(text == null ? '' : text),
      parentElement: null,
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

  const locationMock = { protocol: 'http:', hostname: 'localhost', pathname: '/' };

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
  const activeState = {
    activeConversationId: options.activeConversationId || 'p1',
    language: options.language || 'zh-CN',
  };
  const hostState = {
    cascadeTrajectorySummaries: {},
    trajectorySummaries: { summaries: {} },
    conversation: { convoState: { cascadeId: activeState.activeConversationId } },
  };
  const providers = new Map();
  const providerCalls = [];
  const svc = { getCascadeTrajectorySteps: null };
  const store = { getState: () => hostState };
  const runtime = {
    cfg: { subagentCards: options.subagentCards !== false, language: activeState.language },
    destroyed: Boolean(options.destroyed),
    initialConfig: { language: activeState.language },
    setTimeout: fakeClock.setTimeoutFn,
    clearTimeout: fakeClock.clearTimeoutFn,
    getLang: () => activeState.language,
    ensureHooks: () => ({ svc, store }),
    findHostReduxStore: () => store,
    foregroundConversationId: () => activeState.activeConversationId,
    resolveActiveConversationIdForHost: () => activeState.activeConversationId,
    findCascadeAgentStateProvider: (id, scopeEl, opts) => {
      providerCalls.push({ id, scopeEl, opts });
      return providers.get(id) || null;
    },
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
  };
  const api = createSubagentCards(runtime);
  const fixture = {
    env,
    runtime,
    api,
    hostState,
    providers,
    providerCalls,
    svc,
    store,
    clock: fakeClock.clock,
    timers: fakeClock.timers,
    advance: fakeClock.advance,
    setSummaries(summaries) {
      hostState.trajectorySummaries = { summaries };
    },
    setCascadeSummaries(summaries) {
      hostState.cascadeTrajectorySummaries = summaries;
    },
    setActiveConversationId(id) {
      activeState.activeConversationId = id;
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

test('renderer does not mount when subagentCards is false and cleans up existing DOM', (t) => {
  const f = createRendererFixture(t);
  f.providers.set('a', { getState: () => ({ trajectorySlice: { stepsInSlice: [] } }) });
  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main Chat' } },
    a: subSummary(2, { parent: 'p1', role: 'Worker' }),
  });

  f.runtime.cfg.subagentCards = false;
  f.api.syncSubagentCards();
  assert.equal(f.env.document.querySelector('.ag-cs-subagent-dock'), null);
  assert.deepEqual(f.api.getSubagentCardsState(), { mounted: false, collapsed: false, count: 0, runningCount: 0 });

  f.runtime.cfg.subagentCards = true;
  f.api.syncSubagentCards();
  assert.ok(f.env.document.querySelector('.ag-cs-subagent-dock'));
  assert.equal(f.api.getSubagentCardsState().mounted, true);

  f.runtime.cfg.subagentCards = false;
  f.api.syncSubagentCards();
  assert.equal(f.env.document.querySelector('.ag-cs-subagent-dock'), null);
  assert.deepEqual(f.api.getSubagentCardsState(), { mounted: false, collapsed: false, count: 0, runningCount: 0 });
  assert.equal(f.timers.size, 0);
});

test('renderer mounts right-side dock with role, parent scope, steps, elapsed, and progress', (t) => {
  const f = createRendererFixture(t);
  const now = f.clock.now;
  f.setCascadeSummaries({
    p1: { status: 2, annotations: { title: 'Fallback Parent' } },
    p2: { status: 2, annotations: { title: 'Other Chat' } },
  });
  f.setSummaries({ p1: { status: 2, annotations: { title: 'Main Chat' } } });
  f.api.syncSubagentCards();
  assert.equal(f.env.document.querySelector('.ag-cs-subagent-dock'), null);

  const steps1 = [
    toolStep('update_steps', {
      steps: [
        { title: 'Read code', status: 'completed' },
        { title: 'Fix bug', status: 'in_progress' },
        { title: 'Run tests', status: 'pending' },
      ],
    }),
    toolStep('run_command', { toolSummary: 'Run unit tests' }, { status: 'CORTEX_STEP_STATUS_RUNNING' }),
  ];
  f.providers.set('sub-1', { getState: () => ({ trajectorySlice: { stepsInSlice: steps1 } }) });
  f.providers.set('sub-2', { getState: () => ({ trajectorySlice: { stepsInSlice: [] } }) });
  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main Chat' } },
    'sub-1': subSummary(2, { parent: 'p1', role: 'Code Reviewer', createdTime: now - 4000, stepCount: 5 }),
    'sub-2': subSummary(2, { parent: 'p2', role: 'Docs Helper', createdTime: now - 2000, stepCount: 2 }),
  });
  f.api.syncSubagentCards();

  const dock = f.env.document.querySelector('.ag-cs-subagent-dock');
  assert.ok(dock);
  assert.equal(dock.getAttribute('data-ag-cs-subagent-dock'), '1');
  assert.equal(dock.querySelector('.ag-cs-subagent-dock-count').textContent, '2 运行中');
  const card1 = dock.querySelector('.ag-cs-subagent-card[data-subagent-id="sub-1"]');
  const card2 = dock.querySelector('.ag-cs-subagent-card[data-subagent-id="sub-2"]');
  assert.ok(card1 && card2);

  assert.equal(card1.getAttribute('data-state'), 'running');
  assert.equal(card1.querySelector('.ag-cs-subagent-title').textContent, 'Code Reviewer');
  assert.equal(card1.querySelector('.ag-cs-subagent-kind').textContent, '子代理');
  assert.equal(card1.querySelector('.ag-cs-subagent-scope').textContent, '当前会话');
  assert.equal(card1.querySelector('.ag-cs-subagent-scope').classList.contains('is-current'), true);
  assert.equal(card1.querySelector('.ag-cs-subagent-parent-title').textContent, 'Main Chat');
  assert.match(card1.querySelector('.ag-cs-subagent-steps').textContent, /5/);
  assert.equal(card1.querySelector('.ag-cs-subagent-elapsed').textContent, '4s');
  assert.equal(card1.querySelector('.ag-cs-subagent-activity-label').textContent, '运行命令');
  assert.equal(card1.querySelector('.ag-cs-subagent-activity-detail').textContent, 'Run unit tests');
  assert.equal(card1.querySelector('.ag-cs-subagent-bar-count').textContent, '1/3');
  assert.equal(card1.querySelector('.ag-cs-subagent-bar-title').textContent, 'Fix bug');
  assert.equal(card1.querySelector('.ag-cs-subagent-bar-fill').style.width, '33%');

  assert.equal(card2.querySelector('.ag-cs-subagent-scope').textContent, '后台会话');
  assert.equal(card2.querySelector('.ag-cs-subagent-scope').classList.contains('is-bg'), true);
  assert.equal(card2.querySelector('.ag-cs-subagent-parent-title').textContent, 'Other Chat');
  assert.equal(card2.querySelector('.ag-cs-subagent-bar').classList.contains('is-indeterminate'), true);

  assert.equal(f.providerCalls.length, 2);
  assert.equal(f.providerCalls.every((call) => call.opts && call.opts.fastOnly === true), true);
  assert.equal(f.api.getSubagentCardsState().runningCount, 2);
});

test('renderer avoids open right-side panels and conversation view edge', (t) => {
  const f = createRendererFixture(t);
  f.providers.set('sub-a', { getState: () => ({ trajectorySlice: { stepsInSlice: [] } }) });
  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main Chat' } },
    'sub-a': subSummary(2, { parent: 'p1', role: 'Worker' }),
  });
  const conv = f.env.appendHost('div', {
    attrs: { 'data-testid': 'conversation-view' },
    rect: { left: 0, top: 0, width: 1280, height: 800 },
  });
  f.api.syncSubagentCards();
  const dock = f.env.document.querySelector('.ag-cs-subagent-dock');
  assert.ok(dock);
  assert.equal(dock.style.right, '16px');
  assert.equal(dock.style.top, '56px');
  assert.equal(dock.style.maxHeight, '680px');

  const pinned = f.env.appendHost('div', {
    className: 'ag-cs-pinned-dock',
    rect: { left: 900, top: 0, width: 380, height: 800 },
  });
  f.api.positionSubagentDock();
  assert.equal(dock.style.right, '392px');

  pinned.className = 'ag-cs-pinned-dock is-collapsed';
  pinned._rect = { left: 1252, top: 0, width: 28, height: 800 };
  f.api.positionSubagentDock();
  assert.equal(dock.style.right, '40px');
  pinned.remove();

  const sidePanel = f.env.appendHost('div', {
    attrs: { 'data-testid': 'side-panel-v2' },
    rect: { left: 920, top: 0, width: 360, height: 800 },
  });
  f.api.positionSubagentDock();
  assert.equal(dock.style.right, '372px');
  sidePanel.remove();

  conv._rect = { left: 0, top: 0, width: 1000, height: 800 };
  f.api.positionSubagentDock();
  assert.equal(dock.style.right, '292px');
  conv.remove();

  const hiddenPanel = f.env.appendHost('div', {
    attrs: { 'data-testid': 'side-panel-v2' },
    rect: { left: 700, top: 0, width: 500, height: 800 },
  });
  hiddenPanel.style.display = 'none';
  f.api.positionSubagentDock();
  assert.equal(dock.style.right, '16px');
  hiddenPanel.remove();
});

test('renderer renders checklist progress and activity from memory provider steps', (t) => {
  const f = createRendererFixture(t);
  f.providers.set('sub-a', { getState: () => ({ trajectorySlice: { stepsInSlice: [] } }) });
  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main' } },
    'sub-a': subSummary(2, { parent: 'p1', role: 'Worker', createdTime: f.clock.now - 1000, stepCount: 2 }),
  });
  f.api.syncSubagentCards();

  const card = f.env.document.querySelector('.ag-cs-subagent-card[data-subagent-id="sub-a"]');
  assert.ok(card);
  assert.equal(card.querySelector('.ag-cs-subagent-bar').classList.contains('is-indeterminate'), true);
  assert.equal(card.querySelector('.ag-cs-subagent-bar-fill').classList.contains('is-indeterminate'), true);
  assert.equal(f.providerCalls.length, 1);

  f.api.syncSubagentCards();
  assert.equal(f.providerCalls.length, 1, 'same version within 1500ms should reuse provider result');

  const steps = [
    toolStep('update_steps', {
      steps: [
        { title: 'Read', status: 'done' },
        { title: 'Fix', status: 'completed' },
        { title: 'Docs', status: 'in_progress' },
        { title: 'Test', status: 'pending' },
      ],
    }),
    toolStep('read_file', { Path: '/repo/src/ui.js' }, { status: 'CORTEX_STEP_STATUS_RUNNING' }),
  ];
  f.providers.set('sub-a', { getState: () => ({ trajectorySlice: { stepsInSlice: steps } }) });
  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main' } },
    'sub-a': subSummary(2, { parent: 'p1', role: 'Worker', createdTime: f.clock.now - 1000, stepCount: 3 }),
  });
  f.api.syncSubagentCards();
  assert.equal(f.providerCalls.length, 2);

  const updated = f.env.document.querySelector('.ag-cs-subagent-card[data-subagent-id="sub-a"]');
  assert.equal(updated.querySelector('.ag-cs-subagent-bar').getAttribute('data-mode'), 'checklist');
  assert.equal(updated.querySelector('.ag-cs-subagent-bar-count').textContent, '2/4');
  assert.equal(updated.querySelector('.ag-cs-subagent-bar-title').textContent, 'Docs');
  assert.equal(updated.querySelector('.ag-cs-subagent-bar-fill').style.width, '50%');
  assert.equal(updated.querySelector('.ag-cs-subagent-activity-label').textContent, '读取文件');
  assert.equal(updated.querySelector('.ag-cs-subagent-activity-detail').textContent, 'ui.js');
  assert.match(updated.querySelector('.ag-cs-subagent-steps').textContent, /3/);
});

test('renderer keeps pinned cards, pauses expiry on hover, and dismisses immediately', (t) => {
  const f = createRendererFixture(t);
  for (const id of ['a', 'b', 'c']) {
    f.providers.set(id, { getState: () => ({ trajectorySlice: { stepsInSlice: [] } }) });
  }
  const base = {
    p1: { status: 2, annotations: { title: 'Main' } },
  };
  f.setSummaries({
    ...base,
    a: subSummary(2, { parent: 'p1', role: 'A', createdTime: f.clock.now - 1000 }),
    b: subSummary(2, { parent: 'p1', role: 'B', createdTime: f.clock.now - 1000 }),
    c: subSummary(2, { parent: 'p1', role: 'C', createdTime: f.clock.now - 1000 }),
  });
  f.api.syncSubagentCards();
  f.setSummaries({
    ...base,
    a: subSummary(1, { parent: 'p1', role: 'A', createdTime: f.clock.now - 1000 }),
    b: subSummary(1, { parent: 'p1', role: 'B', createdTime: f.clock.now - 1000 }),
    c: subSummary(1, { parent: 'p1', role: 'C', createdTime: f.clock.now - 1000 }),
  });
  f.api.syncSubagentCards();

  const cardA = () => f.env.document.querySelector('.ag-cs-subagent-card[data-subagent-id="a"]');
  assert.ok(cardA());
  assert.equal(cardA().getAttribute('data-state'), 'done');
  assert.match(cardA().querySelector('.ag-cs-subagent-expire').textContent, /自动收起 15s/);

  cardA().querySelector('.ag-cs-subagent-pin').click();
  assert.equal(cardA().querySelector('.ag-cs-subagent-pin').classList.contains('is-pinned'), true);
  assert.equal(cardA().querySelector('.ag-cs-subagent-expire').textContent, '已钉住');

  const cardC = f.env.document.querySelector('.ag-cs-subagent-card[data-subagent-id="c"]');
  assert.ok(cardC);
  cardC.dispatch('mouseenter');
  f.advance(20000);

  assert.ok(cardA(), 'pinned card must survive past linger');
  assert.equal(f.env.document.querySelector('.ag-cs-subagent-card[data-subagent-id="b"]'), null);
  const cardCAfter = f.env.document.querySelector('.ag-cs-subagent-card[data-subagent-id="c"]');
  assert.ok(cardCAfter, 'hovered card must pause auto-collapse');

  cardCAfter.dispatch('mouseleave');
  assert.equal(f.env.document.querySelector('.ag-cs-subagent-card[data-subagent-id="c"]'), null);
  assert.ok(cardA());

  cardA().querySelector('.ag-cs-subagent-dismiss').click();
  assert.equal(cardA(), null);
  assert.equal(f.env.document.querySelector('.ag-cs-subagent-dock'), null);
  assert.deepEqual(f.api.getSubagentCardsState(), { mounted: false, collapsed: false, count: 0, runningCount: 0 });
});

test('renderer toggle collapses and expands the card list', (t) => {
  const f = createRendererFixture(t);
  f.providers.set('d', { getState: () => ({ trajectorySlice: { stepsInSlice: [] } }) });
  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main' } },
    d: subSummary(2, { parent: 'p1', role: 'D', createdTime: f.clock.now - 1000 }),
  });
  f.api.syncSubagentCards();

  const dock = f.env.document.querySelector('.ag-cs-subagent-dock');
  const toggle = dock.querySelector('.ag-cs-subagent-dock-toggle');
  const list = dock.querySelector('.ag-cs-subagent-list');
  assert.equal(f.api.getSubagentCardsState().collapsed, false);
  assert.equal(list.hidden, false);

  toggle.click();
  assert.equal(f.api.getSubagentCardsState().collapsed, true);
  assert.equal(dock.classList.contains('is-collapsed'), true);
  assert.equal(list.hidden, true);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');

  toggle.click();
  assert.equal(f.api.getSubagentCardsState().collapsed, false);
  assert.equal(dock.classList.contains('is-collapsed'), false);
  assert.equal(list.hidden, false);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.ok(dock.querySelector('.ag-cs-subagent-card[data-subagent-id="d"]'));
});

test('teardownSubagentCards removes DOM, timers, listeners, and memory state', (t) => {
  const f = createRendererFixture(t);
  f.providers.set('x', { getState: () => ({ trajectorySlice: { stepsInSlice: [] } }) });
  f.setSummaries({
    p1: { status: 2, annotations: { title: 'Main' } },
    x: subSummary(2, { parent: 'p1', role: 'X', createdTime: f.clock.now - 1000 }),
  });
  f.api.syncSubagentCards();

  const dock = f.env.document.querySelector('.ag-cs-subagent-dock');
  assert.ok(dock);
  dock.querySelector('.ag-cs-subagent-pin').click();
  dock.querySelector('.ag-cs-subagent-dock-toggle').click();
  assert.equal(f.api.getSubagentCardsState().mounted, true);
  assert.equal(f.api.getSubagentCardsState().collapsed, true);
  assert.ok(f.timers.size > 0);
  assert.equal(f.env.window.listenerCount('resize'), 1);

  f.api.teardownSubagentCards();
  assert.equal(f.env.document.querySelector('.ag-cs-subagent-dock'), null);
  assert.deepEqual(f.api.getSubagentCardsState(), { mounted: false, collapsed: false, count: 0, runningCount: 0 });
  assert.equal(f.timers.size, 0);
  assert.equal(f.env.window.listenerCount('resize'), 0);

  f.api.syncSubagentCards();
  const fresh = f.env.document.querySelector('.ag-cs-subagent-dock');
  assert.ok(fresh);
  const card = fresh.querySelector('.ag-cs-subagent-card[data-subagent-id="x"]');
  assert.ok(card);
  assert.equal(card.querySelector('.ag-cs-subagent-pin').classList.contains('is-pinned'), false);
  assert.equal(f.api.getSubagentCardsState().collapsed, false);
});
