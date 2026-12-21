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
      const toolCall = getStepToolCall(steps[i]);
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

  function normalizeActivityStatus(step) {
    const raw = step && typeof step === 'object' ? step.status : undefined;
    if (typeof raw === 'number') {
      if (raw === 1) return 'CORTEX_STEP_STATUS_PENDING';
      if (raw === 2) return 'CORTEX_STEP_STATUS_RUNNING';
      if (raw === 3) return 'CORTEX_STEP_STATUS_DONE';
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
        if (getStepType(step) === 'CORTEX_STEP_TYPE_USER_INPUT') break;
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
        if (getStepType(step) === 'CORTEX_STEP_TYPE_USER_INPUT') return false;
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
    reconcileSubagentCards,
    formatElapsedCompact,
    getSubagentCardsCopy,
  };
});
