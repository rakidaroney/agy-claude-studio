import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {
  registerSubagentsPage,
  registerSubagentsApis,
  startSubagentsSidecar,
  buildBaseSubagentsHtml,
  renderSubagentsHtmlPalette,
  createSubagentsHtmlSnapshot,
  getSubagentsListApi,
  getSubagentTimelineApi,
  focusParentConversationInHost,
  readSafeTaskLogTail,
} from '../sidecars/subagents/main.mjs';

const require = createRequire(import.meta.url);
const subagentCardsCore = require('../src/subagent-cards-core.js');
const SUBAGENTS_UI_SCRIPT = readFileSync(
  new URL('../sidecars/subagents/ui/subagents.js', import.meta.url),
  'utf8'
);

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}

test('getSubagentsListApi scans subagents across conversations, filters side questions/helpers, backfills parent titles, and enriches live progress', async () => {
  const env = { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9911', ANTIGRAVITY_CSRF_TOKEN: 'subagents-tok' };
  const stepCalls = [];
  const fetchFn = async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (url.includes('GetAllCascadeTrajectories')) {
      return jsonResponse({
        trajectorySummaries: {
          p1: { status: 'CASCADE_RUN_STATUS_IDLE', annotations: { sideQuestionCascadeIds: ['sq-1'] } },
          p2: { status: 'CASCADE_RUN_STATUS_IDLE', annotations: { title: '后台会话 Beta' } },
          's-cur-new': {
            status: 2,
            stepCount: 1,
            createdTime: '2026-12-22T02:00:00Z',
            trajectoryMetadata: {
              parentConversationId: 'p1',
              subagentSpec: { typeName: 'browser', role: '当前新任务' },
            },
          },
          's-cur-old': {
            status: 2,
            stepCount: 20,
            createdTime: '2026-12-22T01:00:00Z',
            trajectoryMetadata: {
              parentConversationId: 'p1',
              subagentSpec: { typeName: 'browser', role: '当前旧任务' },
            },
          },
          's-bg-new': {
            status: 2,
            stepCount: 4,
            createdTime: '2026-12-22T05:00:00Z',
            trajectoryMetadata: {
              parentConversationId: 'p2',
              subagentSpec: { typeName: 'browser', role: '后台运行任务' },
            },
          },
          's-cur-done': {
            status: 'CASCADE_RUN_STATUS_IDLE',
            stepCount: 3,
            createdTime: '2026-12-22T00:00:00Z',
            lastModifiedTime: '2026-12-22T03:00:00Z',
            trajectoryMetadata: {
              parentConversationId: 'p1',
              subagentSpec: { typeName: 'browser', role: '当前已完成' },
            },
          },
          's-bg-done': {
            status: 'CASCADE_RUN_STATUS_IDLE',
            stepCount: 3,
            createdTime: '2026-12-22T00:00:00Z',
            lastModifiedTime: '2026-12-22T06:00:00Z',
            trajectoryMetadata: {
              parentConversationId: 'p2',
              subagentSpec: { typeName: 'browser', role: '后台已完成' },
            },
          },
          's-swarm': {
            status: 3,
            stepCount: 6,
            createdTime: '2026-12-22T00:00:00Z',
            lastModifiedTime: '2026-12-22T02:30:00Z',
            trajectoryMetadata: {
              parentConversationId: 'p2',
              subagentSpec: { typeName: 'worker', role: 'Swarm Worker (i18n-sonnet)' },
              agentScript: { name: 'i18n-sonnet' },
            },
          },
          'sq-1': {
            status: 2,
            stepCount: 2,
            createdTime: '2026-12-22T07:00:00Z',
            trajectoryMetadata: { parentConversationId: 'p1' },
          },
          'helper-1': {
            status: 2,
            stepCount: 2,
            createdTime: '2026-12-22T08:00:00Z',
            annotations: { tags: ['agy-claude-studio:smart-rename'] },
            trajectoryMetadata: { parentConversationId: 'p1' },
          },
        },
      });
    }
    if (url.includes('ListConversations')) {
      return jsonResponse({
        conversations: [
          { id: 'p1', annotations: { title: '主会话 Alpha' } },
          { id: 'p2', annotations: { title: '后台会话 Beta' } },
        ],
      });
    }
    if (url.includes('GetCascadeTrajectorySteps')) {
      stepCalls.push(body);
      if (body.cascadeId === 's-cur-new') {
        return jsonResponse({
          steps: [
            {
              type: 'CORTEX_STEP_TYPE_GENERIC',
              status: 'CORTEX_STEP_STATUS_DONE',
              metadata: {
                toolCall: {
                  name: 'update_focus',
                  argumentsJson: JSON.stringify({ focus: '整理供应商清单' }),
                },
              },
            },
            {
              type: 'CORTEX_STEP_TYPE_VIEW_FILE',
              status: 'CORTEX_STEP_STATUS_RUNNING',
              viewFile: { absolutePathUri: 'file:///repo/src/list.js', startLine: 0, endLine: 9 },
              metadata: { createdAt: '2026-12-22T02:01:00Z' },
            },
          ],
        });
      }
      return jsonResponse({ steps: [] });
    }
    return jsonResponse({});
  };

  const res = await getSubagentsListApi({
    env,
    fetchFn,
    activeConversationId: 'p1',
    readConfigFn: () => ({ language: 'en', palette: 'claude-dark', paletteFollowSystem: true }),
  });

  assert.equal(res.ok, true);
  assert.equal(res.available, true);
  assert.equal(res.language, 'en');
  assert.equal(res.palette, 'claude-dark');
  assert.equal(res.paletteFollowSystem, true);
  assert.equal(res.activeConversationId, 'p1');
  assert.equal(res.totalCount, 6);
  assert.equal(res.runningCount, 3);
  assert.ok(res.checkedAt);
  assert.deepEqual(
    res.items.map((item) => item.id),
    ['s-cur-new', 's-cur-old', 's-bg-new', 's-cur-done', 's-bg-done', 's-swarm']
  );

  const currentNew = res.items[0];
  assert.equal(currentNew.title, '当前新任务');
  assert.equal(currentNew.parentConversationId, 'p1');
  assert.equal(currentNew.parentTitle, '主会话 Alpha');
  assert.equal(currentNew.isCurrentConversation, true);
  assert.equal(currentNew.stepCount, 1);
  assert.equal(currentNew.liveStepCount, 2);
  assert.equal(currentNew.progress.focusText, '整理供应商清单');
  assert.equal(currentNew.progress.activity?.kind, 'reading_file');
  assert.equal(currentNew.progress.activity?.detail, 'list.js:1-10');

  const backgroundNew = res.items.find((item) => item.id === 's-bg-new');
  assert.equal(backgroundNew.isCurrentConversation, false);
  assert.equal(backgroundNew.parentTitle, '后台会话 Beta');
  assert.equal(backgroundNew.progress, null);

  const swarm = res.items.find((item) => item.id === 's-swarm');
  assert.equal(swarm.kind, 'swarm');
  assert.equal(swarm.title, '@i18n-sonnet');

  assert.ok(!res.items.some((item) => item.id === 'sq-1'), 'side questions are filtered out');
  assert.ok(!res.items.some((item) => item.id === 'helper-1'), 'internal smart-rename helpers are filtered out');

  const callById = new Map(
    stepCalls
      .filter((call) => ['s-bg-new', 's-cur-new', 's-cur-old'].includes(call.cascadeId))
      .map((call) => [call.cascadeId, call])
  );
  assert.deepEqual([...callById.keys()].sort(), ['s-bg-new', 's-cur-new', 's-cur-old']);
  assert.equal(callById.get('s-cur-new').stepOffset, 0);
  assert.equal(callById.get('s-cur-old').stepOffset, 4);
  assert.equal(callById.get('s-bg-new').stepOffset, 0);
  assert.ok(stepCalls.some((call) => call.cascadeId === 'p1' && call.stepOffset === 0));
  assert.ok(stepCalls.some((call) => call.cascadeId === 'p2' && call.stepOffset === 0));

  const limited = await getSubagentsListApi({
    env,
    fetchFn,
    activeConversationId: 'p1',
    maxItems: 2,
    fresh: true,
    readConfigFn: () => ({ language: 'zh-CN' }),
  });
  assert.equal(limited.items.length, 2);
  assert.equal(limited.totalCount, 6);
  assert.equal(limited.runningCount, 3);
});

