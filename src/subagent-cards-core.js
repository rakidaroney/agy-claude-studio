(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.__agCsSubagentCardsCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  const DEFAULT_LINGER_MS = 15000;
  const DEFAULT_MAX_VISIBLE = 6;
  const SMART_RENAME_TAGS = new Set([
    'agy-claude-studio:smart-rename',
    'ag-cs-smart-rename',
  ]);
  const BOOKKEEPING_TOOLS = new Set(['update_steps', 'update_focus']);
  const IGNORED_ACTIVITY_STEP_TYPES = new Set([
    'CORTEX_STEP_TYPE_EPHEMERAL_MESSAGE',
    'CORTEX_STEP_TYPE_CHECKPOINT',
    'CORTEX_STEP_TYPE_CONVERSATION_HISTORY',
    'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',
    'CORTEX_STEP_TYPE_KNOWLEDGE_ARTIFACTS',
    'CORTEX_STEP_TYPE_USER_INPUT',
  ]);
  const ACTIVE_STEP_STATUSES = new Set([
    'CORTEX_STEP_STATUS_RUNNING',
    'CORTEX_STEP_STATUS_GENERATING',
    'CORTEX_STEP_STATUS_WAITING',
    'CORTEX_STEP_STATUS_PENDING',
  ]);
  const TIMELINE_IGNORED_STEP_TYPES = new Set([
    'CHECKPOINT',
    'EPHEMERAL_MESSAGE',
    'CONVERSATION_HISTORY',
    'KNOWLEDGE_ARTIFACTS',
  ]);
  const TIMELINE_TOOL_STEP_TYPES = new Set([
    'VIEW_FILE',
    'CODE_ACTION',
    'RUN_COMMAND',
    'COMMAND_STATUS',
    'GREP_SEARCH',
    'FIND',
    'LIST_DIRECTORY',
    'SEARCH_WEB',
    'BROWSER_SUBAGENT',
    'MCP_TOOL',
    'GENERIC',
  ]);
  const TIMELINE_DEFAULT_MAX_ITEMS = 120;
  const TIMELINE_DEFAULT_MAX_OUTPUT_CHARS = 4000;
  const TIMELINE_DEFAULT_MAX_THINKING_CHARS = 8000;
  const TIMELINE_MAX_ARGS_CHARS = 1200;
  const TIMELINE_PREVIEW_MAX_CHARS = 96;
  const TIMELINE_ACTIVE_STATUSES = new Set([
    'RUNNING',
    'GENERATING',
    'PENDING',
    'IN_PROGRESS',
  ]);
  const NON_TASK_SYSTEM_PATTERNS = [
    /session[\s_-]*start/i,
    /sessionstart/i,
    /记忆宫殿/,
    /memory[\s_-]*palace/i,
    /\batlas\b/i,
  ];
  const CLI_AGENT_LABELS = {
    qodercli: 'Qoder CLI',
    codex: 'Codex CLI',
    kimi: 'Kimi CLI',
    grok: 'Grok CLI',
    hermes: 'Hermes CLI',
    claude: 'Claude CLI',
  };
  const CLI_AGENT_MAX_OUTPUT_CHARS = 12000;
  const CLI_VALUE_LONG_FLAGS = new Set([
    '--model',
    '--cwd',
    '--cd',
    '--prompt',
    '--single',
    '--permission-mode',
    '--sandbox',
    '--config',
    '--output-format',
    '--output-last-message',
    '--agent',
    '--max-turns',
    '--system-prompt',
    '--append-system-prompt',
    '--session',
    '--session-id',
    '--profile',
    '--work-dir',
    '--workdir',
    '--allowed-tools',
    '--disallowed-tools',
    '--add-dir',
    '--fallback-model',
    '--image',
  ]);

  function unwrapSummary(value) {
    let current = value;
    for (let depth = 0; depth < 2; depth += 1) {
      if (
        current &&
        typeof current === 'object' &&
        !Array.isArray(current) &&
        current.summary &&
        typeof current.summary === 'object' &&
        !Array.isArray(current.summary)
      ) {
        current = current.summary;
      } else {
        break;
      }
    }
    return current;
  }

  function getTrajectoryMeta(summary) {
    if (!summary || typeof summary !== 'object') return {};
    const meta = summary.trajectoryMetadata || summary.trajectory_metadata;
    return meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {};
  }

  function forEachSummary(allSummaries, fn) {
    if (!allSummaries || typeof allSummaries !== 'object') return;
    if (allSummaries instanceof Map) {
      for (const [id, value] of allSummaries) fn(String(id), value);
      return;
    }
    for (const id of Object.keys(allSummaries)) fn(id, allSummaries[id]);
  }

  function getSummaryById(allSummaries, id) {
    const key = String(id || '').trim();
    if (!key || !allSummaries || typeof allSummaries !== 'object') return null;
    if (allSummaries instanceof Map) {
      return allSummaries.has(key) ? allSummaries.get(key) : null;
    }
    return Object.prototype.hasOwnProperty.call(allSummaries, key) ? allSummaries[key] : null;
  }

  function parseTimestampMs(raw) {
    if (raw == null) return 0;
    if (typeof raw === 'bigint') {
      const value = Number(raw);
      if (!Number.isFinite(value) || value <= 0) return 0;
      return value >= 1e9 && value < 1e10 ? value * 1000 : value;
    }
    if (typeof raw === 'object') {
      if (Array.isArray(raw)) return 0;
      const secRaw = raw.seconds ?? raw.secs;
      if (secRaw == null) return 0;
      const secStr = typeof secRaw === 'bigint' ? secRaw.toString() : String(secRaw).trim();
      if (!/^\d+$/.test(secStr)) return 0;
      const sec = Number(secStr);
      if (!Number.isFinite(sec) || sec <= 0) return 0;
      const nanosRaw = raw.nanos ?? 0;
      const nanosStr = typeof nanosRaw === 'bigint' ? nanosRaw.toString() : String(nanosRaw).trim();
      if (!/^\d{1,9}$/.test(nanosStr)) return 0;
      const nanos = Number(nanosStr);
      if (!Number.isFinite(nanos)) return 0;
      const ms = sec * 1000 + Math.floor(nanos / 1e6);
      return Number.isFinite(ms) && ms > 0 ? ms : 0;
    }
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw) || raw <= 0) return 0;
      return raw >= 1e9 && raw < 1e10 ? raw * 1000 : raw;
    }
    if (typeof raw !== 'string') return 0;
    const trimmed = raw.trim();
    if (!trimmed) return 0;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      if (!Number.isFinite(num) || num <= 0) return 0;
      return num >= 1e9 && num < 1e10 ? num * 1000 : num;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  function firstTimestampMs(candidates) {
    for (let i = 0; i < candidates.length; i += 1) {
      const ms = parseTimestampMs(candidates[i]);
      if (ms > 0) return ms;
    }
    return 0;
  }

  function collectSideQuestionIds(allSummaries) {
    const ids = new Set();
    forEachSummary(allSummaries, (_id, raw) => {
      const summary = unwrapSummary(raw);
      if (!summary || typeof summary !== 'object') return;
      const annotations = summary.annotations;
      if (!annotations || typeof annotations !== 'object') return;
      if (Array.isArray(annotations.sideQuestionCascadeIds)) {
        for (const rawId of annotations.sideQuestionCascadeIds) {
          const id = String(rawId == null ? '' : rawId).trim();
          if (id) ids.add(id);
        }
      }
      const titles = annotations.sideQuestionTitles;
      if (titles && typeof titles === 'object' && !Array.isArray(titles)) {
        for (const rawId of Object.keys(titles)) {
          const id = String(rawId || '').trim();
          if (id) ids.add(id);
        }
      }
    });
    return ids;
  }

  function isInternalHelperSummary(summary) {
    const value = unwrapSummary(summary);
    if (!value || typeof value !== 'object') return false;
    const scopes = [value.annotations, value.metadata, value.trajectoryMetadata];
    for (let i = 0; i < scopes.length; i += 1) {
      const scope = scopes[i];
      if (!scope || typeof scope !== 'object' || !Array.isArray(scope.tags)) continue;
      for (let j = 0; j < scope.tags.length; j += 1) {
        const tag = scope.tags[j];
        if (typeof tag === 'string' && SMART_RENAME_TAGS.has(tag)) return true;
      }
    }
    return false;
  }

  function isSubagentSummary(id, summary, sideQuestionIds) {
    const value = unwrapSummary(summary);
    if (!value || typeof value !== 'object') return false;
    const key = String(id == null ? '' : id).trim();
    const isSideQuestion = sideQuestionIds && typeof sideQuestionIds.has === 'function'
      ? sideQuestionIds.has(key)
      : false;
    if (isSideQuestion || value.isSideQuestion === true) return false;
    if (isInternalHelperSummary(value)) return false;
    const meta = getTrajectoryMeta(value);
    return Boolean(meta.subagentSpec || meta.parentConversationId || meta.parent_conversation_id);
  }

  function normalizeSubagentState(summary) {
    const rawStatus = summary.status;
    const statusNum = typeof rawStatus === 'number'
      ? rawStatus
      : (typeof rawStatus === 'string' && /^\d+$/.test(rawStatus.trim()) ? Number(rawStatus.trim()) : null);
    const statusStr = typeof rawStatus === 'string' ? rawStatus.trim().toUpperCase() : '';
    const runStateStr = String(summary.state?.runState || summary.runState || '').trim().toUpperCase();
    const termStr = String(
      summary.latestExecutorTerminationReason ||
      summary.latest_executor_termination_reason ||
      summary.terminationReason ||
      ''
    ).trim().toUpperCase();

    if (runStateStr.includes('CANCELLING') || statusStr.includes('CANCELLING')) return 'cancelling';

    const runningByStatus =
      statusNum === 2 ||
      /^(?:(?:CASCADE_(?:RUN_)?STATUS|RUN_STATE)_)?RUNNING$/.test(statusStr);
    const running =
      runningByStatus ||
      runStateStr === 'RUN_STATE_RUNNING' ||
      runStateStr === 'RUNNING' ||
      summary.notFullyIdle === true ||
      summary.fullyIdle === false ||
      summary.hasRunningSubagents === true ||
      summary.hasActiveChildren === true ||
      summary.has_running_subagents === true ||
      summary.has_active_children === true;
    if (running) return 'running';

    if (
      statusStr.includes('CANCELLED') ||
      statusStr.includes('CANCELED') ||
      termStr.includes('CANCELED') ||
      termStr.includes('CANCELLED') ||
      termStr.includes('USER_CANCELED') ||
      termStr.includes('TERMINAL_CUSTOM_HOOK')
    ) {
      return 'stopped';
    }
    if (
      statusStr.includes('ERROR') ||
      statusStr.includes('FAILED') ||
      termStr.includes('ERROR') ||
      termStr.includes('FAILED')
    ) {
      return 'error';
    }
    return 'done';
  }

  function getSummaryDisplayTitle(summary) {
    const value = unwrapSummary(summary);
    if (!value || typeof value !== 'object') return '';
    const annotated = typeof value.annotations?.title === 'string' ? value.annotations.title.trim() : '';
    if (annotated) return annotated;
    return typeof value.summary === 'string' ? value.summary.trim() : '';
  }

  function getTailConversationSegment(value) {
    return String(value == null ? '' : value)
      .trim()
      .replace(/\/+$/, '')
      .split('/')
      .filter(Boolean)
      .pop() || '';
  }

  function isSameConversationId(a, b) {
    const left = String(a == null ? '' : a).trim();
    const right = String(b == null ? '' : b).trim();
    if (!left || !right) return false;
    if (left === right) return true;
    const leftTail = getTailConversationSegment(left);
    const rightTail = getTailConversationSegment(right);
    return Boolean(leftTail && rightTail && leftTail === rightTail);
  }

  function normalizeSubagentEntry(id, summary, allSummaries, activeConversationId) {
    const value = unwrapSummary(summary);
    const safe = value && typeof value === 'object' ? value : {};
    const meta = getTrajectoryMeta(safe);
    const spec = meta.subagentSpec && typeof meta.subagentSpec === 'object' ? meta.subagentSpec : {};
    const annotations = safe.annotations && typeof safe.annotations === 'object' ? safe.annotations : {};
    const annotatedTitle = typeof annotations.title === 'string' ? annotations.title.trim() : '';
    const scriptName = String(meta.agentScript?.name || safe.agentScript?.name || '').trim();
    const rawRole = String(spec.role || '').trim();
    const summaryText = typeof safe.summary === 'string' ? safe.summary.trim() : '';
    const rawTypeName = spec.typeName == null ? '' : String(spec.typeName).trim();
    const typeNameLower = rawTypeName.toLowerCase();
    const isSwarm =
      typeNameLower === 'worker' ||
      /^swarm\s+worker/i.test(rawRole) ||
      annotatedTitle.startsWith('@') ||
      rawRole.startsWith('@') ||
      summaryText.startsWith('@');

    let title = '';
    if (isSwarm) {
      const roleName = rawRole.replace(/^Swarm\s+Worker\s*\((.+)\)$/i, '$1').trim();
      const swarmName = scriptName || roleName || annotatedTitle || summaryText;
      title = swarmName ? (swarmName.startsWith('@') ? swarmName : `@${swarmName}`) : 'Swarm Worker';
    } else {
      title = rawRole || annotatedTitle || summaryText || scriptName || 'Subagent';
    }

    const rawStepCount = Number(safe.stepCount ?? safe.step_count ?? 0);
    const stepCount = Number.isFinite(rawStepCount) && rawStepCount > 0 ? Math.floor(rawStepCount) : 0;
    const createdAtMs = firstTimestampMs([
      safe.createdTime,
      safe.created_time,
      safe.createdAt,
      safe.created_at,
      meta.createdAt,
      meta.createdTime,
      safe.metadata?.createTime,
      safe.metadata?.createdAt,
      annotations.createdAt,
    ]);
    const updatedAtMs = firstTimestampMs([
      safe.lastModifiedTime,
      safe.last_modified_time,
      safe.updatedTime,
      safe.updateTime,
      safe.updatedAt,
      safe.updated_at,
      meta.updatedAt,
      meta.updatedTime,
      meta.lastModifiedTime,
      safe.metadata?.updateTime,
      safe.metadata?.updatedAt,
      safe.state?.updateTime,
    ]);

    const rawParentId = String(meta.parentConversationId || meta.parent_conversation_id || '').trim();
    const rawRootId = String(meta.rootConversationId || meta.root_conversation_id || '').trim();
    const parentConversationId = rawParentId || rawRootId || '';
    const rootConversationId = rawRootId || parentConversationId || '';

    let parentTitle = '';
    if (parentConversationId) {
      parentTitle = getSummaryDisplayTitle(getSummaryById(allSummaries, parentConversationId));
    }
    if (!parentTitle && rootConversationId && rootConversationId !== parentConversationId) {
      parentTitle = getSummaryDisplayTitle(getSummaryById(allSummaries, rootConversationId));
    }

    const isCurrentConversation = Boolean(
      activeConversationId &&
      (isSameConversationId(activeConversationId, parentConversationId) ||
        isSameConversationId(activeConversationId, rootConversationId))
    );

    return {
      id: String(id == null ? '' : id).trim(),
      title,
      kind: isSwarm ? 'swarm' : 'subagent',
      typeName: rawTypeName,
      state: normalizeSubagentState(safe),
      stepCount,
      createdAtMs,
      updatedAtMs,
      parentConversationId,
      rootConversationId,
      parentTitle,
      isCurrentConversation,
    };
  }

  function parseJsonSafe(raw) {
    if (!raw || typeof raw !== 'string') return null;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  function getStepToolCall(step) {
    if (!step || typeof step !== 'object') return null;
    const toolCall =
      step.metadata?.toolCall ||
      step.generic?.toolCall ||
      (step.step?.case === 'generic' && step.step.value && typeof step.step.value === 'object'
        ? step.step.value.toolCall
        : null);
    return toolCall && typeof toolCall === 'object' ? toolCall : null;
  }

  function parseToolArguments(toolCall) {
    if (!toolCall || typeof toolCall !== 'object') return null;
    const raw = toolCall.argumentsJson ?? toolCall.arguments_json ?? toolCall.arguments;
    if (raw && typeof raw === 'object') return raw;
    if (typeof raw !== 'string' || !raw.trim()) return null;
    return parseJsonSafe(raw);
  }

  function normalizeChecklistStatus(raw) {
    if (raw === true) return 'done';
    if (raw === false) return 'pending';
    if (raw == null) return '';
    return String(raw).trim().toLowerCase();
  }

  function isChecklistDoneStatus(status) {
    if (!status) return false;
    if (/^(?:done|complete[ds]?|finish(?:ed)?|success(?:ful)?|resolved|closed)$/.test(status)) return true;
    return status === '已完成' || status === '完成';
  }

  function isChecklistActiveStatus(status) {
    if (!status) return false;
    if (/^(?:in[_ -]?progress|inprogress|running|active|current|doing|working)$/.test(status)) return true;
    return status === '进行中' || status === '進行中' || status === '处理中' || status === '處理中';
  }

  function buildChecklistFromArgs(args) {
    if (!args || typeof args !== 'object') return null;
    const rawSteps = Array.isArray(args.steps) ? args.steps : null;
    if (!rawSteps) return null;
    const items = [];
    for (let i = 0; i < rawSteps.length; i += 1) {
      const raw = rawSteps[i];
      if (!raw || typeof raw !== 'object') continue;
      const title = String(raw.title ?? raw.text ?? raw.content ?? raw.name ?? '').trim();
      if (!title) continue;
      items.push({ title, status: normalizeChecklistStatus(raw.status ?? raw.state) });
    }
    if (items.length === 0) return null;

    let done = 0;
    let activeTitle = '';
    let firstPendingTitle = '';
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (isChecklistDoneStatus(item.status)) {
        done += 1;
        continue;
      }
      if (!firstPendingTitle) firstPendingTitle = item.title;
      if (!activeTitle && isChecklistActiveStatus(item.status)) activeTitle = item.title;
    }
    return {
      done,
      total: items.length,
      currentTitle: activeTitle || firstPendingTitle || '',
      items,
    };
  }

  function extractLatestChecklist(steps) {
    if (!Array.isArray(steps)) return null;
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const toolCall = getStepToolCall(steps[i]);
      if (!toolCall) continue;
      if (String(toolCall.name || '').trim().toLowerCase() !== 'update_steps') continue;
      const checklist = buildChecklistFromArgs(parseToolArguments(toolCall));
      if (checklist) return checklist;
    }
    return null;
  }

  function extractLatestFocusText(steps) {
    if (!Array.isArray(steps)) return '';
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const step = steps[i];
      if (!step || typeof step !== 'object') continue;
      if (isUserInputStep(step)) break;
      const toolCall = getStepToolCall(step);
      if (!toolCall) continue;
      if (String(toolCall.name || '').trim().toLowerCase() !== 'update_focus') continue;
      const args = parseToolArguments(toolCall);
      const focus = args && typeof args.focus === 'string' ? args.focus.trim() : '';
      if (focus) return focus;
    }
    return '';
  }

  function extractShortBaseName(rawUri) {
    if (!rawUri || typeof rawUri !== 'string') return '';
    let clean = rawUri.trim();
    try {
      clean = decodeURIComponent(clean);
    } catch {}
    clean = clean.replace(/^file:\/+/i, '').replace(/[\\/]+$/, '');
    const parts = clean.split(/[\\/]/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : '';
  }

  function extractLiveTextSnippet(rawText, { preferTail = false, maxLen = 72 } = {}) {
    if (!rawText || typeof rawText !== 'string') return '';
    const cleanLine = (line) =>
      String(line || '')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/^[#>*\-\d.\s]+/, '')
        .replace(/[*_`~]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    const lines = rawText
      .split(/\r?\n/)
      .map(cleanLine)
      .filter((line) => line.length > 0);
    if (!lines.length) return '';
    const picked = preferTail ? lines[lines.length - 1] : lines[0];
    return picked.slice(0, maxLen);
  }

  function getStepType(step) {
    if (!step || typeof step !== 'object') return '';
    if (typeof step.type === 'string' && step.type.trim()) return step.type.trim().toUpperCase();
    const stepCase = typeof step.step?.case === 'string' ? step.step.case : '';
    if (!stepCase) return '';
    const known = {
      plannerResponse: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      thinking: 'CORTEX_STEP_TYPE_THINKING',
      generic: 'CORTEX_STEP_TYPE_GENERIC',
      systemMessage: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',
      userInput: 'CORTEX_STEP_TYPE_USER_INPUT',
      checkpoint: 'CORTEX_STEP_TYPE_CHECKPOINT',
      ephemeralMessage: 'CORTEX_STEP_TYPE_EPHEMERAL_MESSAGE',
      conversationHistory: 'CORTEX_STEP_TYPE_CONVERSATION_HISTORY',
    };
    if (Object.prototype.hasOwnProperty.call(known, stepCase)) return known[stepCase];
    return 'CORTEX_STEP_TYPE_' + stepCase.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
  }

  function getShortStepType(step) {
    const type = getStepType(step);
    return type.startsWith('CORTEX_STEP_TYPE_') ? type.slice('CORTEX_STEP_TYPE_'.length) : type;
  }

  function isUserInputStep(step) {
    if (!step || typeof step !== 'object') return false;
    const type = getStepType(step);
    return type === 'CORTEX_STEP_TYPE_USER_INPUT' || type === 'USER_INPUT';
  }

  function normalizeActivityStatus(step) {
    const raw = step && typeof step === 'object' ? step.status : undefined;
    if (typeof raw === 'number') {
      if (raw === 1) return 'CORTEX_STEP_STATUS_PENDING';
      if (raw === 2) return 'CORTEX_STEP_STATUS_RUNNING';
      if (raw === 3) return 'CORTEX_STEP_STATUS_DONE';
      if (raw === 4) return 'CORTEX_STEP_STATUS_ERROR';
      if (raw === 5) return 'CORTEX_STEP_STATUS_CANCELED';
      return '';
    }
    return String(raw || '').trim().toUpperCase();
  }

  function getStepValue(step, key) {
    if (!step || typeof step !== 'object') return {};
    if (step[key] && typeof step[key] === 'object') return step[key];
    if (step.step?.case === key && step.step.value && typeof step.step.value === 'object') return step.step.value;
    return {};
  }

  function extractSingleStepActivity(step) {
    if (!step || typeof step !== 'object') return null;
    const type = getStepType(step);
    const status = normalizeActivityStatus(step);
    const waiting = status === 'CORTEX_STEP_STATUS_WAITING';
    const toolCall = getStepToolCall(step);
    const toolName = String(toolCall?.name || '').trim().toLowerCase();
    const toolArgs = parseToolArguments(toolCall) || {};
    const runCommandVal = getStepValue(step, 'runCommand');
    const commandStatusVal = getStepValue(step, 'commandStatus');
    const viewFileVal = getStepValue(step, 'viewFile');
    const codeActionVal = getStepValue(step, 'codeAction');
    const toolSummary = String(
      step.metadata?.toolSummary || runCommandVal.toolSummary || toolArgs.toolSummary || ''
    ).trim();
    const startedAt = step.metadata?.createdAt ?? step.createdAt ?? null;
    const isIgnored = IGNORED_ACTIVITY_STEP_TYPES.has(type) || BOOKKEEPING_TOOLS.has(toolName);

    let kind = 'running';
    let detail = toolSummary;
    let isToolStep = false;

    if (waiting) {
      kind = 'waiting';
    } else if (type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE') {
      const pr = step.plannerResponse && typeof step.plannerResponse === 'object'
        ? step.plannerResponse
        : getStepValue(step, 'plannerResponse');
      const respText = String(pr.modifiedResponse || pr.response || '').trim();
      const thinkText = String(pr.thinking || '').trim();
      if (respText) {
        kind = 'responding';
        detail = extractLiveTextSnippet(respText, { preferTail: false });
      } else if (thinkText) {
        kind = 'thinking';
        detail = extractLiveTextSnippet(thinkText, { preferTail: true });
      } else if (status === 'CORTEX_STEP_STATUS_PENDING') {
        kind = 'waiting';
      } else {
        kind = 'thinking';
      }
    } else if (type === 'CORTEX_STEP_TYPE_THINKING' || step.step?.case === 'thinking') {
      kind = 'thinking';
      const val = step.step?.case === 'thinking' ? step.step.value : step.thinking;
      const text = typeof val === 'string'
        ? val
        : (val && typeof val === 'object' ? String(val.thinking || val.text || val.response || '') : '');
      if (text.trim()) detail = extractLiveTextSnippet(text, { preferTail: true });
    } else if (
      type === 'CORTEX_STEP_TYPE_VIEW_FILE' ||
      toolName === 'read_file' ||
      toolName === 'view_file'
    ) {
      kind = 'reading_file';
      isToolStep = true;
      const file = extractShortBaseName(
        viewFileVal.absolutePathUri || toolArgs.Path || toolArgs.AbsolutePath || ''
      );
      const startLine = Number(
        toolArgs.StartLine || (viewFileVal.startLine != null ? Number(viewFileVal.startLine) + 1 : 0)
      );
      const endLine = Number(
        toolArgs.EndLine || (viewFileVal.endLine != null ? Number(viewFileVal.endLine) + 1 : 0)
      );
      if (file) {
        detail = startLine > 0 && endLine >= startLine ? `${file}:${startLine}-${endLine}` : file;
      }
    } else if (
      type === 'CORTEX_STEP_TYPE_CODE_ACTION' ||
      toolName === 'edit_file' ||
      toolName === 'write_file' ||
      toolName === 'write_to_file' ||
      toolName === 'replace_file_content' ||
      toolName === 'multi_replace_file_content'
    ) {
      kind = 'editing_file';
      isToolStep = true;
      const file = extractShortBaseName(
        codeActionVal.actionSpec?.editFile?.path?.absoluteUri ||
          codeActionVal.actionSpec?.createFile?.path?.absoluteUri ||
          toolArgs.Path ||
          toolArgs.TargetFile ||
          ''
      );
      if (file) detail = file;
    } else if (type === 'CORTEX_STEP_TYPE_COMMAND_STATUS' || toolName === 'command_status') {
      kind = 'waiting_command';
      isToolStep = true;
      if (!detail) {
        const cmdLine = String(
          commandStatusVal.commandLine || runCommandVal.commandLine || toolArgs.CommandId || ''
        ).replace(/\s+/g, ' ').trim();
        if (cmdLine) detail = cmdLine.slice(0, 44);
      }
    } else if (type === 'CORTEX_STEP_TYPE_RUN_COMMAND' || toolName === 'run_command') {
      kind = 'running_command';
      isToolStep = true;
      if (!detail) {
        const cmdLine = String(runCommandVal.commandLine || toolArgs.CommandLine || '')
          .replace(/\s+/g, ' ')
          .trim();
        if (cmdLine) detail = cmdLine.slice(0, 44);
      }
    } else if (
      type === 'CORTEX_STEP_TYPE_GREP_SEARCH' ||
      type === 'CORTEX_STEP_TYPE_FIND' ||
      type === 'CORTEX_STEP_TYPE_LIST_DIRECTORY' ||
      toolName === 'grep_search' ||
      toolName === 'find_by_name' ||
      toolName === 'list_dir'
    ) {
      kind = 'searching';
      isToolStep = true;
      if (!detail) {
        detail = String(
          toolArgs.Query ||
            toolArgs.Pattern ||
            extractShortBaseName(toolArgs.SearchPath || toolArgs.DirectoryPath || '') ||
            ''
        ).slice(0, 40);
      }
    } else if (
      type === 'CORTEX_STEP_TYPE_SEARCH_WEB' ||
      toolName === 'search_web' ||
      toolName === 'read_url_content'
    ) {
      kind = 'web_search';
      isToolStep = true;
      if (!detail) detail = String(toolArgs.query || toolArgs.Url || '').slice(0, 40);
    } else if (
      type === 'CORTEX_STEP_TYPE_BROWSER_SUBAGENT' ||
      toolName === 'invoke_subagent' ||
      toolName === 'swarm' ||
      toolName === 'browser_subagent'
    ) {
      kind = 'subagent';
      isToolStep = true;
      if (!detail) detail = String(toolArgs.Role || toolArgs.name || toolArgs.TaskName || '').slice(0, 40);
    } else if (
      type === 'CORTEX_STEP_TYPE_MCP_TOOL' ||
      toolName === 'call_mcp_tool' ||
      toolName.startsWith('mcp_')
    ) {
      kind = 'mcp_tool';
      isToolStep = true;
      if (!detail) detail = String(toolArgs.ToolName || toolArgs.ServerName || '').slice(0, 40);
    } else if (toolName === 'ask_question') {
      kind = 'waiting';
      isToolStep = true;
    } else if (toolName) {
      kind = 'tool';
      isToolStep = true;
      if (!detail) detail = toolName;
    }

    return {
      kind,
      detail: String(detail || '').slice(0, 72),
      toolName,
      status,
      waiting,
      startedAt,
      isToolStep,
      isBookkeeping: BOOKKEEPING_TOOLS.has(toolName),
      isIgnored,
    };
  }

  function classifyStepActivity(steps) {
    if (!Array.isArray(steps) || !steps.some(Boolean)) return null;
    const parsed = steps.map((step) => (step ? extractSingleStepActivity(step) : null));

    const findLatestTurnFocus = (beforeIdx) => {
      for (let i = Math.min(beforeIdx, steps.length) - 1; i >= 0; i -= 1) {
        const step = steps[i];
        if (!step || typeof step !== 'object') continue;
        if (isUserInputStep(step)) break;
        const toolCall = getStepToolCall(step);
        if (String(toolCall?.name || '').trim().toLowerCase() !== 'update_focus') continue;
        const args = parseToolArguments(toolCall);
        const focus = args && typeof args.focus === 'string' ? args.focus.trim() : '';
        if (focus) return focus.slice(0, 72);
      }
      return '';
    };

    const hasCompletedToolInTurn = (beforeIdx) => {
      for (let i = beforeIdx - 1; i >= 0; i -= 1) {
        const step = steps[i];
        if (isUserInputStep(step)) return false;
        const info = parsed[i];
        if (!info || info.isIgnored) continue;
        if (info.isToolStep) return true;
        if (getStepType(step) === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE') return false;
      }
      return false;
    };

    let targetIdx = -1;
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const info = parsed[i];
      if (info && !info.isIgnored && ACTIVE_STEP_STATUSES.has(info.status)) {
        targetIdx = i;
        break;
      }
    }

    if (targetIdx < 0) {
      let lastStep = null;
      for (let i = steps.length - 1; i >= 0; i -= 1) {
        if (steps[i]) {
          lastStep = steps[i];
          break;
        }
      }
      const lastTs =
        lastStep?.metadata?.completedAt ||
        lastStep?.metadata?.createdAt ||
        lastStep?.completedAt ||
        lastStep?.createdAt ||
        null;
      const postTool = hasCompletedToolInTurn(steps.length);
      return {
        kind: postTool ? 'thinking' : 'waiting',
        detail: postTool ? findLatestTurnFocus(steps.length) : '',
        toolName: '',
        waiting: false,
        startedAt: lastTs,
      };
    }

    const targetInfo = parsed[targetIdx];
    if (!targetInfo) return null;
    if (targetInfo.kind === 'thinking' && !targetInfo.detail) {
      const focusText = findLatestTurnFocus(targetIdx);
      if (focusText) {
        return {
          kind: 'thinking',
          detail: focusText,
          toolName: targetInfo.toolName,
          waiting: false,
          startedAt: targetInfo.startedAt,
        };
      }
    }
    return {
      kind: targetInfo.kind,
      detail: String(targetInfo.detail || '').slice(0, 72),
      toolName: targetInfo.toolName,
      waiting: targetInfo.waiting,
      startedAt: targetInfo.startedAt,
    };
  }

  function extractSubagentProgressFromSteps(steps) {
    const list = Array.isArray(steps) ? steps : [];
    return {
      activity: classifyStepActivity(list),
      focusText: extractLatestFocusText(list),
      checklist: extractLatestChecklist(list),
    };
  }

  function hasChecklistContent(checklist) {
    if (!checklist || typeof checklist !== 'object' || Array.isArray(checklist)) return false;
    if (Array.isArray(checklist.items) && checklist.items.length > 0) return true;
    const total = Number(checklist.total);
    if (Number.isFinite(total) && total > 0) return true;
    return Object.keys(checklist).length > 0;
  }

  function isProgressRunning(progress, runningHint) {
    if (runningHint !== undefined) {
      if (typeof runningHint === 'string') {
        const state = runningHint.trim().toLowerCase();
        return isActiveState(state) || state === 'running';
      }
      return Boolean(runningHint);
    }
    if (progress && typeof progress === 'object') {
      if (progress.running === false || progress.isRunning === false || progress.active === false) return false;
      if (progress.running === true || progress.isRunning === true || progress.active === true) return true;
      if (typeof progress.state === 'string' && progress.state.trim()) {
        const state = progress.state.trim().toLowerCase();
        return isActiveState(state) || state === 'running' || state === 'active';
      }
    }
    return true;
  }

  function mergeSubagentProgress(prevProgress, nextProgress, runningHint) {
    const prev = prevProgress && typeof prevProgress === 'object' ? prevProgress : {};
    const next = nextProgress && typeof nextProgress === 'object' ? nextProgress : {};
    let checklist;
    if (hasChecklistContent(next.checklist)) {
      checklist = next.checklist;
    } else if (hasChecklistContent(prev.checklist)) {
      checklist = prev.checklist;
    } else {
      checklist = next.checklist != null ? next.checklist : (prev.checklist != null ? prev.checklist : null);
    }
    const nextFocus = typeof next.focusText === 'string' ? next.focusText.trim() : '';
    let focusText = nextFocus;
    if (!focusText && isProgressRunning(next, runningHint)) {
      focusText = typeof prev.focusText === 'string' ? prev.focusText.trim() : '';
    }
    return {
      activity: next.activity || prev.activity || null,
      focusText,
      checklist,
    };
  }

  function getStepRawValue(step, key) {
    if (!step || typeof step !== 'object') return null;
    if (step[key] != null) return step[key];
    if (step.step && step.step.case === key && step.step.value != null) return step.step.value;
    return null;
  }

  function getShortStepStatus(step) {
    if (!step || typeof step !== 'object') return '';
    const raw = normalizeActivityStatus(step);
    return raw.startsWith('CORTEX_STEP_STATUS_') ? raw.slice('CORTEX_STEP_STATUS_'.length) : raw;
  }

  function normalizeToolCallEntry(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const fn = raw.function && typeof raw.function === 'object' ? raw.function : null;
    const nameRaw = raw.name ?? raw.toolName ?? raw.tool_name ?? (fn ? fn.name : undefined);
    const argsRaw =
      raw.argumentsJson ??
      raw.arguments_json ??
      raw.arguments ??
      raw.args ??
      raw.input ??
      (fn ? fn.arguments : undefined);
    const name = nameRaw == null ? '' : String(nameRaw).trim();
    if (!name && argsRaw == null) return null;
    const out = { ...raw };
    if (out.name == null && name) out.name = name;
    if (
      out.argumentsJson == null &&
      out.arguments_json == null &&
      out.arguments == null &&
      argsRaw !== undefined
    ) {
      out.arguments = argsRaw;
    }
    return out;
  }

  function getTimelineExecutionToolCall(step) {
    if (!step || typeof step !== 'object') return null;
    const candidates = [
      getStepToolCall(step),
      step.toolCall,
      step.tool_call,
      step.step && step.step.value && typeof step.step.value === 'object' ? step.step.value.toolCall : null,
      Array.isArray(step.tool_calls) ? step.tool_calls[0] : null,
      getShortStepType(step) !== 'PLANNER_RESPONSE' && Array.isArray(step.toolCalls)
        ? step.toolCalls[0]
        : null,
    ];
    for (let i = 0; i < candidates.length; i += 1) {
      const normalized = normalizeToolCallEntry(candidates[i]);
      if (normalized) return normalized;
    }
    return null;
  }

  function getTimelinePlannerResponse(step) {
    if (!step || typeof step !== 'object') return {};
    const direct = getStepRawValue(step, 'plannerResponse');
    if (direct && typeof direct === 'object' && !Array.isArray(direct) && Object.keys(direct).length > 0) {
      return direct;
    }
    const synthesized = {};
    if (step.thinking !== undefined) synthesized.thinking = step.thinking;
    if (step.response !== undefined) synthesized.response = step.response;
    if (step.modifiedResponse !== undefined) synthesized.modifiedResponse = step.modifiedResponse;
    if (step.toolCalls !== undefined) synthesized.toolCalls = step.toolCalls;
    if (step.tool_calls !== undefined) synthesized.tool_calls = step.tool_calls;
    return synthesized;
  }

  function getTimelinePlannerToolCalls(step, plannerResponse) {
    const lists = [
      plannerResponse ? plannerResponse.toolCalls : null,
      plannerResponse ? plannerResponse.tool_calls : null,
      step ? step.toolCalls : null,
      step ? step.tool_calls : null,
    ];
    for (let i = 0; i < lists.length; i += 1) {
      const list = lists[i];
      if (!Array.isArray(list)) continue;
      const calls = [];
      for (let j = 0; j < list.length; j += 1) {
        const normalized = normalizeToolCallEntry(list[j]);
        if (normalized) calls.push(normalized);
      }
      if (calls.length > 0) return calls;
    }
    return [];
  }

  function thinkingValueToText(value) {
    if (value == null) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (typeof value === 'object' && !Array.isArray(value)) {
      const nested = value.thinking ?? value.text ?? value.content ?? value.response;
      return nested == null ? '' : String(nested);
    }
    return '';
  }

  function extractDisplayText(value, depth = 0) {
    if (value == null || depth > 6) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (typeof value === 'bigint') return value.toString();
    if (Array.isArray(value)) {
      return value
        .map((item) => extractDisplayText(item, depth + 1))
        .filter((text) => text && text.trim())
        .join('\n');
    }
    if (typeof value === 'object') {
      const fields = [
        'combinedOutput',
        'output',
        'stdout',
        'stderr',
        'content',
        'text',
        'result',
        'response',
        'message',
        'error',
        'summary',
        'full',
        'truncated',
        'markdown',
      ];
      const parts = [];
      for (let i = 0; i < fields.length; i += 1) {
        const field = fields[i];
        if (value[field] == null) continue;
        const text = extractDisplayText(value[field], depth + 1);
        const trimmed = text ? text.trim() : '';
        if (trimmed && !parts.includes(trimmed)) parts.push(trimmed);
      }
      if (parts.length > 0) return parts.join('\n');
      try {
        return JSON.stringify(value, (_key, val) => (typeof val === 'bigint' ? val.toString() : val), 2) || '';
      } catch {
        return '';
      }
    }
    return '';
  }

  function extractTimelineStepOutput(step) {
    if (!step || typeof step !== 'object') return '';
    const genericVal = getStepValue(step, 'generic');
    const runCommandVal = getStepValue(step, 'runCommand');
    const viewFileVal = getStepValue(step, 'viewFile');
    const candidates = [
      genericVal.output,
      genericVal.result,
      genericVal.response,
      runCommandVal.combinedOutput,
      runCommandVal.output,
      viewFileVal.content,
      step.content,
      step.output,
      step.result,
      step.response,
    ];
    const nested =
      step.step && step.step.value && typeof step.step.value === 'object' ? step.step.value : null;
    if (nested && nested !== genericVal && nested !== runCommandVal && nested !== viewFileVal) {
      candidates.push(nested.content, nested.output, nested.result);
    }
    for (let i = 0; i < candidates.length; i += 1) {
      const text = extractDisplayText(candidates[i]);
      if (text && text.trim()) return text.trim();
    }
    return '';
  }

  function formatTimelineArgsPreview(rawArgs) {
    if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return '';
    const keys = Object.keys(rawArgs).filter((key) => rawArgs[key] != null);
    if (keys.length === 0) return '';
    const lines = [];
    let hasComplex = false;
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      const value = rawArgs[key];
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed) lines.push(`${key}: ${trimmed}`);
      } else if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
        lines.push(`${key}: ${String(value)}`);
      } else if (
        Array.isArray(value) &&
        value.every((item) => item == null || typeof item !== 'object')
      ) {
        const joined = value
          .map((item) => (item == null ? '' : String(item)))
          .filter(Boolean)
          .join(', ');
        if (joined) lines.push(`${key}: ${joined}`);
        else if (value.length === 0) lines.push(`${key}: []`);
      } else {
        hasComplex = true;
      }
    }
    let text = '';
    if (hasComplex) {
      try {
        text = JSON.stringify(rawArgs, (_key, val) => (typeof val === 'bigint' ? val.toString() : val), 2) || '';
      } catch {
        text = lines.join('\n');
      }
    } else {
      text = lines.join('\n');
    }
    if (text.length > TIMELINE_MAX_ARGS_CHARS) text = text.slice(0, TIMELINE_MAX_ARGS_CHARS);
    return text;
  }

  function stepHasErrorSignal(step, shortStatus) {
    if (
      shortStatus.includes('ERROR') ||
      shortStatus.includes('FAIL') ||
      shortStatus.includes('CANCEL')
    ) {
      return true;
    }
    const visited = new Set();
    const scan = (value, depth) => {
      if (!value || typeof value !== 'object' || depth > 5 || visited.has(value)) return false;
      visited.add(value);
      if (Array.isArray(value)) return value.some((item) => scan(item, depth + 1));
      if (value.isError === true || value.is_error === true || value.error === true || value.success === false) {
        return true;
      }
      if (typeof value.error === 'string' && value.error.trim()) return true;
      const exitKeys = ['exitCode', 'exit_code', 'exitcode', 'returnCode', 'return_code'];
      for (let i = 0; i < exitKeys.length; i += 1) {
        const raw = value[exitKeys[i]];
        if (raw == null || raw === '') continue;
        const num = Number(raw);
        if (Number.isFinite(num) && num !== 0) return true;
      }
      const containers = [
        'metadata',
        'generic',
        'result',
        'runCommand',
        'commandStatus',
        'viewFile',
        'codeAction',
        'grepSearch',
        'output',
        'content',
        'response',
        'results',
        'items',
        'step',
        'value',
        'data',
      ];
      for (let i = 0; i < containers.length; i += 1) {
        const child = value[containers[i]];
        if (child && typeof child === 'object' && scan(child, depth + 1)) return true;
      }
      return false;
    };
    return scan(step, 0);
  }

  function getTimelineStepStatus(step) {
    const shortStatus = getShortStepStatus(step);
    if (stepHasErrorSignal(step, shortStatus)) return 'error';
    if (shortStatus === 'WAITING' || shortStatus === 'PENDING' || shortStatus === 'NOT_STARTED') {
      return 'waiting';
    }
    if (
      shortStatus === 'RUNNING' ||
      shortStatus === 'GENERATING' ||
      shortStatus === 'IN_PROGRESS'
    ) {
      return 'running';
    }
    return 'done';
  }

  function isTimelineStepActive(step) {
    return TIMELINE_ACTIVE_STATUSES.has(getShortStepStatus(step));
  }

  function getStepCreatedAtMs(step) {
    if (!step || typeof step !== 'object') return 0;
    const meta = step.metadata && typeof step.metadata === 'object' ? step.metadata : {};
    const nested = step.step && step.step.value && typeof step.step.value === 'object' ? step.step.value : {};
    const nestedMeta = nested.metadata && typeof nested.metadata === 'object' ? nested.metadata : {};
    return firstTimestampMs([
      meta.createdAt,
      meta.created_at,
      meta.createTime,
      nestedMeta.createdAt,
      nestedMeta.created_at,
      step.createdAt,
      step.created_at,
      step.createdAtMs,
      step.timestamp,
      meta.completedAt,
      meta.completed_at,
      nestedMeta.completedAt,
      step.completedAt,
    ]);
  }

  function extractUserInputItemText(item) {
    if (typeof item === 'string') return item;
    if (!item || typeof item !== 'object') return '';
    if (typeof item.text === 'string' && item.text.trim()) return item.text;
    if (typeof item.content === 'string' && item.content.trim()) return item.content;
    if (typeof item.query === 'string' && item.query.trim()) return item.query;
    if (item.chunk && typeof item.chunk === 'object') {
      if (item.chunk.case === 'text' && typeof item.chunk.value === 'string') return item.chunk.value;
      const scopeContent = item.chunk.value?.scopeItem?.value?.content;
      if (typeof scopeContent === 'string' && scopeContent.trim()) return scopeContent;
    }
    return '';
  }

  function cleanUserInputText(raw) {
    if (raw == null) return '';
    let text = String(raw);
    const reqMatch = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
    if (reqMatch && reqMatch[1] && reqMatch[1].trim()) {
      text = reqMatch[1];
    } else {
      text = text
        .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, '')
        .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
        .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, '');
    }
    return text.trim();
  }

  function extractUserInputTextFromStep(step) {
    if (!step || typeof step !== 'object') return '';
    const rawVal = getStepRawValue(step, 'userInput');
    const val = rawVal && typeof rawVal === 'object' && !Array.isArray(rawVal) ? rawVal : {};
    const candidates = [];
    if (typeof val.userResponse === 'string') candidates.push(val.userResponse);
    if (typeof val.response === 'string') candidates.push(val.response);
    if (Array.isArray(val.items)) {
      const joined = val.items
        .map(extractUserInputItemText)
        .filter((text) => text && text.trim())
        .join('\n');
      if (joined.trim()) candidates.push(joined);
    }
    if (typeof val.text === 'string') candidates.push(val.text);
    if (typeof val.content === 'string') candidates.push(val.content);
    if (typeof val.query === 'string') candidates.push(val.query);
    if (typeof val.userInput === 'string') candidates.push(val.userInput);
    if (typeof rawVal === 'string') candidates.push(rawVal);
    if (typeof step.userResponse === 'string') candidates.push(step.userResponse);
    if (typeof step.text === 'string') candidates.push(step.text);
    if (typeof step.content === 'string') candidates.push(step.content);
    if (typeof step.query === 'string') candidates.push(step.query);
    if (Array.isArray(step.items)) {
      const joined = step.items
        .map(extractUserInputItemText)
        .filter((text) => text && text.trim())
        .join('\n');
      if (joined.trim()) candidates.push(joined);
    }
    for (let i = 0; i < candidates.length; i += 1) {
      const cleaned = cleanUserInputText(candidates[i]);
      if (cleaned) return cleaned;
    }
    return '';
  }

  function getSystemMessageRawText(step) {
    if (!step || typeof step !== 'object') return '';
    const collect = (value) => {
      if (value == null) return '';
      if (typeof value === 'string') return value;
      if (Array.isArray(value)) {
        return value
          .map((item) => collect(item))
          .filter((text) => text && text.trim())
          .join('\n');
      }
      if (typeof value === 'object') {
        const fields = ['text', 'content', 'message', 'body', 'value', 'systemMessage', 'items'];
        for (let i = 0; i < fields.length; i += 1) {
          const text = collect(value[fields[i]]);
          if (text && text.trim()) return text;
        }
      }
      return '';
    };
    const rawVal = getStepRawValue(step, 'systemMessage');
    let text = collect(rawVal);
    if (!text.trim()) {
      const fallbackKeys = ['content', 'text', 'message', 'systemMessage'];
      for (let i = 0; i < fallbackKeys.length; i += 1) {
        const candidate = collect(step[fallbackKeys[i]]);
        if (candidate && candidate.trim()) {
          text = candidate;
          break;
        }
      }
    }
    return text;
  }

  function extractDelegatedTaskFromSystemMessage(step) {
    let raw = getSystemMessageRawText(step);
    if (!raw || !raw.trim()) return '';
    raw = raw.replace(/<\/?SYSTEM_MESSAGE>/gi, '');
    const parts = raw.split(/\[Message\]/i);
    for (let i = 1; i < parts.length; i += 1) {
      const segment = parts[i];
      const contentIdx = segment.search(/content=/i);
      if (contentIdx < 0) continue;
      let content = segment.slice(contentIdx + 'content='.length).trim();
      if (!content) continue;
      if (NON_TASK_SYSTEM_PATTERNS.some((pattern) => pattern.test(content))) continue;
      return content;
    }
    return '';
  }

  function mergeTimelineToolCalls(primary, fallback) {
    if (!primary) return fallback || null;
    if (!fallback) return primary;
    const primaryArgs = parseToolArguments(primary);
    const fallbackArgs = parseToolArguments(fallback);
    const mergedArgs = {
      ...(fallbackArgs && typeof fallbackArgs === 'object' ? fallbackArgs : {}),
      ...(primaryArgs && typeof primaryArgs === 'object' ? primaryArgs : {}),
    };
    const out = { ...fallback, ...primary };
    try {
      out.argumentsJson = JSON.stringify(mergedArgs);
    } catch {
      if (fallback.argumentsJson != null && primary.argumentsJson == null) {
        out.argumentsJson = fallback.argumentsJson;
      }
    }
    delete out.arguments_json;
    delete out.arguments;
    delete out.args;
    delete out.input;
    return out;
  }

  function createTimelineActivityStep(step, toolCall) {
    if (!step || typeof step !== 'object') return step;
    const type = getStepType(step);
    const normalizedType =
      type && !type.startsWith('CORTEX_STEP_TYPE_') ? `CORTEX_STEP_TYPE_${type}` : type;
    const baseMeta = step.metadata && typeof step.metadata === 'object' ? step.metadata : {};
    const existingToolCall = getStepToolCall(step);
    const needsToolCall = Boolean(toolCall) && (!existingToolCall || toolCall !== existingToolCall);
    if (normalizedType === step.type && !needsToolCall) return step;
    return {
      ...step,
      ...(normalizedType ? { type: normalizedType } : {}),
      metadata: needsToolCall ? { ...baseMeta, toolCall } : baseMeta,
    };
  }

  function buildPendingTimelineToolItem(plannerStep, toolCall, stepIndex, ordinal) {
    const meta = plannerStep && plannerStep.metadata && typeof plannerStep.metadata === 'object'
      ? plannerStep.metadata
      : {};
    const syntheticStep = {
      type: 'CORTEX_STEP_TYPE_GENERIC',
      status: plannerStep ? plannerStep.status : undefined,
      metadata: {
        toolCall,
        createdAt: meta.createdAt,
        toolSummary: meta.toolSummary,
      },
    };
    const activity = extractSingleStepActivity(syntheticStep) || {};
    const toolName = String(activity.toolName || toolCall?.name || '').trim().toLowerCase();
    const plannerStatus = getTimelineStepStatus(plannerStep);
    const status =
      plannerStatus === 'error' ? 'error' : (plannerStatus === 'running' ? 'running' : 'waiting');
    const args = parseToolArguments(toolCall) || {};
    return {
      kind: 'tool',
      id: `step-${stepIndex}-tool-${ordinal}`,
      stepIndex,
      activityKind: activity.kind || 'tool',
      toolName,
      detail: String(activity.detail || toolName || '').slice(0, 72),
      status,
      argsPreview: formatTimelineArgsPreview(args),
      outputPreview: '',
      createdAtMs: getStepCreatedAtMs(plannerStep),
    };
  }

  function extractSubagentTimelineFromSteps(steps, opts) {
    const list = Array.isArray(steps) ? steps : [];
    const options = opts && typeof opts === 'object' ? opts : {};
    const normalizeLimit = (value, fallback, min) => {
      const num = Number(value);
      return Number.isFinite(num) && num >= min ? Math.floor(num) : fallback;
    };
    const maxItems = normalizeLimit(options.maxItems, TIMELINE_DEFAULT_MAX_ITEMS, 0);
    const maxOutputChars = normalizeLimit(
      options.maxOutputChars,
      TIMELINE_DEFAULT_MAX_OUTPUT_CHARS,
      1
    );
    const maxThinkingChars = normalizeLimit(
      options.maxThinkingChars,
      TIMELINE_DEFAULT_MAX_THINKING_CHARS,
      1
    );

    const execByIndex = new Map();
    for (let i = 0; i < list.length; i += 1) {
      const step = list[i];
      if (!step || typeof step !== 'object') continue;
      const shortType = getShortStepType(step);
      if (TIMELINE_IGNORED_STEP_TYPES.has(shortType)) continue;
      if (!TIMELINE_TOOL_STEP_TYPES.has(shortType)) continue;
      const toolCall = getTimelineExecutionToolCall(step);
      const toolName = String(toolCall?.name || '').trim().toLowerCase();
      if (BOOKKEEPING_TOOLS.has(toolName)) continue;
      const outputText = extractTimelineStepOutput(step);
      if (shortType === 'GENERIC' && !toolCall && !outputText) continue;
      execByIndex.set(i, { toolCall, shortType, outputText });
    }

    const matchedExecIndexes = new Set();
    const plannerPendingByIndex = new Map();
    const plannerExecMatch = new Map();
    for (let i = 0; i < list.length; i += 1) {
      const step = list[i];
      if (!step || typeof step !== 'object') continue;
      if (getShortStepType(step) !== 'PLANNER_RESPONSE') continue;
      const plannerResponse = getTimelinePlannerResponse(step);
      const toolCalls = getTimelinePlannerToolCalls(step, plannerResponse).filter(
        (toolCall) => !BOOKKEEPING_TOOLS.has(String(toolCall.name || '').trim().toLowerCase())
      );
      if (toolCalls.length === 0) continue;
      let windowEnd = list.length;
      for (let j = i + 1; j < list.length; j += 1) {
        const nextStep = list[j];
        if (!nextStep || typeof nextStep !== 'object') continue;
        const nextShortType = getShortStepType(nextStep);
        if (nextShortType === 'PLANNER_RESPONSE' || nextShortType === 'USER_INPUT') {
          windowEnd = j;
          break;
        }
      }
      let cursor = i + 1;
      const unmatched = [];
      for (let k = 0; k < toolCalls.length; k += 1) {
        const toolCall = toolCalls[k];
        const callId = String(
          toolCall.id ?? toolCall.toolCallId ?? toolCall.tool_call_id ?? toolCall.callId ?? ''
        ).trim();
        const callName = String(toolCall.name || '').trim().toLowerCase();
        let matchedIndex = -1;
        if (callId) {
          for (let j = i + 1; j < windowEnd; j += 1) {
            const record = execByIndex.get(j);
            if (!record || matchedExecIndexes.has(j)) continue;
            const execId = String(
              record.toolCall?.id ??
                record.toolCall?.toolCallId ??
                record.toolCall?.tool_call_id ??
                record.toolCall?.callId ??
                ''
            ).trim();
            if (execId && execId === callId) {
              matchedIndex = j;
              break;
            }
          }
        }
        if (matchedIndex < 0) {
          for (let j = cursor; j < windowEnd; j += 1) {
            const record = execByIndex.get(j);
            if (!record || matchedExecIndexes.has(j)) continue;
            const execName = String(record.toolCall?.name || '').trim().toLowerCase();
            if (!callName || !execName || execName === callName) {
              matchedIndex = j;
              break;
            }
          }
        }
        if (matchedIndex >= 0) {
          matchedExecIndexes.add(matchedIndex);
          if (matchedIndex >= cursor) cursor = matchedIndex + 1;
          if (!plannerExecMatch.has(matchedIndex)) plannerExecMatch.set(matchedIndex, toolCall);
        } else {
          unmatched.push(toolCall);
        }
      }
      if (unmatched.length > 0) plannerPendingByIndex.set(i, unmatched);
    }

    const items = [];
    let taskAdded = false;
    for (let i = 0; i < list.length; i += 1) {
      const step = list[i];
      if (!step || typeof step !== 'object') continue;
      const shortType = getShortStepType(step);
      if (TIMELINE_IGNORED_STEP_TYPES.has(shortType)) continue;

      if (shortType === 'USER_INPUT') {
        if (!taskAdded) {
          const text = extractUserInputTextFromStep(step);
          if (text) {
            items.push({
              kind: 'task',
              id: `step-${i}-task`,
              stepIndex: i,
              text,
              createdAtMs: getStepCreatedAtMs(step),
            });
            taskAdded = true;
          }
        }
        continue;
      }

      if (shortType === 'SYSTEM_MESSAGE') {
        if (!taskAdded) {
          const text = extractDelegatedTaskFromSystemMessage(step);
          if (text) {
            items.push({
              kind: 'task',
              id: `step-${i}-task`,
              stepIndex: i,
              text,
              createdAtMs: getStepCreatedAtMs(step),
            });
            taskAdded = true;
          }
        }
        continue;
      }

      if (shortType === 'PLANNER_RESPONSE') {
        const plannerResponse = getTimelinePlannerResponse(step);
        const active = isTimelineStepActive(step);
        const createdAtMs = getStepCreatedAtMs(step);

        let thinkingRaw = thinkingValueToText(plannerResponse.thinking);
        if (!thinkingRaw.trim()) thinkingRaw = thinkingValueToText(step.thinking);
        const thinkingText = thinkingRaw.trim()
          ? thinkingRaw.trim().slice(0, maxThinkingChars)
          : '';
        if (thinkingText) {
          items.push({
            kind: 'thinking',
            id: `step-${i}-thinking`,
            stepIndex: i,
            text: thinkingText,
            preview: extractLiveTextSnippet(thinkingText, {
              preferTail: false,
              maxLen: TIMELINE_PREVIEW_MAX_CHARS,
            }),
            active,
            createdAtMs,
          });
        }

        let responseRaw = plannerResponse.modifiedResponse != null
          ? extractDisplayText(plannerResponse.modifiedResponse)
          : '';
        if (!responseRaw.trim()) {
          responseRaw = plannerResponse.response != null
            ? extractDisplayText(plannerResponse.response)
            : '';
        }
        if (!responseRaw.trim() && step.modifiedResponse != null) {
          responseRaw = extractDisplayText(step.modifiedResponse);
        }
        if (!responseRaw.trim() && step.response != null) {
          responseRaw = extractDisplayText(step.response);
        }
        const responseText = responseRaw.trim();
        if (responseText) {
          items.push({
            kind: 'response',
            id: `step-${i}-response`,
            stepIndex: i,
            text: responseText,
            active,
            createdAtMs,
          });
        }

        const pendingCalls = plannerPendingByIndex.get(i);
        if (pendingCalls && pendingCalls.length > 0) {
          for (let k = 0; k < pendingCalls.length; k += 1) {
            items.push(buildPendingTimelineToolItem(step, pendingCalls[k], i, k));
          }
        }
        continue;
      }

      if (shortType === 'THINKING' || step.step?.case === 'thinking') {
        let rawVal = getStepRawValue(step, 'thinking');
        if (rawVal == null) rawVal = step.content ?? step.text ?? step.response;
        const rawText = thinkingValueToText(rawVal);
        const thinkingText = rawText.trim() ? rawText.trim().slice(0, maxThinkingChars) : '';
        if (thinkingText) {
          items.push({
            kind: 'thinking',
            id: `step-${i}-thinking`,
            stepIndex: i,
            text: thinkingText,
            preview: extractLiveTextSnippet(thinkingText, {
              preferTail: false,
              maxLen: TIMELINE_PREVIEW_MAX_CHARS,
            }),
            active: isTimelineStepActive(step),
            createdAtMs: getStepCreatedAtMs(step),
          });
        }
        continue;
      }

      const execRecord = execByIndex.get(i);
      if (execRecord) {
        const plannerToolCall = plannerExecMatch.get(i) || null;
        const effectiveToolCall = mergeTimelineToolCalls(execRecord.toolCall, plannerToolCall);
        const activityStep = createTimelineActivityStep(step, effectiveToolCall);
        const activity = extractSingleStepActivity(activityStep) || {};
        const toolName = String(
          activity.toolName || effectiveToolCall?.name || ''
        ).trim().toLowerCase();
        const args = parseToolArguments(effectiveToolCall) || {};
        const outputText = execRecord.outputText || '';
        items.push({
          kind: 'tool',
          id: `step-${i}-tool`,
          stepIndex: i,
          activityKind: activity.kind || 'tool',
          toolName,
          detail: String(activity.detail || toolName || '').slice(0, 72),
          status: getTimelineStepStatus(step),
          argsPreview: formatTimelineArgsPreview(args),
          outputPreview:
            outputText.length > maxOutputChars ? outputText.slice(0, maxOutputChars) : outputText,
          createdAtMs: getStepCreatedAtMs(step),
        });
      }
    }

    const totalItems = items.length;
    let finalItems = items;
    let truncatedCount = 0;
    if (totalItems > maxItems) {
      if (maxItems <= 0) {
        finalItems = [];
        truncatedCount = totalItems;
      } else {
        const taskItem = items.find((item) => item.kind === 'task') || null;
        if (taskItem) {
          const rest = items.filter((item) => item !== taskItem);
          const keepCount = Math.max(0, maxItems - 1);
          const newest = keepCount > 0 ? rest.slice(-keepCount) : [];
          finalItems = [taskItem, ...newest];
          truncatedCount = totalItems - finalItems.length;
        } else {
          finalItems = items.slice(-maxItems);
          truncatedCount = totalItems - finalItems.length;
        }
      }
    }

    return {
      items: finalItems,
      totalSteps: list.length,
      truncatedCount,
      progress: extractSubagentProgressFromSteps(list),
    };
  }

  function stripAnsi(text) {
    if (text == null) return '';
    return String(text)
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n');
  }

  function parseCliAgentId(rawId) {
    if (rawId == null) return null;
    const match = /^cli:([^:\s]+):(\d+)$/.exec(String(rawId).trim());
    if (!match) return null;
    const parentConversationId = match[1];
    if (!parentConversationId || parentConversationId.includes('..')) return null;
    const stepIndex = Number(match[2]);
    if (!Number.isSafeInteger(stepIndex) || stepIndex < 0) return null;
    return { parentConversationId, stepIndex };
  }

  function extractCliHeredoc(commandLine) {
    const lines = String(commandLine == null ? '' : commandLine).split(/\r?\n/);
    const shellLines = [];
    const bodies = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const match = /<<(-?)\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_][A-Za-z0-9_-]*))/.exec(line);
      if (!match) {
        shellLines.push(line);
        i += 1;
        continue;
      }
      shellLines.push(line);
      const stripTabs = match[1] === '-';
      const tag = match[2] || match[3] || match[4];
      i += 1;
      const body = [];
      while (i < lines.length) {
        const candidate = stripTabs ? lines[i].replace(/^\t+/, '') : lines[i];
        if (candidate === tag) {
          i += 1;
          break;
        }
        body.push(lines[i]);
        i += 1;
      }
      if (body.length > 0) bodies.push(body.join('\n'));
    }
    return { shellText: shellLines.join('\n'), heredocPrompt: bodies.join('\n') };
  }

  function splitCliShellSegments(text) {
    const src = String(text == null ? '' : text);
    const segments = [];
    let current = '';
    let quote = '';
    for (let i = 0; i < src.length; i += 1) {
      const ch = src[i];
      if (quote === "'") {
        current += ch;
        if (ch === "'") quote = '';
        continue;
      }
      if (quote === '"') {
        if (ch === '\\' && i + 1 < src.length) {
          current += ch + src[i + 1];
          i += 1;
          continue;
        }
        current += ch;
        if (ch === '"') quote = '';
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        current += ch;
        continue;
      }
      if (ch === '\\' && i + 1 < src.length) {
        current += ch + src[i + 1];
        i += 1;
        continue;
      }
      if (ch === '\n' || ch === ';') {
        segments.push(current);
        current = '';
        continue;
      }
      if ((ch === '&' && src[i + 1] === '&') || (ch === '|' && src[i + 1] === '|')) {
        segments.push(current);
        current = '';
        i += 1;
        continue;
      }
      if (ch === '|') {
        segments.push(current);
        current = '';
        continue;
      }
      current += ch;
    }
    segments.push(current);
    return segments;
  }

  function tokenizeCliSegment(segment) {
    const text = String(segment || '');
    const tokens = [];
    let current = '';
    let hasToken = false;
    let quote = '';
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (quote === "'") {
        if (ch === "'") quote = '';
        else current += ch;
        continue;
      }
      if (quote === '"') {
        if (ch === '"') {
          quote = '';
          continue;
        }
        if (ch === '\\' && i + 1 < text.length && '"\\$`'.includes(text[i + 1])) {
          current += text[i + 1];
          i += 1;
          continue;
        }
        current += ch;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        hasToken = true;
        continue;
      }
      if (ch === '\\' && i + 1 < text.length) {
        current += text[i + 1];
        i += 1;
        hasToken = true;
        continue;
      }
      if (/\s/.test(ch)) {
        if (hasToken || current.length > 0) {
          tokens.push(current);
          current = '';
          hasToken = false;
        }
        continue;
      }
      current += ch;
      hasToken = true;
    }
    if (hasToken || current.length > 0) tokens.push(current);
    return tokens;
  }

  function getCliBasename(token) {
    const raw = String(token || '').split(/[\\/]/).filter(Boolean).pop() || '';
    return raw.replace(/\.exe$/i, '');
  }

  function stripCliCommandWrappers(tokens) {
    const list = Array.isArray(tokens) ? tokens : [];
    const isAssignment = (token) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(token);
    let i = 0;
    while (i < list.length) {
      while (i < list.length && isAssignment(list[i])) i += 1;
      if (i >= list.length) return null;
      const base = getCliBasename(list[i]).toLowerCase();
      if (base === 'env') {
        i += 1;
        while (i < list.length) {
          const token = list[i];
          if (token === '--') {
            i += 1;
            break;
          }
          if (token === '-u' || token === '--unset') {
            i += 2;
            continue;
          }
          if (token.startsWith('-') || isAssignment(token)) {
            i += 1;
            continue;
          }
          break;
        }
        continue;
      }
      if (base === 'nohup' || base === 'time') {
        i += 1;
        while (i < list.length && list[i].startsWith('-')) i += 1;
        continue;
      }
      if (base === 'nice') {
        i += 1;
        while (i < list.length && list[i].startsWith('-')) {
          if (list[i] === '-n') {
            i += 2;
            continue;
          }
          i += 1;
        }
        continue;
      }
      if (base === 'timeout') {
        i += 1;
        while (i < list.length) {
          const token = list[i];
          if (token === '--') {
            i += 1;
            break;
          }
          if (token === '-s' || token === '-k' || token === '--signal' || token === '--kill-after') {
            i += 2;
            continue;
          }
          if (token.startsWith('-')) {
            i += 1;
            continue;
          }
          i += 1;
          break;
        }
        continue;
      }
      return { executable: list[i], args: list.slice(i + 1) };
    }
    return null;
  }

  function isCliRedirectionToken(token) {
    const value = String(token || '');
    if (value === '&') return true;
    return /^(?:\d*>>?|\d*<|&>|\d*>&\d+|<<-?.*)$/.test(value);
  }

  function parseCliAgentArgs(args) {
    const list = Array.isArray(args) ? args : [];
    const flags = new Set();
    const positionals = [];
    const promptCandidates = [];
    let model = '';
    let workdir = '';
    let endOfOptions = false;
    let i = 0;
    const readValue = (inline) => {
      if (inline != null) return { value: inline, consumed: 0 };
      if (i + 1 < list.length) {
        const next = String(list[i + 1] ?? '');
        if (
          !isCliRedirectionToken(next) &&
          !(next.startsWith('-') && next.length > 1 && !/^-\d+$/.test(next))
        ) {
          return { value: next, consumed: 1 };
        }
      }
      return { value: null, consumed: 0 };
    };
    while (i < list.length) {
      const raw = String(list[i] ?? '');
      if (endOfOptions) {
        positionals.push(raw);
        i += 1;
        continue;
      }
      if (raw === '--') {
        endOfOptions = true;
        i += 1;
        continue;
      }
      if (isCliRedirectionToken(raw)) {
        if (/^(?:\d*>>?|\d*<|<<-?)$/.test(raw) && i + 1 < list.length) i += 1;
        i += 1;
        continue;
      }
      if (raw.startsWith('--') && raw.length > 2) {
        const eq = raw.indexOf('=');
        const name = (eq >= 0 ? raw.slice(0, eq) : raw).toLowerCase();
        const inline = eq >= 0 ? raw.slice(eq + 1) : null;
        flags.add(name);
        if (name === '--model') {
          const res = readValue(inline);
          if (res.value != null) model = res.value;
          i += 1 + res.consumed;
          continue;
        }
        if (name === '--cwd' || name === '--work-dir' || name === '--workdir') {
          const res = readValue(inline);
          if (res.value != null) workdir = res.value;
          i += 1 + res.consumed;
          continue;
        }
        if (name === '--prompt' || name === '--single') {
          const res = readValue(inline);
          if (res.value != null) promptCandidates.push(res.value);
          i += 1 + res.consumed;
          continue;
        }
        if (CLI_VALUE_LONG_FLAGS.has(name)) {
          const res = readValue(inline);
          i += 1 + res.consumed;
          continue;
        }
        i += 1;
        continue;
      }
      if (raw.startsWith('-') && raw.length > 1 && !/^-\d+$/.test(raw)) {
        const lower = raw.toLowerCase();
        flags.add(lower);
        if (raw === '-m') {
          const res = readValue(null);
          if (res.value != null) model = res.value;
          i += 1 + res.consumed;
          continue;
        }
        if (raw === '-w' || raw === '-C') {
          const res = readValue(null);
          if (res.value != null) workdir = res.value;
          i += 1 + res.consumed;
          continue;
        }
        if (raw === '-p' || raw === '-q') {
          const res = readValue(null);
          if (res.value != null) promptCandidates.push(res.value);
          i += 1 + res.consumed;
          continue;
        }
        if (raw === '-s' || raw === '-a' || raw === '-i') {
          const res = readValue(null);
          i += 1 + res.consumed;
          continue;
        }
        i += 1;
        continue;
      }
      positionals.push(raw);
      i += 1;
    }
    return {
      flags,
      positionals,
      model: model.trim(),
      workdir: workdir.trim(),
      promptCandidates,
    };
  }

  function isCliAgentInvocation(cliTool, parsed) {
    const flags = parsed.flags;
    const first = String(parsed.positionals[0] || '').trim().toLowerCase();
    const hasAny = (...names) => names.some((name) => flags.has(name));
    const rejectHelpVersion = hasAny('--help', '-h', '--version', '-v');

    if (cliTool === 'qodercli') {
      if (rejectHelpVersion || flags.has('--list-models')) return false;
      if (first === 'login' || first === 'logout' || first === 'auth' || first === 'config') return false;
      const execFlags = [
        '-p',
        '--print',
        '-m',
        '--model',
        '-w',
        '--cwd',
        '-r',
        '--resume',
        '-c',
        '--continue',
        '--permission-mode',
      ];
      return hasAny(...execFlags) || parsed.positionals.length > 0;
    }
    if (cliTool === 'codex') {
      if (rejectHelpVersion || first === 'login') return false;
      return first === 'exec' || hasAny('-p', '--prompt');
    }
    if (cliTool === 'kimi') {
      if (rejectHelpVersion || first === 'login' || first === 'doctor') return false;
      return hasAny('-p', '--print', '--prompt');
    }
    if (cliTool === 'grok') {
      if (rejectHelpVersion || first === 'login' || first === 'doctor') return false;
      return hasAny('-p', '--single', '--prompt');
    }
    if (cliTool === 'hermes') {
      if (rejectHelpVersion) return false;
      return first === 'chat' || hasAny('-q', '-z');
    }
    if (cliTool === 'claude') {
      if (rejectHelpVersion) return false;
      return hasAny('-p', '--print');
    }
    return false;
  }

  function selectCliAgentPrompt({ heredocPrompt, promptCandidates, positionals, cliTool }) {
    const heredoc = String(heredocPrompt || '').trim();
    if (heredoc) return heredoc;
    for (let i = 0; i < promptCandidates.length; i += 1) {
      const candidate = String(promptCandidates[i] ?? '').trim();
      if (candidate) return candidate;
    }
    const rest = Array.isArray(positionals) ? positionals.slice() : [];
    if (rest.length > 0) {
      const first = String(rest[0] || '').trim().toLowerCase();
      if ((cliTool === 'codex' && first === 'exec') || (cliTool === 'hermes' && first === 'chat')) {
        rest.shift();
      }
    }
    return rest.join(' ').trim();
  }

  function detectCliAgentCommand(commandLine) {
    if (commandLine == null) return null;
    const raw = String(commandLine);
    if (!raw.trim()) return null;
    const { shellText, heredocPrompt } = extractCliHeredoc(raw);
    const segments = splitCliShellSegments(shellText);
    for (let s = 0; s < segments.length; s += 1) {
      const segment = String(segments[s] || '').trim();
      if (!segment) continue;
      const tokens = tokenizeCliSegment(segment);
      if (!tokens.length) continue;
      const wrapped = stripCliCommandWrappers(tokens);
      if (!wrapped) continue;
      const cliTool = getCliBasename(wrapped.executable).toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(CLI_AGENT_LABELS, cliTool)) continue;
      const parsed = parseCliAgentArgs(wrapped.args);
      if (!isCliAgentInvocation(cliTool, parsed)) continue;
      const promptText = selectCliAgentPrompt({
        heredocPrompt,
        promptCandidates: parsed.promptCandidates,
        positionals: parsed.positionals,
        cliTool,
      });
      return {
        cliTool,
        cliLabel: CLI_AGENT_LABELS[cliTool],
        model: parsed.model,
        workdir: parsed.workdir,
        promptText,
        matchedSegment: segment,
      };
    }
    return null;
  }

  function pickCliString(values) {
    for (let i = 0; i < values.length; i += 1) {
      const value = values[i];
      if (value == null || typeof value === 'object') continue;
      const text = String(value).trim();
      if (text) return text;
    }
    return '';
  }

  function coerceCliOutputText(value) {
    if (typeof value === 'string') return value;
    if (value == null) return '';
    if (typeof value === 'object') {
      if (!Array.isArray(value) && ('full' in value || 'truncated' in value)) {
        if (typeof value.full === 'string' && value.full.trim()) return value.full;
        if (typeof value.truncated === 'string' && value.truncated.trim()) return value.truncated;
        return '';
      }
      return extractDisplayText(value);
    }
    if (typeof value === 'bigint') return value.toString();
    return String(value);
  }

  function firstNonEmptyCliOutput(candidates) {
    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i];
      if (candidate == null) continue;
      const text = coerceCliOutputText(candidate);
      if (text && text.trim()) return text;
    }
    return '';
  }

  function toCliExitCode(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
    if (typeof value === 'bigint') {
      const num = Number(value);
      return Number.isFinite(num) ? Math.trunc(num) : null;
    }
    if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value.trim());
    return null;
  }

  function pickCliExitCode(values) {
    for (let i = 0; i < values.length; i += 1) {
      const code = toCliExitCode(values[i]);
      if (code != null) return code;
    }
    return null;
  }

  function parseCliExitCodeFromText(text) {
    const raw = stripAnsi(String(text || ''));
    if (!raw.trim()) return null;
    const patterns = [
      /(?:command\s+)?exited\s+with\s+(?:code|status)\s+(-?\d+)/i,
      /\bexit[\s_-]*code\s*[:=]?\s*(-?\d+)/i,
      /\bexitCode["']?\s*[:=]\s*(-?\d+)/i,
    ];
    for (let i = 0; i < patterns.length; i += 1) {
      const match = patterns[i].exec(raw);
      if (match) {
        const code = Number(match[1]);
        if (Number.isFinite(code)) return code;
      }
    }
    return null;
  }

  function findCliTaskId(text) {
    const raw = stripAnsi(String(text || ''));
    if (!raw.trim()) return '';
    const full = /(?:^|[\s"'(=])([^\s"'()<>=]+\/task-\d+)/i.exec(raw);
    if (full && full[1]) return full[1].replace(/[),.;]+$/, '');
    const bare = /(?:^|[\s"'(=])(task-\d+)/i.exec(raw);
    return bare && bare[1] ? bare[1].replace(/[),.;]+$/, '') : '';
  }

  function findCliTaskLogPath(text) {
    const raw = stripAnsi(String(text || ''));
    if (!raw.trim()) return '';
    const regex = /(?:file:\/\/)?[^\s"'`<>]*\.system_generated[\\/]tasks[\\/]task-\d+\.log/gi;
    let match = null;
    let last = '';
    while ((match = regex.exec(raw)) !== null) last = match[0];
    return last ? last.replace(/[),.;]+$/, '') : '';
  }

  function isCliSystemMessageStep(step) {
    if (!step || typeof step !== 'object') return false;
    const type = getStepType(step);
    if (type === 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE' || type === 'SYSTEM_MESSAGE') return true;
    return step.step?.case === 'systemMessage';
  }

  function isCliRunCommandStep(step) {
    if (!step || typeof step !== 'object') return false;
    const type = getStepType(step);
    if (type === 'CORTEX_STEP_TYPE_RUN_COMMAND' || type === 'RUN_COMMAND') return true;
    if (step.step?.case === 'runCommand') return true;
    if (step.runCommand && typeof step.runCommand === 'object') return true;
    const toolCall = getStepToolCall(step);
    if (String(toolCall?.name || '').trim().toLowerCase() !== 'run_command') return false;
    return (
      type === 'CORTEX_STEP_TYPE_GENERIC' ||
      type === 'GENERIC' ||
      step.step?.case === 'generic' ||
      Boolean(step.generic && typeof step.generic === 'object') ||
      !type
    );
  }

  function parseCliBackgroundCompletion(step, fallbackNow) {
    if (!step || typeof step !== 'object') return null;
    const metadata = step.metadata && typeof step.metadata === 'object' ? step.metadata : {};
    const nestedVal = step.step && step.step.value && typeof step.step.value === 'object'
      ? step.step.value
      : {};
    const nestedMeta = nestedVal.metadata && typeof nestedVal.metadata === 'object'
      ? nestedVal.metadata
      : {};
    const rawText = getSystemMessageRawText(step);
    const text = stripAnsi(rawText).replace(/<\/?SYSTEM_MESSAGE>/gi, '').trim();
    const sourceSteps = Array.isArray(metadata.sourceSteps)
      ? metadata.sourceSteps
      : (Array.isArray(nestedMeta.sourceSteps) ? nestedMeta.sourceSteps : []);
    const sourceStep = sourceSteps[0] && typeof sourceSteps[0] === 'object' ? sourceSteps[0] : null;
    let sourceStepIndex = null;
    if (sourceStep) {
      const rawIndex = sourceStep.stepIndex ?? sourceStep.step_index ?? sourceStep.index;
      const num = Number(rawIndex);
      if (Number.isFinite(num) && num >= 0 && Math.floor(num) === num) sourceStepIndex = num;
    }
    const taskId =
      findCliTaskId(text) ||
      pickCliString([metadata.taskId, metadata.task_id, nestedMeta.taskId, nestedVal.taskId]);
    const isCompletion =
      Boolean(taskId) ||
      /finished\s+with\s+result\s*:/i.test(text) ||
      sourceStepIndex != null;
    if (!isCompletion) return null;

    let resultText = '';
    const marker = /finished\s+with\s+result\s*:/i.exec(text);
    if (marker) {
      resultText = text.slice(marker.index + marker[0].length).trim();
    } else {
      const contentIdx = text.search(/\bcontent\s*=/i);
      if (contentIdx >= 0) {
        resultText = text.slice(contentIdx).replace(/^content\s*=\s*/i, '').trim();
      } else {
        resultText = text;
      }
    }
    resultText = resultText
      .replace(/^Task\s+id\s+"[^"]*"\s*/i, '')
      .replace(/<\/?SYSTEM_MESSAGE>/gi, '')
      .trim();

    let exitCode = pickCliExitCode([
      metadata.exitCode,
      metadata.exit_code,
      nestedMeta.exitCode,
      nestedMeta.exit_code,
    ]);
    if (exitCode == null) exitCode = parseCliExitCodeFromText(resultText || text);

    const logPath =
      findCliTaskLogPath(text) ||
      pickCliString([
        metadata.logPath,
        metadata.taskLogPath,
        metadata.outputPath,
        nestedMeta.logPath,
        nestedMeta.taskLogPath,
        nestedVal.logPath,
      ]);

    let completedAtMs = firstTimestampMs([
      metadata.completedAt,
      metadata.completed_at,
      metadata.createTime,
      metadata.createdAt,
      nestedMeta.completedAt,
      nestedMeta.completed_at,
      nestedMeta.createTime,
      nestedMeta.createdAt,
      step.completedAt,
      step.createdAt,
    ]);
    if (!completedAtMs) {
      const match = /\btimestamp\s*=\s*([^\s\]"']+)/i.exec(text);
      if (match) completedAtMs = parseTimestampMs(match[1]);
    }
    if (!completedAtMs) completedAtMs = fallbackNow;

    return {
      stepIndex: sourceStepIndex,
      taskId,
      exitCode,
      resultText,
      completedAtMs,
      logPath,
    };
  }

  function extractCliAgentsFromSteps(steps, options = {}) {
    const list = Array.isArray(steps) ? steps : [];
    const opts = options && typeof options === 'object' ? options : {};
    const rawOffset = Number(opts.stepOffset);
    const stepOffset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
    const parentConversationId = String(
      opts.parentConversationId == null ? '' : opts.parentConversationId
    ).trim();
    const parentTitle = String(opts.parentTitle == null ? '' : opts.parentTitle).trim();
    const isCurrentConversation = opts.isCurrentConversation === true;
    const rawNow = Number(opts.now);
    const now = Number.isFinite(rawNow) && rawNow > 0 ? rawNow : Date.now();

    const completionsByStepIndex = new Map();
    const completions = [];
    for (let i = 0; i < list.length; i += 1) {
      const step = list[i];
      if (!isCliSystemMessageStep(step)) continue;
      const completion = parseCliBackgroundCompletion(step, now);
      if (!completion) continue;
      completions.push(completion);
      if (completion.stepIndex != null) {
        completionsByStepIndex.set(completion.stepIndex, completion);
      }
    }

    const entries = [];
    for (let i = 0; i < list.length; i += 1) {
      const step = list[i];
      if (!isCliRunCommandStep(step)) continue;
      const absIdx = stepOffset + i;
      const runCommandVal = getStepValue(step, 'runCommand');
      const genericVal = getStepValue(step, 'generic');
      const commandStatusVal = getStepValue(step, 'commandStatus');
      const toolCall = getStepToolCall(step);
      const toolArgs = parseToolArguments(toolCall) || {};
      const commandLine = String(
        runCommandVal.commandLine ||
        toolArgs.CommandLine ||
        toolArgs.commandLine ||
        toolArgs.Command ||
        toolArgs.command ||
        genericVal.commandLine ||
        genericVal.args?.CommandLine ||
        genericVal.args?.commandLine ||
        step.commandLine ||
        ''
      ).trim();
      if (!commandLine) continue;
      const detected = detectCliAgentCommand(commandLine);
      if (!detected) continue;

      const toolSummary = stripAnsi(
        pickCliString([
          step.metadata?.toolSummary,
          runCommandVal.toolSummary,
          genericVal.toolSummary,
          genericVal.args?.toolSummary,
          toolArgs.toolSummary,
          step.toolSummary,
        ])
      )
        .replace(/\s+/g, ' ')
        .trim();

      const combinedOutput = firstNonEmptyCliOutput([
        runCommandVal.combinedOutput,
        runCommandVal.combined_output,
        genericVal.combinedOutput,
        genericVal.combined_output,
        genericVal.output,
        genericVal.result,
        genericVal.response,
        runCommandVal.output,
        step.combinedOutput,
        step.output,
        step.result,
        step.response,
      ]);
      const stdoutText = coerceCliOutputText(
        runCommandVal.stdout ?? runCommandVal.stdOut ?? genericVal.stdout ?? step.stdout ?? ''
      );
      const stderrText = coerceCliOutputText(
        runCommandVal.stderr ?? runCommandVal.stdErr ?? genericVal.stderr ?? step.stderr ?? ''
      );
      let outputText = combinedOutput;
      if (!outputText.trim()) {
        const parts = [];
        if (stdoutText.trim()) parts.push(stdoutText);
        if (stderrText.trim()) parts.push(stderrText);
        outputText = parts.join('\n');
      }
      if (!outputText.trim()) outputText = extractTimelineStepOutput(step);

      let taskId = pickCliString([
        runCommandVal.taskId,
        runCommandVal.task_id,
        runCommandVal.backgroundTaskId,
        runCommandVal.background_task_id,
        genericVal.taskId,
        genericVal.task_id,
        step.taskId,
        step.task_id,
        step.metadata?.taskId,
        step.metadata?.task_id,
      ]);
      if (!taskId) {
        taskId = findCliTaskId([outputText, commandLine, toolSummary, stdoutText, stderrText].join('\n'));
      }

      let completion = null;
      if (completionsByStepIndex.has(absIdx)) completion = completionsByStepIndex.get(absIdx);
      if (!completion && completionsByStepIndex.has(i)) completion = completionsByStepIndex.get(i);
      if (!completion && taskId) {
        for (let c = 0; c < completions.length; c += 1) {
          const candidate = completions[c];
          if (!candidate || !candidate.taskId) continue;
          const candidateTail = candidate.taskId.split('/').filter(Boolean).pop() || '';
          const taskTail = taskId.split('/').filter(Boolean).pop() || '';
          if (
            candidate.taskId === taskId ||
            candidate.taskId.endsWith('/' + taskId) ||
            taskId.endsWith('/' + candidate.taskId) ||
            (candidateTail && taskTail && candidateTail === taskTail)
          ) {
            completion = candidate;
            break;
          }
        }
      }
      if (completion && !taskId && completion.taskId) taskId = completion.taskId;

      const originalOutputText = outputText;
      const backgrounded = /running as a background task/i.test(originalOutputText);
      if (completion && completion.resultText && (!outputText.trim() || backgrounded)) {
        outputText = completion.resultText;
      }

      let exitCode =
        completion && completion.exitCode != null
          ? completion.exitCode
          : pickCliExitCode([
              runCommandVal.exitCode,
              runCommandVal.exit_code,
              runCommandVal.exitcode,
              commandStatusVal.exitCode,
              commandStatusVal.exit_code,
              genericVal.exitCode,
              genericVal.exit_code,
              step.exitCode,
              step.exit_code,
              step.metadata?.exitCode,
              step.metadata?.exit_code,
            ]);
      if (exitCode == null) exitCode = parseCliExitCodeFromText(outputText);
      if (exitCode == null) exitCode = parseCliExitCodeFromText(originalOutputText);

      let logPath = pickCliString([
        runCommandVal.logPath,
        runCommandVal.taskLogPath,
        runCommandVal.task_log_path,
        genericVal.logPath,
        genericVal.taskLogPath,
        step._taskLogPath,
        step.logPath,
        step.metadata?.logPath,
        step.metadata?.taskLogPath,
        completion ? completion.logPath : '',
      ]);
      if (!logPath) {
        logPath = findCliTaskLogPath(
          [originalOutputText, commandLine, toolSummary, completion ? completion.resultText : ''].join('\n')
        );
      }

      const statusRaw = normalizeActivityStatus(step);
      const statusUpper = String(statusRaw || '').toUpperCase();
      const statusShort = getShortStepStatus(step);
      const userRejected =
        Boolean(
          step.userRejected === true ||
          step.user_rejected === true ||
          runCommandVal.userRejected === true ||
          runCommandVal.user_rejected === true ||
          genericVal.userRejected === true ||
          genericVal.user_rejected === true ||
          step.metadata?.userRejected === true
        ) || statusUpper.includes('REJECT');
      const timedOut = Boolean(
        step.timedOut === true ||
        step.timed_out === true ||
        runCommandVal.timedOut === true ||
        runCommandVal.timed_out === true ||
        genericVal.timedOut === true ||
        genericVal.timed_out === true ||
        step.metadata?.timedOut === true ||
        (completion && completion.timedOut === true)
      );
      const activeStatus =
        statusShort === 'RUNNING' || statusShort === 'PENDING' || statusShort === 'WAITING';
      const cancelledStatus =
        statusShort === 'CANCELED' ||
        statusShort === 'CANCELLED' ||
        statusShort.includes('CANCEL');
      let state = 'done';
      if (activeStatus) {
        state = 'running';
      } else if (userRejected || cancelledStatus) {
        state = 'cancelled';
      } else if (
        backgrounded &&
        !/command exited with code/i.test(originalOutputText) &&
        !completion
      ) {
        state = 'running';
      } else if (
        timedOut ||
        statusShort === 'ERROR' ||
        statusUpper.includes('ERROR') ||
        (exitCode != null && exitCode !== 0)
      ) {
        state = 'error';
      } else {
        state = 'done';
      }

      const promptLine =
        stripAnsi(detected.promptText || '')
          .split('\n')
          .map((line) => line.replace(/\s+/g, ' ').trim())
          .find((line) => line.length > 0)
          ?.replace(/^[#>*\-•\s`]+/, '')
          .replace(/`/g, '')
          .trim() || '';
      const fallbackRole = `${detected.cliLabel}${detected.model ? ' · ' + detected.model : ''}`;
      const role = String(toolSummary || promptLine || fallbackRole).slice(0, 72).trim();

      const createdAtMs = getStepCreatedAtMs(step) || now;
      const stepCompletedAtMs = firstTimestampMs([
        step.metadata?.completedAt,
        step.metadata?.completed_at,
        step.metadata?.updateTime,
        step.completedAt,
        step.completed_at,
        runCommandVal.completedAt,
        genericVal.completedAt,
      ]);
      let updatedAtMs = completion && completion.completedAtMs
        ? completion.completedAtMs
        : (stepCompletedAtMs || createdAtMs);
      if (
        state === 'running' &&
        !stepCompletedAtMs &&
        (!completion || !completion.completedAtMs)
      ) {
        updatedAtMs = Math.max(now, createdAtMs);
      }

      const progress = {
        activity: {
          kind: 'running_command',
          detail: toolSummary || role,
          toolName: 'run_command',
          status:
            statusRaw ||
            (state === 'running' ? 'CORTEX_STEP_STATUS_RUNNING' : 'CORTEX_STEP_STATUS_DONE'),
          waiting: statusShort === 'WAITING',
          startedAt: createdAtMs,
        },
        focusText: '',
        checklist: null,
      };

      entries.push({
        id: `cli:${parentConversationId}:${absIdx}`,
        kind: 'cli-agent',
        cliTool: detected.cliTool,
        cliLabel: detected.cliLabel,
        model: detected.model,
        workdir: String(detected.workdir || runCommandVal.cwd || genericVal.args?.Cwd || '').trim(),
        exitCode,
        taskId,
        stepIndex: absIdx,
        role,
        title: role,
        typeName: detected.cliLabel,
        parentConversationId,
        parentTitle,
        rootConversationId: parentConversationId,
        isCurrentConversation,
        state,
        stepCount: 1,
        liveStepCount: 1,
        createdAtMs,
        updatedAtMs,
        progress,
        _taskLogPath: logPath,
        _commandLine: commandLine,
        _promptText: detected.promptText || '',
        _outputText: outputText,
      });
    }
    return entries;
  }

  function isCliBackgroundPlaceholderText(text) {
    return /running\s+as\s+a\s+background\s+task/i.test(String(text || ''));
  }

  function cleanCliAgentOutputBody(text) {
    const lines = stripAnsi(text).split('\n');
    const kept = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const trimmed = line.trim();
      if (/^Duration\s*:/i.test(trimmed)) continue;
      if (/^Command exited with code\b/i.test(trimmed)) continue;
      const commandOutput = /^Command output\s*:\s*(.*)$/i.exec(trimmed);
      if (commandOutput) {
        if (commandOutput[1]) kept.push(commandOutput[1]);
        continue;
      }
      if (/Tool is running as a background task/i.test(trimmed)) continue;
      if (/(?:started|running)\s+in\s+the\s+background/i.test(trimmed)) continue;
      if (/^Task id\s*[:=]?\s*["']?[^\s"']*\/task-\d+/i.test(trimmed)) continue;
      if (/^Output is (?:being )?(?:written|saved)/i.test(trimmed)) continue;
      if (/^You (?:will be|can) notified/i.test(trimmed)) continue;
      if (/^Task logs are available at\s*:/i.test(trimmed)) continue;
      if (/^Log output\s*:\s*$/i.test(trimmed)) continue;
      if (/^Log\s*:\s*file:\/\//i.test(trimmed)) continue;
      kept.push(line);
    }
    return kept.join('\n').replace(/^\n+|\n+$/g, '').trim();
  }

  function buildCliAgentTimeline(entry, { liveLogText = '' } = {}) {
    const item = entry && typeof entry === 'object' ? entry : {};
    const cliLabel = String(item.cliLabel || item.cliTool || '').trim();
    const model = String(item.model || '').trim();
    const workdir = String(item.workdir || '').trim();
    const state = String(item.state || '').trim();
    const rawStepIndex = Number(item.stepIndex);
    const stepIndex = Number.isFinite(rawStepIndex) ? rawStepIndex : 0;
    const taskPrompt = String(item._promptText || item._commandLine || '');
    const rawOutput = typeof item._outputText === 'string' ? item._outputText : '';
    const live = typeof liveLogText === 'string' ? liveLogText : '';
    const outputIsEmptyOrPlaceholder =
      !rawOutput.trim() || isCliBackgroundPlaceholderText(rawOutput);
    const chosenOutput =
      live.trim() && (state === 'running' || outputIsEmptyOrPlaceholder) ? live : rawOutput;
    const cleanOutput = stripAnsi(chosenOutput).trim();
    const outputBody = cleanCliAgentOutputBody(chosenOutput);
    const status =
      state === 'running' ? 'running' : (state === 'error' || state === 'cancelled' ? 'error' : 'done');
    const title = cliLabel ? `${cliLabel}${model ? ' · ' + model : ''}` : (model || 'CLI');
    const argsLines = [];
    if (cliLabel) argsLines.push(`CLI: ${cliLabel}`);
    if (model) argsLines.push(`Model: ${model}`);
    if (workdir) argsLines.push(`CWD: ${workdir}`);
    if (item.exitCode != null && item.exitCode !== '') argsLines.push(`Exit code: ${item.exitCode}`);
    const argsText = argsLines.join('\n');
    const detail = workdir ? extractShortBaseName(workdir) : '';
    const outputText =
      cleanOutput.length > CLI_AGENT_MAX_OUTPUT_CHARS
        ? cleanOutput.slice(0, CLI_AGENT_MAX_OUTPUT_CHARS)
        : cleanOutput;
    const createdAtMs = Number(item.createdAtMs) || 0;
    const updatedAtMs = Number(item.updatedAtMs) || createdAtMs;
    const items = [];
    if (taskPrompt) {
      items.push({
        kind: 'task',
        id: `step-${stepIndex}-task`,
        stepIndex,
        text: taskPrompt,
        createdAtMs,
      });
    }
    items.push({
      kind: 'tool',
      id: `step-${stepIndex}-tool`,
      stepIndex,
      toolName: 'run_command',
      activityKind: 'running_command',
      title,
      detail: detail ? title + ' · ' + detail : title,
      status,
      argsText,
      argsPreview: argsText,
      outputText,
      outputPreview: outputText,
      createdAtMs,
    });
    if (outputBody) {
      items.push({
        kind: 'response',
        id: `step-${stepIndex}-response`,
        stepIndex,
        text: outputBody,
        active: state === 'running',
        createdAtMs: updatedAtMs,
      });
    }
    const progress = item.progress && typeof item.progress === 'object'
      ? item.progress
      : {
          activity: {
            kind: 'running_command',
            detail: item.role ? String(item.role) : title,
            toolName: 'run_command',
            status: state === 'running' ? 'CORTEX_STEP_STATUS_RUNNING' : 'CORTEX_STEP_STATUS_DONE',
            waiting: false,
            startedAt: createdAtMs,
          },
          focusText: '',
          checklist: null,
        };
    return {
      taskPrompt,
      items,
      progress,
      totalSteps: 1,
    };
  }

  function isActiveState(state) {
    return state === 'running' || state === 'cancelling';
  }

  function createPausedChecker(pausedIds) {
    if (!pausedIds) return () => false;
    if (typeof pausedIds.has === 'function') return (id) => pausedIds.has(id);
    if (Array.isArray(pausedIds)) {
      const set = new Set(pausedIds);
      return (id) => set.has(id);
    }
    if (typeof pausedIds === 'object' && typeof pausedIds[Symbol.iterator] === 'function') {
      const set = new Set(pausedIds);
      return (id) => set.has(id);
    }
    return () => false;
  }

  function cloneSeenFinishedIds(prev) {
    if (!prev) return new Set();
    if (prev instanceof Set) return new Set(prev);
    if (Array.isArray(prev)) return new Set(prev);
    if (typeof prev === 'object' && typeof prev[Symbol.iterator] === 'function') {
      try {
        return new Set(prev);
      } catch {
        return new Set();
      }
    }
    return new Set();
  }

  function cloneCardRecord(card) {
    return {
      pinned: false,
      dismissed: false,
      expanded: false,
      progress: null,
      progressVersion: 0,
      startedAtMs: null,
      completedAt: null,
      ...card,
    };
  }

  function clonePrevCards(prevCards) {
    const cards = new Map();
    if (!prevCards) return cards;
    if (prevCards instanceof Map) {
      for (const [id, card] of prevCards) {
        if (!id || !card || typeof card !== 'object') continue;
        cards.set(String(id), cloneCardRecord(card));
      }
      return cards;
    }
    if (typeof prevCards === 'object') {
      for (const id of Object.keys(prevCards)) {
        const card = prevCards[id];
        if (!id || !card || typeof card !== 'object') continue;
        cards.set(String(id), cloneCardRecord(card));
      }
    }
    return cards;
  }

  function buildCard(entry, now) {
    return {
      ...entry,
      pinned: false,
      dismissed: false,
      expanded: false,
      progress: null,
      progressVersion: 0,
      startedAtMs: entry.createdAtMs || now,
      completedAt: isActiveState(entry.state) ? null : now,
    };
  }

  function mergeCard(existing, entry, now) {
    const prevActive = isActiveState(existing.state);
    const nextActive = isActiveState(entry.state);
    const wasDismissed = Boolean(existing.dismissed);
    const card = {
      pinned: false,
      dismissed: false,
      expanded: false,
      progress: null,
      progressVersion: 0,
      startedAtMs: null,
      completedAt: null,
      ...existing,
      ...entry,
    };
    card.pinned = Boolean(existing.pinned);
    card.expanded = Boolean(existing.expanded);
    card.progress = existing.progress !== undefined ? existing.progress : null;
    card.progressVersion = existing.progressVersion !== undefined ? existing.progressVersion : 0;
    card.dismissed = wasDismissed && !(!prevActive && nextActive);
    card.startedAtMs = existing.startedAtMs != null
      ? existing.startedAtMs
      : (entry.createdAtMs || now);
    if (nextActive) {
      card.completedAt = null;
    } else if (existing.completedAt != null) {
      card.completedAt = existing.completedAt;
    } else {
      card.completedAt = now;
    }
    return card;
  }

  function compareCards(a, b) {
    const activeA = isActiveState(a.state);
    const activeB = isActiveState(b.state);
    if (activeA !== activeB) return activeA ? -1 : 1;
    const currentA = Boolean(a.isCurrentConversation);
    const currentB = Boolean(b.isCurrentConversation);
    if (currentA !== currentB) return currentA ? -1 : 1;
    if (activeA) {
      const diff = (Number(b.createdAtMs) || 0) - (Number(a.createdAtMs) || 0);
      if (diff) return diff;
    } else {
      const diff = (Number(b.completedAt) || 0) - (Number(a.completedAt) || 0);
      if (diff) return diff;
    }
    return String(a.id || '').localeCompare(String(b.id || ''));
  }

  function reconcileSubagentCards(prevState, allSummaries, opts) {
    const options = opts && typeof opts === 'object' ? opts : {};
    const now = Number.isFinite(options.now) ? options.now : Date.now();
    const activeConversationId = String(options.activeConversationId || '').trim();
    const definedLinger = options.lingerMs != null ? Number(options.lingerMs) : DEFAULT_LINGER_MS;
    const lingerMs = Number.isFinite(definedLinger) && definedLinger >= 0 ? definedLinger : DEFAULT_LINGER_MS;
    const definedMax = options.maxVisible != null ? Number(options.maxVisible) : DEFAULT_MAX_VISIBLE;
    const maxVisible = Number.isFinite(definedMax) && definedMax >= 0
      ? Math.floor(definedMax)
      : DEFAULT_MAX_VISIBLE;
    const paused = createPausedChecker(options.pausedIds);
    const isInitializing = !prevState || !prevState.initialized;

    const nextSeen = cloneSeenFinishedIds(prevState?.seenFinishedIds);
    const nextCards = isInitializing ? new Map() : clonePrevCards(prevState?.cards);
    const sideQuestionIds = collectSideQuestionIds(allSummaries);

    forEachSummary(allSummaries, (id, rawSummary) => {
      const summary = unwrapSummary(rawSummary);
      if (!isSubagentSummary(id, summary, sideQuestionIds)) return;
      const entry = normalizeSubagentEntry(id, rawSummary, allSummaries, activeConversationId);
      const active = isActiveState(entry.state);

      if (isInitializing) {
        if (active) {
          nextCards.set(entry.id, buildCard(entry, now));
        } else {
          nextSeen.add(entry.id);
        }
        return;
      }

      const existing = nextCards.get(entry.id);
      if (existing) {
        nextCards.set(entry.id, mergeCard(existing, entry, now));
        return;
      }
      if (active || !nextSeen.has(entry.id)) {
        if (active) nextSeen.delete(entry.id);
        nextCards.set(entry.id, buildCard(entry, now));
      }
    });

    if (!isInitializing) {
      for (const [id, card] of nextCards) {
        if (isActiveState(card.state)) continue;
        if (card.pinned) continue;
        if (paused(id)) continue;
        if (card.completedAt == null) continue;
        if (now - card.completedAt >= lingerMs) {
          nextCards.delete(id);
          nextSeen.add(id);
        }
      }
    }

    const visible = [];
    for (const card of nextCards.values()) {
      if (card.dismissed) continue;
      visible.push(card);
    }
    visible.sort(compareCards);

    let nextExpireInMs = null;
    for (const [id, card] of nextCards) {
      if (isActiveState(card.state)) continue;
      if (card.pinned) continue;
      if (paused(id)) continue;
      if (card.completedAt == null) continue;
      const remaining = Math.max(0, card.completedAt + lingerMs - now);
      if (nextExpireInMs == null || remaining < nextExpireInMs) nextExpireInMs = remaining;
    }

    return {
      state: {
        initialized: true,
        seenFinishedIds: nextSeen,
        cards: nextCards,
      },
      visibleCards: visible.slice(0, maxVisible),
      totalVisible: visible.length,
      hiddenCount: Math.max(0, visible.length - maxVisible),
      nextExpireInMs,
    };
  }

  function formatElapsedCompact(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value <= 0) return '0s';
    const totalSec = Math.floor(value / 1000);
    if (totalSec < 60) return `${totalSec}s`;
    const hours = Math.floor(totalSec / 3600);
    const minutes = Math.floor((totalSec % 3600) / 60);
    const seconds = totalSec % 60;
    if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }

  const SUBAGENT_CARDS_COPY = {
    'zh-CN': {
      title: '子代理',
      subagentLabel: '子代理',
      swarmLabel: 'Swarm',
      states: { running: '运行中', cancelling: '停止中', done: '已完成', stopped: '已停止', error: '出错' },
      activity: {
        thinking: '思考中',
        responding: '回复中',
        reading_file: '读取文件',
        editing_file: '编辑文件',
        running_command: '运行命令',
        waiting_command: '等待命令',
        searching: '搜索中',
        web_search: '网页搜索',
        subagent: '调用子代理',
        mcp_tool: '调用 MCP 工具',
        waiting: '等待中',
        tool: '调用工具',
        running: '运行中',
      },
      pin: '钉住',
      unpin: '取消钉住',
      pinned: '已钉住',
      dismiss: '关闭',
      expand: '展开',
      collapse: '收起',
      currentConversation: '当前会话',
      backgroundConversation: '后台会话',
      parentLabel: '父会话',
      parentPrefix: '来自',
      untitledParent: '未命名会话',
      progressLabel: '进度',
      detailOpen: '查看详情',
      detailClose: '关闭详情',
      detailRefresh: '刷新',
      detailLoading: '正在加载执行过程…',
      detailEmpty: '暂无可展示的执行步骤',
      detailTask: '任务指令',
      detailThinking: '思考过程',
      detailResponse: '执行回复',
      detailArgs: '参数',
      detailOutput: '输出',
      detailScrollBottom: '回到底部',
      detailParentJump: '前往所属会话',
      groupRunning: '运行中',
      groupDone: '已执行',
      groupTools: '{n} 步工具',
      groupToolsOne: '{n} 步工具',
      groupThinking: '{n} 次思考',
      groupThinkingOne: '{n} 次思考',
    },
    'zh-TW': {
      title: '子代理',
      subagentLabel: '子代理',
      swarmLabel: 'Swarm',
      states: { running: '運行中', cancelling: '停止中', done: '已完成', stopped: '已終止', error: '出錯' },
      activity: {
        thinking: '思考中',
        responding: '回覆中',
        reading_file: '讀取檔案',
        editing_file: '編輯檔案',
        running_command: '執行指令',
        waiting_command: '等待指令',
        searching: '搜尋中',
        web_search: '網頁搜尋',
        subagent: '呼叫子代理',
        mcp_tool: '呼叫 MCP 工具',
        waiting: '等待中',
        tool: '呼叫工具',
        running: '執行中',
      },
      pin: '釘住',
      unpin: '取消釘住',
      pinned: '已釘住',
      dismiss: '關閉',
      expand: '展開',
      collapse: '收合',
      currentConversation: '目前會話',
      backgroundConversation: '背景會話',
      parentLabel: '父會話',
      parentPrefix: '來自',
      untitledParent: '未命名會話',
      progressLabel: '進度',
      detailOpen: '查看詳情',
      detailClose: '關閉詳情',
      detailRefresh: '重新整理',
      detailLoading: '正在載入執行過程…',
      detailEmpty: '暫無可顯示的執行步驟',
      detailTask: '任務指令',
      detailThinking: '思考過程',
      detailResponse: '執行回覆',
      detailArgs: '參數',
      detailOutput: '輸出',
      detailScrollBottom: '回到底部',
      detailParentJump: '前往所屬會話',
      groupRunning: '運行中',
      groupDone: '已執行',
      groupTools: '{n} 步工具',
      groupToolsOne: '{n} 步工具',
      groupThinking: '{n} 次思考',
      groupThinkingOne: '{n} 次思考',
    },
    yue: {
      title: '子代理',
      subagentLabel: '子代理',
      swarmLabel: 'Swarm',
      states: { running: '運行緊', cancelling: '停緊', done: '已完成', stopped: '已停止', error: '出錯' },
      activity: {
        thinking: '諗緊',
        responding: '回緊',
        reading_file: '讀緊檔案',
        editing_file: '改緊檔案',
        running_command: '行緊指令',
        waiting_command: '等緊指令',
        searching: '搵緊',
        web_search: '上網搵',
        subagent: '叫緊子代理',
        mcp_tool: '用緊 MCP 工具',
        waiting: '等緊',
        tool: '用緊工具',
        running: '行緊',
      },
      pin: '釘住',
      unpin: '取消釘住',
      pinned: '已釘住',
      dismiss: '收埋',
      expand: '展開',
      collapse: '收起',
      currentConversation: '而家會話',
      backgroundConversation: '背景會話',
      parentLabel: '父會話',
      parentPrefix: '來自',
      untitledParent: '未命名會話',
      progressLabel: '進度',
      detailOpen: '睇詳情',
      detailClose: '收埋詳情',
      detailRefresh: '重新整理',
      detailLoading: '載入緊執行過程…',
      detailEmpty: '暫時未有可展示嘅執行步驟',
      detailTask: '任務指令',
      detailThinking: '思考過程',
      detailResponse: '執行回覆',
      detailArgs: '參數',
      detailOutput: '輸出',
      detailScrollBottom: '返到底部',
      detailParentJump: '去所屬會話',
      groupRunning: '運行緊',
      groupDone: '已執行',
      groupTools: '{n} 步工具',
      groupToolsOne: '{n} 步工具',
      groupThinking: '{n} 次思考',
      groupThinkingOne: '{n} 次思考',
    },
    en: {
      title: 'Subagents',
      subagentLabel: 'Subagent',
      swarmLabel: 'Swarm',
      states: { running: 'Running', cancelling: 'Stopping', done: 'Done', stopped: 'Stopped', error: 'Error' },
      activity: {
        thinking: 'Thinking',
        responding: 'Responding',
        reading_file: 'Reading file',
        editing_file: 'Editing file',
        running_command: 'Running command',
        waiting_command: 'Waiting on command',
        searching: 'Searching',
        web_search: 'Web search',
        subagent: 'Calling subagent',
        mcp_tool: 'Calling MCP tool',
        waiting: 'Waiting',
        tool: 'Calling tool',
        running: 'Running',
      },
      pin: 'Pin',
      unpin: 'Unpin',
      pinned: 'Pinned',
      dismiss: 'Dismiss',
      expand: 'Expand',
      collapse: 'Collapse',
      currentConversation: 'Current chat',
      backgroundConversation: 'Background chat',
      parentLabel: 'Parent chat',
      parentPrefix: 'from',
      untitledParent: 'Untitled chat',
      progressLabel: 'Progress',
      detailOpen: 'View details',
      detailClose: 'Close',
      detailRefresh: 'Refresh',
      detailLoading: 'Loading execution details…',
      detailEmpty: 'No execution steps yet',
      detailTask: 'Task prompt',
      detailThinking: 'Thinking',
      detailResponse: 'Response',
      detailArgs: 'Arguments',
      detailOutput: 'Output',
      detailScrollBottom: 'Jump to latest',
      detailParentJump: 'Open parent chat',
      groupRunning: 'Running',
      groupDone: 'Ran',
      groupTools: '{n} tool steps',
      groupToolsOne: '{n} tool step',
      groupThinking: '{n} thoughts',
      groupThinkingOne: '{n} thought',
    },
    ja: {
      title: 'サブエージェント',
      subagentLabel: 'サブエージェント',
      swarmLabel: 'Swarm',
      states: { running: '実行中', cancelling: '停止中', done: '完了', stopped: '停止', error: 'エラー' },
      activity: {
        thinking: '思考中',
        responding: '応答中',
        reading_file: 'ファイル読込',
        editing_file: 'ファイル編集',
        running_command: 'コマンド実行',
        waiting_command: 'コマンド待機',
        searching: '検索中',
        web_search: 'Web 検索',
        subagent: 'サブエージェント呼出',
        mcp_tool: 'MCP ツール呼出',
        waiting: '待機中',
        tool: 'ツール呼出',
        running: '実行中',
      },
      pin: 'ピン留め',
      unpin: 'ピン解除',
      pinned: 'ピン留め済み',
      dismiss: '閉じる',
      expand: '展開',
      collapse: '折りたたむ',
      currentConversation: '現在の会話',
      backgroundConversation: 'バックグラウンド会話',
      parentLabel: '親の会話',
      parentPrefix: '親',
      untitledParent: '無題の会話',
      progressLabel: '進捗',
      detailOpen: '詳細を表示',
      detailClose: '詳細を閉じる',
      detailRefresh: '更新',
      detailLoading: '実行プロセスを読み込み中…',
      detailEmpty: '表示できる実行ステップはありません',
      detailTask: 'タスク指示',
      detailThinking: '思考プロセス',
      detailResponse: '応答',
      detailArgs: '引数',
      detailOutput: '出力',
      detailScrollBottom: '最下部へ移動',
      detailParentJump: '親の会話を開く',
      groupRunning: '実行中',
      groupDone: '実行済み',
      groupTools: 'ツール {n} 件',
      groupToolsOne: 'ツール {n} 件',
      groupThinking: '思考 {n} 回',
      groupThinkingOne: '思考 {n} 回',
    },
  };

  function getSubagentCardsCopy(lang) {
    const base = Object.prototype.hasOwnProperty.call(SUBAGENT_CARDS_COPY, lang)
      ? SUBAGENT_CARDS_COPY[lang]
      : SUBAGENT_CARDS_COPY['zh-CN'];
    return {
      ...base,
      states: { ...base.states },
      activity: { ...base.activity },
    };
  }

  return {
    DEFAULT_LINGER_MS,
    DEFAULT_MAX_VISIBLE,
    parseTimestampMs,
    collectSideQuestionIds,
    isInternalHelperSummary,
    isSubagentSummary,
    normalizeSubagentEntry,
    extractSubagentProgressFromSteps,
    extractSubagentTimelineFromSteps,
    mergeSubagentProgress,
    reconcileSubagentCards,
    formatElapsedCompact,
    getSubagentCardsCopy,
    stripAnsi,
    parseCliAgentId,
    detectCliAgentCommand,
    extractCliAgentsFromSteps,
    buildCliAgentTimeline,
  };
});