test('getSubagentsListApi serves consecutive cached polls synchronously without TypeError', async () => {
  const env = { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9912', ANTIGRAVITY_CSRF_TOKEN: 'cache-repeat-tok' };
  const fetchFn = async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (url.includes('GetAllCascadeTrajectories')) {
      return jsonResponse({
        trajectorySummaries: {
          p1: { status: 'CASCADE_RUN_STATUS_IDLE', stepCount: 1, annotations: { title: '主会话 Alpha' } },
          's-live': {
            status: 2,
            stepCount: 1,
            createdTime: '2026-12-22T02:00:00Z',
            trajectoryMetadata: {
              parentConversationId: 'p1',
              subagentSpec: { typeName: 'browser', role: '实时任务' },
            },
          },
        },
      });
    }
    if (url.includes('ListConversations')) {
      return jsonResponse({
        conversations: [{ id: 'p1', annotations: { title: '主会话 Alpha' } }],
      });
    }
    if (url.includes('GetCascadeTrajectorySteps')) {
      if (body.cascadeId === 's-live') {
        return jsonResponse({
          steps: [
            { type: 'CORTEX_STEP_TYPE_THINKING', status: 'CORTEX_STEP_STATUS_DONE', thinking: 'working' },
          ],
        });
      }
      if (body.cascadeId === 'p1') {
        return jsonResponse({
          steps: [
            {
              type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
              status: 'CORTEX_STEP_STATUS_RUNNING',
              metadata: { createdAt: '2026-12-22T03:00:00Z' },
              runCommand: { commandLine: 'qodercli -p "Live cli" --model sonnet' },
            },
          ],
        });
      }
      return jsonResponse({ steps: [] });
    }
    return jsonResponse({});
  };
  const readConfigFn = () => ({ language: 'zh-CN' });

  const first = await getSubagentsListApi({
    env,
    fetchFn,
    activeConversationId: 'p1',
    fresh: false,
    readConfigFn,
  });
  const second = await getSubagentsListApi({
    env,
    fetchFn,
    activeConversationId: 'p1',
    fresh: false,
    readConfigFn,
  });

  for (const res of [first, second]) {
    assert.equal(res.ok, true);
    assert.equal(res.available, true);
    assert.ok(res.items.some((item) => item.id === 's-live'), 'live subagent present');
    assert.ok(res.items.some((item) => item.id === 'cli:p1:0'), 'cached parent CLI agent present');
  }
  assert.deepEqual(
    second.items.map((item) => item.id),
    first.items.map((item) => item.id)
  );
  assert.equal(second.runningCount, first.runningCount);
  assert.equal(second.totalCount, first.totalCount);
});

test('getSubagentsListApi degrades gracefully when the host RPC is unavailable', async () => {
  const noEnv = await getSubagentsListApi({
    env: {},
    fetchFn: async () => {
      throw new Error('must not be called without host env');
    },
    readConfigFn: () => ({ language: 'zh-CN', palette: 'claude' }),
  });
  assert.equal(noEnv.ok, true);
  assert.equal(noEnv.available, false);
  assert.equal(noEnv.source, 'none');
  assert.deepEqual(noEnv.items, []);
  assert.equal(noEnv.totalCount, 0);
  assert.equal(noEnv.runningCount, 0);
  assert.equal(noEnv.palette, 'claude');

  const failedFetch = async () => jsonResponse({}, 503);
  const down = await getSubagentsListApi({
    env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9992', ANTIGRAVITY_CSRF_TOKEN: 'fail-tok' },
    fetchFn: failedFetch,
    readConfigFn: () => ({ language: 'en' }),
  });
  assert.equal(down.ok, true);
  assert.equal(down.available, false);
  assert.equal(down.items.length, 0);
  assert.equal(down.language, 'en');
});

test('getSubagentTimelineApi validates cascadeId and parses complete task/thinking/tool/response timeline with step backfill', async () => {
  const missing = await getSubagentTimelineApi({
    env: {},
    cascadeId: '   ',
    fetchFn: async () => {
      throw new Error('must not fetch without cascadeId');
    },
  });
  assert.deepEqual(missing, { ok: false, error: 'missing_cascade_id' });

  const env = { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9921', ANTIGRAVITY_CSRF_TOKEN: 'timeline-tok' };
  const stepCalls = [];
  const steps = [
    {
      type: 'CORTEX_STEP_TYPE_USER_INPUT',
      status: 'CORTEX_STEP_STATUS_DONE',
      userInput: { userResponse: '修复登录页面的重定向问题' },
      metadata: { createdAt: '2026-12-22T03:00:00Z' },
    },
    {
      type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      status: 'CORTEX_STEP_STATUS_DONE',
      plannerResponse: { thinking: '先检查路由配置，再修复回跳参数。', response: '已完成修复并补充测试。' },
      metadata: { createdAt: '2026-12-22T03:00:05Z' },
    },
    {
      type: 'CORTEX_STEP_TYPE_VIEW_FILE',
      status: 'CORTEX_STEP_STATUS_DONE',
      viewFile: { absolutePathUri: 'file:///repo/src/auth/router.js', startLine: 9, endLine: 29 },
      metadata: {
        toolCall: { name: 'view_file', argumentsJson: JSON.stringify({ Path: '/repo/src/auth/router.js' }) },
        createdAt: '2026-12-22T03:00:10Z',
      },
    },
  ];
  const fetchFn = async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (url.includes('GetAllCascadeTrajectories')) {
      return jsonResponse({
        trajectorySummaries: {
          'p-tl': { annotations: { title: '父会话：登录修复' } },
          'sub-tl-1': {
            status: 3,
            stepCount: 2,
            trajectoryMetadata: {
              parentConversationId: 'p-tl',
              subagentSpec: { typeName: 'browser', role: 'Auth Fixer' },
            },
          },
        },
      });
    }
    if (url.includes('GetCascadeTrajectorySteps')) {
      stepCalls.push(body);
      return jsonResponse(body.stepOffset === 0 ? { steps } : { steps: [] });
    }
    return jsonResponse({});
  };

  const res = await getSubagentTimelineApi({
    env,
    fetchFn,
    cascadeId: 'sub-tl-1',
    activeConversationId: 'p-tl',
    readConfigFn: () => ({ language: 'ja', palette: 'obsidian-dark', paletteFollowSystem: true }),
  });

  assert.equal(res.ok, true);
  assert.equal(res.available, true);
  assert.equal(res.language, 'ja');
  assert.equal(res.palette, 'obsidian-dark');
  assert.equal(res.paletteFollowSystem, true);
  assert.equal(res.item.id, 'sub-tl-1');
  assert.equal(res.item.title, 'Auth Fixer');
  assert.equal(res.item.kind, 'subagent');
  assert.equal(res.item.parentConversationId, 'p-tl');
  assert.equal(res.item.parentTitle, '父会话：登录修复');
  assert.equal(res.item.isCurrentConversation, true);
  assert.equal(res.item.stepCount, 2);
  assert.equal(res.item.liveStepCount, 3);
  assert.deepEqual(res.item.progress, res.progress);

  assert.equal(res.timeline.totalSteps, 3);
  assert.equal(res.timeline.truncatedCount, 0);
  assert.deepEqual(res.timeline.items.map((item) => item.kind), ['task', 'thinking', 'response', 'tool']);
  assert.equal(res.timeline.items[0].text, '修复登录页面的重定向问题');
  assert.equal(res.timeline.items[1].text, '先检查路由配置，再修复回跳参数。');
  assert.equal(res.timeline.items[2].text, '已完成修复并补充测试。');
  assert.equal(res.timeline.items[3].toolName, 'view_file');
  assert.equal(res.timeline.items[3].detail, 'router.js:10-30');
  assert.equal(res.timeline.items[3].status, 'done');
  assert.deepEqual(res.timeline.progress, res.progress);

  assert.equal(stepCalls.length, 1);
  assert.deepEqual(stepCalls[0], { cascadeId: 'sub-tl-1', stepOffset: 0 });
});

test('getSubagentTimelineApi safely pages uncovered steps and caps continuation batches', async () => {
  const env = { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9922', ANTIGRAVITY_CSRF_TOKEN: 'page-tok' };
  const offsets = [];
  const pagedFetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (url.includes('GetAllCascadeTrajectories')) {
      return jsonResponse({
        trajectorySummaries: {
          'sub-page': {
            stepCount: 10,
            status: 3,
            trajectoryMetadata: { subagentSpec: { typeName: 'browser', role: 'Pager' } },
          },
        },
      });
    }
    offsets.push(body.stepOffset);
    const steps = Array.from({ length: 3 }, (_, i) => ({
      type: 'CORTEX_STEP_TYPE_THINKING',
      status: 'CORTEX_STEP_STATUS_DONE',
      thinking: `thought ${body.stepOffset + i}`,
    }));
    return jsonResponse({ steps });
  };
  const res = await getSubagentTimelineApi({ env, fetchFn: pagedFetch, cascadeId: 'sub-page' });
  assert.equal(res.ok, true);
  assert.deepEqual(offsets, [0, 3, 6, 9]);
  assert.equal(res.timeline.totalSteps, 12);
  assert.equal(res.item.stepCount, 10);
  assert.equal(res.item.liveStepCount, 12);

  const cappedOffsets = [];
  const cappedFetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (url.includes('GetAllCascadeTrajectories')) {
      return jsonResponse({
        trajectorySummaries: {
          'sub-huge': {
            stepCount: 100,
            status: 2,
            trajectoryMetadata: { subagentSpec: { typeName: 'browser', role: 'Huge' } },
          },
        },
      });
    }
    cappedOffsets.push(body.stepOffset);
    return jsonResponse({
      steps: [{ type: 'CORTEX_STEP_TYPE_THINKING', status: 'CORTEX_STEP_STATUS_DONE', thinking: 'x' }],
    });
  };
  const capped = await getSubagentTimelineApi({ env, fetchFn: cappedFetch, cascadeId: 'sub-huge' });
  assert.equal(capped.ok, true);
  assert.deepEqual(cappedOffsets, [0, 1, 2, 3, 4]);
});

test('getSubagentsListApi merges native subagents and CLI agent tasks from active/recent parents, strips internal fields, and counts running CLI tasks', async () => {
  const env = { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9931', ANTIGRAVITY_CSRF_TOKEN: 'cli-list-tok' };
  const stepCalls = [];
  const fetchFn = async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (url.includes('GetAllCascadeTrajectories')) {
      return jsonResponse({
        trajectorySummaries: {
          'p-active': {
            status: 'CASCADE_RUN_STATUS_IDLE',
            stepCount: 70,
            createdTime: '2026-12-01T00:00:00Z',
            lastModifiedTime: '2026-12-02T00:00:00Z',
            annotations: { title: '主会话 Alpha' },
          },
          'p-recent': {
            status: 'CASCADE_RUN_STATUS_IDLE',
            stepCount: 3,
            createdTime: '2026-12-22T00:00:00Z',
            lastModifiedTime: '2026-12-22T05:00:00Z',
            annotations: { title: '最近会话' },
          },
          'p-old-1': { status: 1, stepCount: 1, lastModifiedTime: '2026-12-01T00:00:00Z' },
          'p-old-2': { status: 1, stepCount: 1, lastModifiedTime: '2026-11-01T00:00:00Z' },
          'p-old-3': { status: 1, stepCount: 1, lastModifiedTime: '2026-10-01T00:00:00Z' },
          'p-old-4': { status: 1, stepCount: 1, lastModifiedTime: '2026-09-01T00:00:00Z' },
          's-native': {
            status: 2,
            stepCount: 2,
            createdTime: '2026-12-22T05:00:00Z',
            trajectoryMetadata: {
              parentConversationId: 'p-active',
              subagentSpec: { typeName: 'browser', role: '原生子代理' },
            },
          },
        },
      });
    }
    if (url.includes('ListConversations')) {
      return jsonResponse({ conversations: [] });
    }
    if (url.includes('GetCascadeTrajectorySteps')) {
      stepCalls.push(body);
      if (body.cascadeId === 'p-active') {
        return jsonResponse({
          steps: [
            { type: 'CORTEX_STEP_TYPE_THINKING', status: 'CORTEX_STEP_STATUS_DONE', thinking: 'plan' },
            { type: 'CORTEX_STEP_TYPE_THINKING', status: 'CORTEX_STEP_STATUS_DONE', thinking: 'more' },
            {
              type: 'CORTEX_STEP_TYPE_GENERIC',
              status: 'CORTEX_STEP_STATUS_RUNNING',
              metadata: {
                createdAt: '2026-12-22T02:00:00Z',
                toolCall: { name: 'run_command', argumentsJson: JSON.stringify({}) },
              },
              generic: {
                args: {
                  CommandLine: 'qodercli -p "# 重构 登录模块流程" --model sonnet',
                  Cwd: '/repo/app',
                  toolSummary: '重构登录模块',
                },
                output: '',
              },
            },
          ],
        });
      }
      if (body.cascadeId === 'p-recent') {
        return jsonResponse({
          steps: [
            {
              type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
              status: 'CORTEX_STEP_STATUS_DONE',
              metadata: { createdAt: '2026-12-22T01:00:00Z' },
              runCommand: {
                commandLine: 'qodercli -p "Run tests" --model sonnet',
                combinedOutput: 'Command exited with code 0\n\nCommand output:\nAll good',
              },
            },
          ],
        });
      }
      return jsonResponse({ steps: [] });
    }
    return jsonResponse({});
  };

  const res = await getSubagentsListApi({
    env,
    fetchFn,
    activeConversationId: 'p-active',
    readConfigFn: () => ({ language: 'zh-CN' }),
  });

  assert.equal(res.ok, true);
  assert.equal(res.available, true);
  assert.equal(res.totalCount, 3);
  assert.equal(res.runningCount, 2);

  const native = res.items.find((item) => item.id === 's-native');
  assert.ok(native);
  assert.equal(native.kind, 'subagent');

  const activeCli = res.items.find((item) => item.id === 'cli:p-active:12');
  assert.ok(activeCli, 'active parent tail steps are scanned with stepOffset');
  assert.equal(activeCli.kind, 'cli-agent');
  assert.equal(activeCli.cliTool, 'qodercli');
  assert.equal(activeCli.cliLabel, 'Qoder CLI');
  assert.equal(activeCli.model, 'sonnet');
  assert.equal(activeCli.workdir, '/repo/app');
  assert.equal(activeCli.role, '重构登录模块');
  assert.equal(activeCli.parentConversationId, 'p-active');
  assert.equal(activeCli.parentTitle, '主会话 Alpha');
  assert.equal(activeCli.isCurrentConversation, true);
  assert.equal(activeCli.stepIndex, 12);
  assert.equal(activeCli.state, 'running');

  const recentCli = res.items.find((item) => item.id === 'cli:p-recent:0');
  assert.ok(recentCli);
  assert.equal(recentCli.state, 'done');
  assert.equal(recentCli.exitCode, 0);
  assert.equal(recentCli.parentTitle, '最近会话');
  assert.equal(recentCli.isCurrentConversation, false);

  for (const item of res.items) {
    assert.ok(!Object.keys(item).some((key) => key.startsWith('_')), `internal fields leaked on ${item.id}`);
  }

  const offsetsByCascade = new Map(stepCalls.map((call) => [call.cascadeId, call.stepOffset]));
  assert.equal(offsetsByCascade.get('p-active'), 10);
  assert.equal(offsetsByCascade.get('p-recent'), 0);
  assert.ok(offsetsByCascade.has('p-old-1'));
  assert.ok(offsetsByCascade.has('p-old-2'));
  assert.ok(offsetsByCascade.has('p-old-3'));
  assert.ok(!offsetsByCascade.has('p-old-4'), 'oldest parent is outside the 5 parent scan cap');
});

test('getSubagentTimelineApi resolves cli:<convId>:<stepIdx> and merges live task log tail output', async () => {
  const homeDir = mkdtempSync(path.join(os.tmpdir(), 'agy-cli-log-'));
  try {
    const taskDir = path.join(homeDir, '.gemini', 'antigravity', 'brain', 'conv-cli', '.system_generated', 'tasks');
    mkdirSync(taskDir, { recursive: true });
    const logFile = path.join(taskDir, 'task-7.log');
    writeFileSync(
      logFile,
      'Duration: 12s\nCommand exited with code 0\n\nCommand output:\nLive log tail result\n'
    );
    const env = { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9932', ANTIGRAVITY_CSRF_TOKEN: 'cli-timeline-tok' };
    const stepCalls = [];
    const fetchFn = async (url, opts) => {
      const body = JSON.parse(opts.body);
      if (url.includes('GetAllCascadeTrajectories')) {
        return jsonResponse({
          trajectorySummaries: {
            'conv-cli': { annotations: { title: '父会话 CLI' }, stepCount: 3 },
            'conv-missing': { annotations: { title: '空会话' }, stepCount: 1 },
          },
        });
      }
      if (url.includes('GetCascadeTrajectorySteps')) {
        if (body.cascadeId !== 'conv-cli') {
          stepCalls.push(body);
          return jsonResponse({ steps: [] });
        }
        stepCalls.push(body);
        assert.equal(body.stepOffset, 1);
        return jsonResponse({
          steps: [
            { type: 'CORTEX_STEP_TYPE_THINKING', status: 'CORTEX_STEP_STATUS_DONE', thinking: 'prep' },
            {
              type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
              status: 'CORTEX_STEP_STATUS_DONE',
              metadata: { createdAt: '2026-12-22T02:00:00Z' },
              runCommand: {
                commandLine: 'qodercli -p "Long task" --model sonnet -w /repo/app',
                combinedOutput: [
                  'Tool is running as a background task.',
                  'Task id is "conv-cli/task-7".',
                  `Output will be saved to file://${logFile}`,
                ].join('\n'),
              },
            },
          ],
        });
      }
      return jsonResponse({});
    };

    const res = await getSubagentTimelineApi({
      env,
      fetchFn,
      cascadeId: 'cli:conv-cli:2',
      activeConversationId: 'conv-cli',
      homeDir,
      readConfigFn: () => ({ language: 'zh-CN', palette: 'claude' }),
    });

    assert.equal(res.ok, true);
    assert.equal(res.available, true);
    assert.equal(res.palette, 'claude');
    assert.equal(res.item.id, 'cli:conv-cli:2');
    assert.equal(res.item.kind, 'cli-agent');
    assert.equal(res.item.cliTool, 'qodercli');
    assert.equal(res.item.parentConversationId, 'conv-cli');
    assert.equal(res.item.parentTitle, '父会话 CLI');
    assert.equal(res.item.isCurrentConversation, true);
    assert.equal(res.item.state, 'running');
    assert.equal(res.item.workdir, '/repo/app');
    assert.ok(!Object.keys(res.item).some((key) => key.startsWith('_')));
    assert.deepEqual(res.item.progress, res.progress);
    assert.deepEqual(res.timeline.progress, res.progress);
    assert.ok(
      res.timeline.items.some((item) => item.kind === 'response' && item.text.includes('Live log tail result'))
    );
    assert.deepEqual(stepCalls[0], { cascadeId: 'conv-cli', stepOffset: 1 });

    const missing = await getSubagentTimelineApi({
      env,
      fetchFn,
      cascadeId: 'cli:conv-missing:5',
      activeConversationId: 'conv-missing',
      homeDir,
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.available, false);
    assert.equal(missing.error, 'cli_agent_not_found');
    assert.ok(missing.checkedAt);
  } finally {
    rmSync(homeDir, { recursive: true, force: true });
  }
});

test('readSafeTaskLogTail rejects traversal, outside-brain, and non-task-log paths while reading only the tail', async () => {
  const homeDir = mkdtempSync(path.join(os.tmpdir(), 'agy-safe-log-'));
  try {
    const brainRoot = path.join(homeDir, '.gemini', 'antigravity', 'brain');
    const taskDir = path.join(brainRoot, 'conv-abc', '.system_generated', 'tasks');
    mkdirSync(taskDir, { recursive: true });
    const logFile = path.join(taskDir, 'task-12.log');
    const content = '0123456789TAIL';
    writeFileSync(logFile, content);

    assert.equal(await readSafeTaskLogTail(logFile, { homeDir }), content);
    assert.equal(await readSafeTaskLogTail(`file://${logFile}`, { homeDir, maxBytes: 6 }), content.slice(-6));
    assert.equal(await readSafeTaskLogTail(`file://${logFile}`, { homeDir }), content);

    assert.equal(await readSafeTaskLogTail('', { homeDir }), '');
    assert.equal(await readSafeTaskLogTail('   ', { homeDir }), '');
    assert.equal(await readSafeTaskLogTail(`${taskDir}/../../../outside.log`, { homeDir }), '');

    const outside = path.join(homeDir, 'outside.log');
    writeFileSync(outside, 'outside');
    assert.equal(await readSafeTaskLogTail(outside, { homeDir }), '');

    const otherBrainFile = path.join(brainRoot, 'conv-abc', 'notes.log');
    writeFileSync(otherBrainFile, 'other');
    assert.equal(await readSafeTaskLogTail(otherBrainFile, { homeDir }), '');

    const badConvDir = path.join(brainRoot, 'conv.bad', '.system_generated', 'tasks');
    mkdirSync(badConvDir, { recursive: true });
    const badConvFile = path.join(badConvDir, 'task-1.log');
    writeFileSync(badConvFile, 'bad');
    assert.equal(await readSafeTaskLogTail(badConvFile, { homeDir }), '');

    const badTaskFile = path.join(taskDir, 'task-x.log');
    writeFileSync(badTaskFile, 'bad');
    assert.equal(await readSafeTaskLogTail(badTaskFile, { homeDir }), '');

    const missingLog = path.join(taskDir, 'task-999.log');
    assert.equal(await readSafeTaskLogTail(missingLog, { homeDir }), '');

    const dirAsLog = path.join(taskDir, 'task-77.log');
    mkdirSync(dirAsLog);
    assert.equal(await readSafeTaskLogTail(dirAsLog, { homeDir }), '');
  } finally {
    rmSync(homeDir, { recursive: true, force: true });
  }
});

test('subagents html bundle inlines core and safely renders whitelisted palettes', () => {
  const base = buildBaseSubagentsHtml();
  assert.match(base, /<html lang="zh-CN" data-initial-palette="host">/);
  assert.ok(base.includes('root.__agCsSubagentCardsCore = factory()'));
  assert.ok(base.includes('function getSubagentCardsCopy'));
  assert.ok(base.includes('.subagents-shell'));
  assert.ok(base.includes("root.dataset.ready = '1'"));
  assert.ok(!base.includes('/* __SUBAGENTS_CORE__ */'));
  assert.ok(!base.includes('/* __SUBAGENTS_STYLES__ */'));
  assert.ok(!base.includes('/* __SUBAGENTS_SCRIPTS__ */'));

  const claude = renderSubagentsHtmlPalette(base, 'claude-dark', true);
  assert.match(claude, /data-initial-palette="claude-dark" data-initial-follow-system="1"/);

  const plain = renderSubagentsHtmlPalette(base, 'obsidian', false);
  assert.match(plain, /data-initial-palette="obsidian"/);
  assert.ok(!plain.includes('data-initial-follow-system="1"'));

  const injected = renderSubagentsHtmlPalette(base, 'bad" data-secret="not-allowed', true);
  assert.match(injected, /data-initial-palette="host"/);
  assert.ok(!injected.includes('data-secret'));
  assert.ok(!injected.includes('data-initial-follow-system="1"'));

  const hostFollow = renderSubagentsHtmlPalette(base, 'host', true);
  assert.match(hostFollow, /data-initial-palette="host"/);
  assert.ok(!hostFollow.includes('data-initial-follow-system="1"'));

  const snapshot = createSubagentsHtmlSnapshot();
  assert.match(snapshot.render('claude', true), /data-initial-palette="claude" data-initial-follow-system="1"/);
  assert.equal(snapshot.refreshCandidate().ok, true);
});

test('subagents page serves no-store HTML with palette config and never leaks secrets; all APIs are POST', async () => {
  const pages = new Map();
  const pageApp = { page(route, handler) { pages.set(route, handler); } };
  registerSubagentsPage(pageApp, globalThis.Response, {
    htmlSnapshot: createSubagentsHtmlSnapshot(),
    readConfigFn: () => ({ palette: 'obsidian-dark', paletteFollowSystem: true, apiKey: 'secret-sentinel' }),
  });
  assert.equal(typeof pages.get('/'), 'function');

  const response = pages.get('/')();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  const html = await response.text();
  assert.match(html, /data-initial-palette="obsidian-dark" data-initial-follow-system="1"/);
  assert.ok(html.includes('root.__agCsSubagentCardsCore = factory()'));
  assert.ok(!html.includes('secret-sentinel'));

  const routes = new Map();
  registerSubagentsApis({
    api(route, handler, method) {
      routes.set(route, { handler, method });
    },
  });
  assert.deepEqual([...routes.keys()].sort(), [
    '/api/subagents/focus-parent',
    '/api/subagents/list',
    '/api/subagents/timeline',
  ]);
  for (const [route, entry] of routes) {
    assert.equal(entry.method, 'POST', route);
    assert.equal(typeof entry.handler, 'function', route);
  }

  const key = 'ANTIGRAVITY_SIDECAR_UI_TOKEN';
  const previous = process.env[key];
  try {
    delete process.env[key];
    await assert.rejects(startSubagentsSidecar(), /Missing Antigravity sidecar UI token/);
  } finally {
    if (previous !== undefined) process.env[key] = previous;
  }
});

test('focusParentConversationInHost jumps the host window and reports unavailable CDP', async () => {
  const expressions = [];
  let closed = 0;
  const res = await focusParentConversationInHost({
    conversationId: 'p1',
    parentTitle: '主会话 Alpha',
    cdpClient: {
      readActivePorts: () => [9333],
      listPages: async () => [{ webSocketDebuggerUrl: 'ws://fixture', url: 'https://example/c/p1' }],
      isAntigravityPageTarget: () => true,
      CdpSession: {
        connect: async () => ({
          evaluate: async (expr) => {
            expressions.push(expr);
            return { ok: true, status: 'focused' };
          },
          close: () => {
            closed += 1;
          },
        }),
      },
    },
  });
  assert.deepEqual(res, { ok: true, status: 'focused' });
  assert.equal(closed, 1);
  assert.equal(expressions.length, 1);
  assert.match(expressions[0], /focusConversation/);
  assert.ok(expressions[0].includes('"p1"'));
  assert.ok(expressions[0].includes('"主会话 Alpha"'));

  const unavailable = await focusParentConversationInHost({
    conversationId: 'p1',
    cdpClient: { readActivePorts: () => [] },
  });
  assert.deepEqual(unavailable, { ok: false, status: 'cdp_unavailable' });
});

// ── Lightweight DOM / VM harness for the subagents panel UI ────────────────

function makeEvent(target, extra) {
  return Object.assign({
    target,
    currentTarget: target,
    type: 'click',
    key: '',
    preventDefault() {},
    stopPropagation() {},
  }, extra || {});
}

function createMockNode(tag) {
  const node = {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    _classes: new Set(),
    _text: null,
    children: [],
    parentElement: null,
    dataset: {},
    attributes: {},
    title: '',
    type: '',
    hidden: false,
    _listeners: {},
    style: {
      _p: {},
      setProperty(key, value) { this._p[key] = value; },
      removeProperty(key) { delete this._p[key]; },
      getPropertyValue(key) { return this._p[key] || ''; },
    },
    get className() { return Array.from(this._classes).join(' '); },
    set className(value) { this._classes = new Set(String(value || '').split(/\s+/).filter(Boolean)); },
    get firstChild() { return this.children[0] || null; },
    get childNodes() { return this.children.slice(); },
    get textContent() {
      if (this._text != null && this.children.length === 0) return this._text;
      return this.children.map((child) => (child && child.textContent) || '').join('');
    },
    set textContent(value) {
      this.children.forEach((child) => { child.parentElement = null; });
      this.children = [];
      this._text = String(value == null ? '' : value);
    },
    appendChild(child) {
      child.parentElement = this;
      this.children.push(child);
      this._text = null;
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentElement = null;
      }
      return child;
    },
    insertBefore(child, ref) {
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx < 0) this.children.push(child);
      else this.children.splice(idx, 0, child);
      child.parentElement = this;
      return child;
    },
    remove() {
      if (this.parentElement) this.parentElement.removeChild(this);
    },
    setAttribute(key, value) { this.attributes[key] = String(value); },
    getAttribute(key) {
      return Object.prototype.hasOwnProperty.call(this.attributes, key) ? this.attributes[key] : null;
    },
    removeAttribute(key) { delete this.attributes[key]; },
    hasAttribute(key) { return Object.prototype.hasOwnProperty.call(this.attributes, key); },
    addEventListener(type, fn) { (this._listeners[type] || (this._listeners[type] = [])).push(fn); },
    removeEventListener(type, fn) {
      const list = this._listeners[type];
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    click() {
      const ev = makeEvent(this);
      (this._listeners.click || []).slice().forEach((fn) => fn(ev));
    },
  };
  Object.defineProperty(node, 'classList', {
    get() {
      return {
        add: (...names) => names.forEach((name) => node._classes.add(name)),
        remove: (...names) => names.forEach((name) => node._classes.delete(name)),
        toggle: (name, force) => {
          const has = node._classes.has(name);
          const want = force === undefined ? !has : Boolean(force);
          if (want) node._classes.add(name);
          else node._classes.delete(name);
          return want;
        },
        contains: (name) => node._classes.has(name),
      };
    },
  });
  return node;
}

function createMockDom() {
  const ids = new Map();
  const doc = {
    documentElement: createMockNode('html'),
    body: createMockNode('body'),
    hidden: false,
    _listeners: {},
    createElement: (tag) => createMockNode(tag),
    createTextNode: (text) => ({
      nodeType: 3,
      _text: String(text),
      get textContent() { return this._text; },
      set textContent(value) { this._text = String(value); },
    }),
    getElementById: (id) => ids.get(id) || null,
    addEventListener(type, fn) { (this._listeners[type] || (this._listeners[type] = [])).push(fn); },
    emit(type, ev) { (this._listeners[type] || []).slice().forEach((fn) => fn(ev)); },
  };
  const register = (node, id) => {
    node.setAttribute('id', id);
    ids.set(id, node);
    return node;
  };

  const root = register(createMockNode('div'), 'subagents-app');
  root.className = 'subagents-shell';
  root.setAttribute('data-lang', 'zh-CN');

  const header = createMockNode('header');
  header.className = 'sa-header';
  const left = createMockNode('div');
  left.className = 'sa-head-left';
  const pulse = register(createMockNode('span'), 'sa-pulse');
  pulse.className = 'sa-pulse';
  const title = register(createMockNode('h1'), 'sa-title');
  title.className = 'sa-title';
  const count = register(createMockNode('span'), 'sa-count');
  count.className = 'sa-count';
  left.appendChild(pulse);
  left.appendChild(title);
  left.appendChild(count);
  const right = createMockNode('div');
  right.className = 'sa-head-right';
  const filters = register(createMockNode('div'), 'sa-filters');
  filters.className = 'sa-filters';
  const refresh = register(createMockNode('button'), 'sa-refresh');
  refresh.className = 'sa-refresh';
  right.appendChild(filters);
  right.appendChild(refresh);
  header.appendChild(left);
  header.appendChild(right);

  const main = register(createMockNode('main'), 'sa-main');
  main.className = 'sa-main';
  main.dataset.view = 'list';
  const listPane = createMockNode('section');
  listPane.className = 'sa-list-pane';
  const list = register(createMockNode('div'), 'sa-list');
  list.className = 'sa-list';
  const empty = register(createMockNode('div'), 'sa-empty');
  empty.className = 'sa-empty';
  empty.hidden = true;
  listPane.appendChild(list);
  listPane.appendChild(empty);
  const detailPane = createMockNode('section');
  detailPane.className = 'sa-detail-pane';
  const detailHead = register(createMockNode('div'), 'sa-detail-head');
  detailHead.className = 'sa-detail-head';
  const checklist = register(createMockNode('div'), 'sa-detail-checklist');
  checklist.className = 'sa-detail-checklist';
  checklist.hidden = true;
  const stream = register(createMockNode('div'), 'sa-stream');
  stream.className = 'sa-stream';
  const jump = register(createMockNode('button'), 'sa-jump');
  jump.className = 'sa-jump';
  jump.hidden = true;
  detailPane.appendChild(detailHead);
  detailPane.appendChild(checklist);
  detailPane.appendChild(stream);
  detailPane.appendChild(jump);
  main.appendChild(listPane);
  main.appendChild(detailPane);
  root.appendChild(header);
  root.appendChild(main);
  doc.body.appendChild(root);

  const messages = [];
  const parent = {
    messages,
    postMessage(msg) { messages.push(msg); },
  };
  const winListeners = {};
  const window = {
    parent,
    location: { origin: 'null' },
    innerWidth: 480,
    matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    addEventListener(type, fn) { (winListeners[type] || (winListeners[type] = [])).push(fn); },
    emit(type, ev) { (winListeners[type] || []).slice().forEach((fn) => fn(ev)); },
  };
  return { doc, window, parent, ids, root };
}

function collectNodes(node, predicate) {
  const out = [];
  const walk = (current) => {
    const kids = current && Array.isArray(current.children) ? current.children : [];
    for (const child of kids) {
      if (predicate(child)) out.push(child);
      walk(child);
    }
  };
  walk(node);
  return out;
}

function nodesByClass(node, cls) {
  return collectNodes(node, (child) => child.classList && child.classList.contains(cls));
}

function firstByClass(node, cls) {
  return nodesByClass(node, cls)[0] || null;
}

function cardById(doc, id) {
  return nodesByClass(doc.getElementById('sa-list'), 'sa-card').find((card) => card.dataset.id === id) || null;
}

function selectedCardIds(doc) {
  return nodesByClass(doc.getElementById('sa-list'), 'sa-card')
    .filter((card) => card.classList.contains('is-selected'))
    .map((card) => card.dataset.id);
}

async function flushAsync() {
  for (let i = 0; i < 8; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const LIST_FIXTURE = {
  ok: true,
  available: true,
  language: 'zh-CN',
  activeConversationId: 'p1',
  runningCount: 2,
  totalCount: 3,
  items: [
    {
      id: 's-cur-run',
      title: '当前运行任务',
      kind: 'subagent',
      state: 'running',
      isCurrentConversation: true,
      parentConversationId: 'p1',
      parentTitle: '主会话 Alpha',
      createdAtMs: Date.now() - 5000,
      stepCount: 3,
      liveStepCount: 4,
      progress: {
        activity: { kind: 'reading_file', detail: 'subagent-cards.js:1-20' },
        focusText: '读取配置',
        checklist: { done: 2, total: 5, currentTitle: '整理清单' },
      },
    },
    {
      id: 's-bg-run',
      title: '后台运行任务',
      kind: 'subagent',
      state: 'running',
      isCurrentConversation: false,
      parentConversationId: 'p2',
      parentTitle: '后台会话 Beta',
      createdAtMs: Date.now() - 3000,
      stepCount: 1,
      liveStepCount: 1,
      progress: null,
    },
    {
      id: 's-cur-done',
      title: '当前完成',
      kind: 'swarm',
      state: 'done',
      isCurrentConversation: true,
      parentConversationId: 'p1',
      parentTitle: '主会话 Alpha',
      createdAtMs: Date.now() - 60000,
      updatedAtMs: Date.now() - 30000,
      stepCount: 8,
      progress: { activity: null, focusText: '完成', checklist: null },
    },
  ],
};

const TIMELINE_ITEMS = [
  { kind: 'task', id: 'step-0-task', text: '修复登录重定向问题\n第二行说明' },
  {
    kind: 'thinking',
    id: 'step-1-thinking',
    text: '先检查路由配置再修复回跳参数',
    preview: '先检查路由配置再修复回跳参数',
    active: false,
  },
  {
    kind: 'tool',
    id: 'step-2-tool',
    activityKind: 'reading_file',
    toolName: 'view_file',
    detail: 'router.js:10-30',
    status: 'done',
    argsPreview: 'Path: /repo/src/auth/router.js',
    outputPreview: 'const x = 1;',
  },
  {
    kind: 'response',
    id: 'step-3-response',
    text: [
      '# 修复完成',
      '这是 **重点** 与 `inline` 代码',
      '',
      '```js',
      'const a = 1;',
      '```',
      '- 第一项',
      '- 第二项',
      '<img src=x onerror="window.__xss=1">',
      '<script>window.__xss=2</script>',
    ].join('\n'),
  },
];

function timelineFor(cascadeId) {
  const item = LIST_FIXTURE.items.find((entry) => entry.id === cascadeId) || LIST_FIXTURE.items[0];
  return {
    ok: true,
    available: true,
    language: 'zh-CN',
    item: Object.assign({}, item, { liveStepCount: (item.stepCount || 0) + 1 }),
    timeline: { totalSteps: 6, items: TIMELINE_ITEMS },
    progress: { activity: null, focusText: '读取配置', checklist: { done: 2, total: 5, currentTitle: '整理清单' } },
  };
}

function runSubagentsUi(options) {
  const opts = options || {};
  const listFixture = opts.listFixture || LIST_FIXTURE;
  const listFactory = typeof opts.listFactory === 'function' ? opts.listFactory : null;
  const timelineFactory = opts.timelineFactory || timelineFor;
  const dom = createMockDom();
  if (opts.wide) {
    dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, addListener() {} });
    dom.window.innerWidth = 900;
  }
  const calls = [];
  const fetchFn = async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : {};
    calls.push({ url, body });
    let payload;
    if (url === '/api/subagents/list') payload = listFactory ? listFactory(body) : listFixture;
    else if (url === '/api/subagents/timeline') payload = timelineFactory(body.cascadeId);
    else payload = { ok: true, status: 'focused' };
    return { ok: true, status: 200, json: async () => payload };
  };
  dom.window.sidecar = { fetch: fetchFn };
  const sandbox = { window: dom.window, document: dom.doc, __agCsSubagentCardsCore: subagentCardsCore };
  vm.createContext(sandbox);
  vm.runInContext(SUBAGENTS_UI_SCRIPT, sandbox, { filename: 'subagents.js' });
  return { dom, calls, fetchFn };
}

// ── New frontend UI tests ──────────────────────────────────────────────────

test('subagents built HTML keeps palette/preload/core hooks and satisfies UI CSS safety constraints', () => {
  const html = buildBaseSubagentsHtml();
  assert.match(html, /<html lang="zh-CN" data-initial-palette="host">/);
  assert.ok(html.includes('<script src="/preload.js"></script>'));
  assert.ok(html.includes('__agCsSubagentCardsCore = factory()'));
  assert.ok(html.includes('root.dataset.ready = \'1\''));

  assert.ok(!/scrollbar-width/.test(html), 'no scrollbar-width');
  assert.ok(!/:has\(/.test(html), 'no :has() selectors');
  assert.ok(!/(^|[}\s,>+~])(?:ul|ol|li)\s*[,{]/m.test(html), 'no bare list selectors');

  for (const cls of ['subagents-shell', 'sa-header', 'sa-list-pane', 'sa-detail-pane', 'sa-stream', 'sa-card', 'sa-group']) {
    assert.ok(html.includes(cls), `missing ${cls}`);
  }

  const claude = renderSubagentsHtmlPalette(html, 'claude-dark', true);
  assert.match(claude, /data-initial-palette="claude-dark" data-initial-follow-system="1"/);
});

test('subagents UI renders multi-conversation cards, progress bars and filter switching', async () => {
  const { dom } = runSubagentsUi();
  await flushAsync();
  const doc = dom.doc;

  assert.equal(nodesByClass(doc.getElementById('sa-list'), 'sa-card').length, 3);
  assert.equal(doc.getElementById('sa-count').textContent, '2 运行中');

  const currentCard = cardById(doc, 's-cur-run');
  const currentScope = firstByClass(currentCard, 'sa-scope');
  assert.equal(currentScope.textContent, '当前会话');
  assert.ok(currentScope.classList.contains('is-current'));

  const bgCard = cardById(doc, 's-bg-run');
  const bgScope = firstByClass(bgCard, 'sa-scope');
  assert.equal(bgScope.textContent, '后台会话');
  assert.ok(bgScope.classList.contains('is-bg'));

  // Determinate checklist bar on the running/current card.
  const currentBar = firstByClass(currentCard, 'sa-bar');
  assert.equal(currentBar.dataset.mode, 'checklist');
  assert.equal(firstByClass(currentCard, 'sa-bar-count').textContent, '2/5');
  assert.equal(firstByClass(currentCard, 'sa-bar-fill').style.width, '40%');

  // Indeterminate shimmer for a running card without a checklist.
  const bgBar = firstByClass(bgCard, 'sa-bar');
  assert.ok(bgBar.classList.contains('is-indeterminate'));
  assert.ok(firstByClass(bgCard, 'sa-bar-fill').classList.contains('is-indeterminate'));

  // Completed card uses the done bar at full width.
  const doneCard = cardById(doc, 's-cur-done');
  const doneFill = firstByClass(doneCard, 'sa-bar-fill');
  assert.ok(doneFill.classList.contains('is-done'));
  assert.equal(doneFill.style.width, '100%');

  // Filter segmented control.
  const filterButtons = () => nodesByClass(doc.getElementById('sa-filters'), 'sa-filter');
  assert.deepEqual(filterButtons().map((btn) => btn.dataset.filter), ['all', 'running', 'current']);

  filterButtons().find((btn) => btn.dataset.filter === 'running').click();
  assert.equal(nodesByClass(doc.getElementById('sa-list'), 'sa-card').length, 2);

  filterButtons().find((btn) => btn.dataset.filter === 'current').click();
  assert.equal(nodesByClass(doc.getElementById('sa-list'), 'sa-card').length, 2);

  filterButtons().find((btn) => btn.dataset.filter === 'all').click();
  assert.equal(nodesByClass(doc.getElementById('sa-list'), 'sa-card').length, 3);
});

test('subagents UI renders task/group/thinking/tool detail and safely escapes rich responses', async () => {
  const { dom, calls } = runSubagentsUi();
  await flushAsync();
  const doc = dom.doc;

  cardById(doc, 's-cur-run').click();
  await flushAsync();

  const timelineCall = calls.filter((call) => call.url === '/api/subagents/timeline').pop();
  assert.equal(timelineCall.body.cascadeId, 's-cur-run');

  const stream = doc.getElementById('sa-stream');

  const task = firstByClass(stream, 'sa-task');
  assert.ok(task, 'task block rendered');
  assert.ok(!task.classList.contains('is-expanded'), 'task starts collapsed to a single line');
  assert.ok(firstByClass(task, 'sa-task-preview').textContent.includes('修复登录重定向问题'));

  const group = firstByClass(stream, 'sa-group');
  assert.ok(group, 'group block rendered');
  assert.ok(firstByClass(group, 'sa-group-card'), 'group card rendered');
  const summary = firstByClass(group, 'sa-group-summary').textContent;
  assert.ok(summary.includes('已执行'));
  assert.ok(summary.includes('1 步工具'));
  assert.ok(summary.includes('1 次思考'));

  // Thinking starts collapsed, expands on click.
  assert.equal(firstByClass(stream, 'sa-think-body'), null);
  firstByClass(doc.getElementById('sa-stream'), 'sa-think-head').click();
  assert.equal(
    firstByClass(doc.getElementById('sa-stream'), 'sa-think-body').textContent,
    '先检查路由配置再修复回跳参数'
  );

  // Tool IO starts collapsed, expands on click showing args + output.
  assert.equal(firstByClass(doc.getElementById('sa-stream'), 'sa-step-io'), null);
  firstByClass(doc.getElementById('sa-stream'), 'sa-step-head').click();
  const io = firstByClass(doc.getElementById('sa-stream'), 'sa-step-io');
  assert.ok(io, 'tool io rendered after expand');
  const pres = nodesByClass(io, 'sa-pre');
  assert.equal(pres.length, 2);
  assert.ok(pres[0].textContent.includes('/repo/src/auth/router.js'));
  assert.ok(pres[1].textContent.includes('const x = 1;'));

  // Safe rich-text response.
  const response = firstByClass(doc.getElementById('sa-stream'), 'sa-response');
  assert.equal(firstByClass(response, 'sa-md-heading').textContent, '修复完成');
  assert.equal(firstByClass(response, 'sa-md-strong').textContent, '重点');
  assert.equal(firstByClass(response, 'sa-md-code-inline').textContent, 'inline');
  assert.equal(nodesByClass(response, 'sa-md-item').length, 2);
  assert.ok(firstByClass(response, 'sa-md-code').textContent.includes('const a = 1;'));

  // XSS: nothing injected, payload kept as inert text.
  const injected = collectNodes(response, (node) => node.tagName === 'IMG' || node.tagName === 'SCRIPT');
  assert.equal(injected.length, 0);
  assert.equal(dom.window.__xss, undefined);
  assert.ok(response.textContent.includes('<img'));
});

test('subagents UI reacts to focus-subagent / active-conversation / host-theme messages and parent jumps', async () => {
  const { dom, calls } = runSubagentsUi();
  await flushAsync();
  const doc = dom.doc;

  assert.deepEqual(dom.parent.messages.map((msg) => msg.type), [
    'ag-cs:request-host-theme',
    'ag-cs:request-active-conversation',
  ]);

  // ag-cs:focus-subagent auto-selects the target and fetches its timeline.
  dom.window.emit('message', {
    source: dom.window.parent,
    origin: 'null',
    data: { type: 'ag-cs:focus-subagent', subagentId: 's-bg-run' },
  });
  await flushAsync();
  assert.deepEqual(selectedCardIds(doc), ['s-bg-run']);
  const timelineCalls = calls.filter((call) => call.url === '/api/subagents/timeline');
  assert.equal(timelineCalls[timelineCalls.length - 1].body.cascadeId, 's-bg-run');

  // Clicking a parent title jumps the host but must not change the selected subagent.
  firstByClass(cardById(doc, 's-cur-run'), 'sa-parent-title').click();
  await flushAsync();
  const focusCalls = calls.filter((call) => call.url === '/api/subagents/focus-parent');
  assert.equal(focusCalls.length, 1);
  assert.deepEqual(focusCalls[0].body, { conversationId: 'p1', parentTitle: '主会话 Alpha' });
  assert.deepEqual(selectedCardIds(doc), ['s-bg-run']);

  // Active conversation updates ownership markers immediately.
  dom.window.emit('message', {
    source: dom.window.parent,
    origin: 'null',
    data: { type: 'ag-cs:active-conversation', conversationId: 'p2' },
  });
  assert.equal(firstByClass(cardById(doc, 's-cur-run'), 'sa-scope').textContent, '后台会话');

  // Host theme updates data-theme / data-palette.
  dom.window.emit('message', {
    source: dom.window.parent,
    origin: 'null',
    data: { type: 'ag-cs:host-theme', palette: 'obsidian-dark' },
  });
  assert.equal(doc.documentElement.getAttribute('data-palette'), 'obsidian-dark');
  assert.equal(doc.documentElement.getAttribute('data-theme'), 'dark');
});

test('subagents UI keeps the existing .sa-stream DOM when polling content is unchanged', async () => {
  const { dom, calls } = runSubagentsUi();
  await flushAsync();
  const doc = dom.doc;

  cardById(doc, 's-cur-run').click();
  await flushAsync();

  const stream = doc.getElementById('sa-stream');
  const firstChild = stream.children[0];
  const childCount = stream.children.length;
  assert.ok(childCount > 0);
  const timelineCallsBefore = calls.filter((call) => call.url === '/api/subagents/timeline').length;

  // Manual refresh triggers another poll round with identical timeline content.
  doc.getElementById('sa-refresh').click();
  await flushAsync();

  assert.equal(doc.getElementById('sa-stream'), stream, 'stream element is stable');
  assert.equal(stream.children[0], firstChild, 'first stream node is reused');
  assert.equal(stream.children.length, childCount, 'stream node count unchanged');

  const timelineCallsAfter = calls.filter((call) => call.url === '/api/subagents/timeline').length;
  assert.ok(timelineCallsAfter > timelineCallsBefore, 'polling still refreshed the timeline');
});

test('subagents UI auto-selects the first running subagent on wide layouts', async () => {
  const { dom } = runSubagentsUi({ wide: true });
  await flushAsync();
  const doc = dom.doc;

  assert.equal(doc.getElementById('sa-main').dataset.view, 'detail');
  assert.deepEqual(selectedCardIds(doc), ['s-cur-run']);
  assert.equal(firstByClass(doc.getElementById('sa-detail-head'), 'sa-detail-title').textContent, '当前运行任务');
  assert.ok(doc.getElementById('sa-stream').children.length > 0);
});

test('subagents UI preserves cards and detail across transient list failures and recovers to list view after 3 failures', async () => {
  let listPayload = LIST_FIXTURE;
  const { dom } = runSubagentsUi({
    listFactory: () => listPayload,
  });
  await flushAsync();
  const doc = dom.doc;
  const list = doc.getElementById('sa-list');
  assert.equal(nodesByClass(list, 'sa-card').length, 3);

  cardById(doc, 's-cur-run').click();
  await flushAsync();
  assert.equal(doc.getElementById('sa-main').dataset.view, 'detail');
  const originalCard = cardById(doc, 's-cur-run');
  const detailTitle = firstByClass(doc.getElementById('sa-detail-head'), 'sa-detail-title');
  assert.equal(detailTitle.textContent, '当前运行任务');

  // Failure 1: available:false transient hiccup preserves stale items + detail.
  listPayload = {
    ok: true,
    available: false,
    language: 'zh-CN',
    items: [],
    runningCount: 0,
    totalCount: 0,
  };
  doc.getElementById('sa-refresh').click();
  await flushAsync();
  assert.equal(nodesByClass(list, 'sa-card').length, 3, 'cards preserved on first transient failure');
  assert.equal(cardById(doc, 's-cur-run'), originalCard, 'card DOM preserved');
  assert.equal(doc.getElementById('sa-main').dataset.view, 'detail');
  assert.equal(firstByClass(doc.getElementById('sa-detail-head'), 'sa-detail-title').textContent, '当前运行任务');
  assert.deepEqual(selectedCardIds(doc), ['s-cur-run']);

  // Failure 2: null response still preserves stale items.
  listPayload = null;
  doc.getElementById('sa-refresh').click();
  await flushAsync();
  assert.equal(nodesByClass(list, 'sa-card').length, 3, 'cards preserved on second transient failure');
  assert.equal(doc.getElementById('sa-main').dataset.view, 'detail');

  // Failure 3: after 3 consecutive failures, switch cleanly to list view with unavailable message.
  doc.getElementById('sa-refresh').click();
  await flushAsync();
  assert.equal(nodesByClass(list, 'sa-card').length, 0);
  assert.equal(doc.getElementById('sa-main').dataset.view, 'list', 'never stuck on an empty detail view');
  const empty = doc.getElementById('sa-empty');
  assert.equal(empty.hidden, false);
  assert.ok(empty.textContent.includes('暂时无法读取子代理'));
});

test('subagents UI hides the list while the empty placeholder is shown and restores it when items render', async () => {
  let payload = {
    ok: true,
    available: true,
    language: 'zh-CN',
    activeConversationId: 'p1',
    runningCount: 0,
    totalCount: 0,
    items: [],
  };
  const { dom } = runSubagentsUi({ listFactory: () => payload });
  await flushAsync();
  const doc = dom.doc;
  const list = doc.getElementById('sa-list');
  const empty = doc.getElementById('sa-empty');

  assert.equal(empty.hidden, false, 'empty placeholder visible');
  assert.equal(list.hidden, true, 'empty list element hidden so it does not push the placeholder offscreen');
  assert.equal(nodesByClass(list, 'sa-card').length, 0);

  payload = LIST_FIXTURE;
  doc.getElementById('sa-refresh').click();
  await flushAsync();
  assert.equal(empty.hidden, true, 'empty placeholder hidden when cards render');
  assert.equal(list.hidden, false, 'list element restored when cards render');
  assert.equal(nodesByClass(list, 'sa-card').length, 3);
});

test('subagents UI reuses existing .sa-card DOM nodes when consecutive list polls are identical', async () => {
  const { dom } = runSubagentsUi();
  await flushAsync();
  const doc = dom.doc;
  const list = doc.getElementById('sa-list');
  const cardsBefore = nodesByClass(list, 'sa-card');
  assert.equal(cardsBefore.length, 3);
  const firstCard = cardById(doc, 's-cur-run');
  const bgCard = cardById(doc, 's-bg-run');

  doc.getElementById('sa-refresh').click();
  await flushAsync();

  assert.equal(cardById(doc, 's-cur-run'), firstCard, 'card DOM node reused across identical poll');
  assert.equal(cardById(doc, 's-bg-run'), bgCard, 'card DOM node reused across identical poll');
  const cardsAfter = nodesByClass(list, 'sa-card');
  assert.equal(cardsAfter.length, cardsBefore.length);
  for (let i = 0; i < cardsAfter.length; i += 1) {
    assert.equal(cardsAfter[i], cardsBefore[i], `card ${i} DOM node reused`);
  }
});

test('subagents UI renders cli-agent cards with native badges, model meta, task prompt and tool IO', async () => {
  assert.ok(!/\binnerHTML\b/.test(SUBAGENTS_UI_SCRIPT), 'subagents.js must not use innerHTML');

  const cliItem = {
    id: 'cli:p1:4',
    title: 'Fix login flow',
    kind: 'cli-agent',
    cliTool: 'qodercli',
    cliLabel: 'Qoder CLI',
    model: 'DeepSeek-Flash',
    workdir: '/repo/app',
    exitCode: null,
    state: 'running',
    isCurrentConversation: true,
    parentConversationId: 'p1',
    parentTitle: '主会话 Alpha',
    createdAtMs: Date.now() - 5000,
    updatedAtMs: Date.now(),
    stepCount: 1,
    liveStepCount: 1,
    progress: { activity: { kind: 'running_command', detail: 'Fix login flow' }, focusText: '', checklist: null },
  };
  const cliTimeline = {
    ok: true,
    available: true,
    language: 'zh-CN',
    item: cliItem,
    timeline: {
      totalSteps: 1,
      taskPrompt: 'Fix login flow\nSecond line',
      items: [
        { kind: 'task', id: 'step-4-task', stepIndex: 4, text: 'Fix login flow\nSecond line' },
        {
          kind: 'tool',
          id: 'step-4-tool',
          stepIndex: 4,
          toolName: 'run_command',
          activityKind: 'running_command',
          title: 'Qoder CLI · DeepSeek-Flash',
          detail: 'Qoder CLI · DeepSeek-Flash · app',
          status: 'running',
          argsText: 'CLI: Qoder CLI\nModel: DeepSeek-Flash',
          argsPreview: 'CLI: Qoder CLI\nModel: DeepSeek-Flash',
          outputText: 'partial output',
          outputPreview: 'partial output',
        },
        {
          kind: 'response',
          id: 'step-4-response',
          stepIndex: 4,
          text: 'All tests passed.\n\n**Done** cleanly.',
          active: true,
        },
      ],
    },
    progress: cliItem.progress,
  };
  const cliList = {
    ok: true,
    available: true,
    language: 'zh-CN',
    activeConversationId: 'p1',
    runningCount: 1,
    totalCount: 1,
    items: [cliItem],
  };

  const { dom } = runSubagentsUi({
    listFixture: cliList,
    timelineFactory: () => cliTimeline,
  });
  await flushAsync();
  const doc = dom.doc;

  const card = cardById(doc, 'cli:p1:4');
  assert.ok(card, 'cli-agent card rendered');
  const kindBadge = firstByClass(card, 'sa-card-kind');
  assert.ok(kindBadge.classList.contains('is-cli'));
  assert.equal(kindBadge.textContent, 'Qoder CLI');
  assert.equal(firstByClass(card, 'sa-steps').textContent, 'DeepSeek-Flash');
  assert.ok(!card.textContent.includes('第 1 步'), 'model replaces step count meta');
  assert.equal(firstByClass(card, 'sa-state').textContent, '运行中');

  card.click();
  await flushAsync();

  const detailHead = doc.getElementById('sa-detail-head');
  const detailBadge = firstByClass(detailHead, 'sa-card-kind');
  assert.ok(detailBadge.classList.contains('is-cli'));
  assert.equal(detailBadge.textContent, 'Qoder CLI');
  assert.equal(firstByClass(detailHead, 'sa-detail-title').textContent, 'Fix login flow');
  assert.equal(firstByClass(detailHead, 'sa-detail-steps').textContent, 'DeepSeek-Flash');

  const stream = doc.getElementById('sa-stream');
  const task = firstByClass(stream, 'sa-task');
  assert.ok(task);
  assert.ok(!task.classList.contains('is-expanded'));
  firstByClass(stream, 'sa-task-head').click();
  assert.equal(firstByClass(stream, 'sa-task-body').textContent, 'Fix login flow\nSecond line');

  assert.equal(firstByClass(stream, 'sa-step-io'), null);
  assert.equal(firstByClass(stream, 'sa-step-detail').textContent, 'Qoder CLI · DeepSeek-Flash · app');
  firstByClass(stream, 'sa-step-head').click();
  const io = firstByClass(stream, 'sa-step-io');
  assert.ok(io);
  const pres = nodesByClass(io, 'sa-pre');
  assert.equal(pres.length, 2);
  assert.ok(pres[0].textContent.includes('Model: DeepSeek-Flash'));
  assert.ok(pres[1].textContent.includes('partial output'));

  const response = firstByClass(stream, 'sa-response');
  assert.ok(firstByClass(response, 'sa-md-strong'));
  assert.equal(firstByClass(response, 'sa-md-strong').textContent, 'Done');
  assert.ok(response.textContent.includes('All tests passed.'));
});
