// Aux Pane Sidecar UI server for the subagents panel (agy-claude-studio).
// Uses sidecar_sdk and cleans up cleanly via the host /healthz watchdog when Antigravity exits.
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cdp, lifecycle } from '../studio/server/shared.mjs';
import {
  getSubagentsListApi,
  getSubagentTimelineApi,
  focusParentConversationInHost,
  readSafeTaskLogTail,
} from './server/subagents-api.mjs';
import {
  buildBaseSubagentsHtml,
  renderSubagentsHtmlPalette,
  createSubagentsHtmlSnapshot,
  SUBAGENTS_STYLE_PARTS,
  SUBAGENTS_SCRIPT_PARTS,
} from './server/html-bundle.mjs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  'Referrer-Policy': 'no-referrer',
};
const SIDECAR_LOG_MAX_BYTES = 256 * 1024;

function resolveSidecarLogFile() {
  try {
    const explicit = String(process.env.AGY_CLAUDE_STUDIO_PLUGIN_DATA || '').trim();
    const dir = explicit || (typeof cdp.resolvePluginDataDir === 'function' ? cdp.resolvePluginDataDir(process.env) : '') || '';
    if (!dir) return '';
    return join(dir, 'subagents.log');
  } catch {
    return '';
  }
}

function logSidecarError(scope, err) {
  try {
    const logFile = resolveSidecarLogFile();
    if (!logFile) return;
    const timestamp = new Date().toISOString();
    const message = err && typeof err === 'object' ? (err.message || String(err)) : String(err);
    const line = `[${timestamp}] [${scope || 'sidecar'}] ${message}\n`;
    try {
      mkdirSync(dirname(logFile), { recursive: true });
    } catch {}
    const incomingBytes = Buffer.byteLength(line, 'utf8');
    let existingSize = 0;
    try {
      existingSize = Number(statSync(logFile).size) || 0;
    } catch {}
    if (existingSize + incomingBytes > SIDECAR_LOG_MAX_BYTES) {
      let tail = '';
      if (existingSize > 0) {
        try {
          const existing = readFileSync(logFile);
          const keep = Math.max(0, SIDECAR_LOG_MAX_BYTES - incomingBytes);
          const slice = existing.length > keep ? existing.subarray(existing.length - keep) : existing;
          tail = slice.toString('utf8');
        } catch {
          tail = '';
        }
      }
      writeFileSync(logFile, tail + line, 'utf8');
      return;
    }
    appendFileSync(logFile, line, 'utf8');
  } catch {
    // error logging must never break the sidecar
  }
}

function wrapSidecarApi(scope, handler) {
  return async (data) => {
    try {
      return await handler(data);
    } catch (err) {
      logSidecarError(scope, err);
      return { ok: false, error: err?.message || String(err) };
    }
  };
}

function defaultReadConfig() {
  return cdp.readConfig();
}

function registerSubagentsPage(
  app,
  ResponseClass = globalThis.Response,
  {
    htmlSnapshot = createSubagentsHtmlSnapshot(),
    readConfigFn = defaultReadConfig,
  } = {}
) {
  app.page('/', () => {
    try {
      let palette = 'host';
      let paletteFollowSystem = false;
      try {
        const cfg = readConfigFn() || {};
        palette = cfg.palette || 'host';
        paletteFollowSystem = cfg.paletteFollowSystem === true;
      } catch {
        palette = 'host';
        paletteFollowSystem = false;
      }
      return new ResponseClass(htmlSnapshot.render(palette, paletteFollowSystem), {
        status: 200,
        contentType: 'text/html; charset=utf-8',
        headers: NO_STORE_HEADERS,
      });
    } catch (err) {
      logSidecarError('GET /', err);
      return new ResponseClass(JSON.stringify({ ok: false, error: err?.message || String(err) }), {
        status: 500,
        contentType: 'application/json; charset=utf-8',
        headers: NO_STORE_HEADERS,
      });
    }
  });
}

function registerSubagentsApis(app, ResponseClass = globalThis.Response, options = {}) {
  const env = options.env || process.env;
  const fetchFn = options.fetchFn || (typeof fetch === 'function' ? fetch : null);
  const readConfigFn = options.readConfigFn || defaultReadConfig;
  const cdpClient = options.cdpClient || cdp;
  // The host SDK passes only data to callbacks and skips its UI-token check on GET.
  const api = (route, handler) => app.api(route, handler, 'POST');

  api('/api/subagents/list', wrapSidecarApi('/api/subagents/list', async (data) =>
    getSubagentsListApi({
      env,
      fetchFn,
      activeConversationId: String(data?.activeConversationId || '').trim(),
      fresh: Boolean(data?.fresh),
      maxItems: data?.maxItems,
      readConfigFn,
    })
  ));
  api('/api/subagents/timeline', wrapSidecarApi('/api/subagents/timeline', async (data) =>
    getSubagentTimelineApi({
      env,
      fetchFn,
      cascadeId: String(data?.cascadeId || '').trim(),
      activeConversationId: String(data?.activeConversationId || '').trim(),
      fresh: Boolean(data?.fresh),
      readConfigFn,
    })
  ));
  api('/api/subagents/focus-parent', wrapSidecarApi('/api/subagents/focus-parent', async (data) =>
    focusParentConversationInHost({
      conversationId: String(data?.conversationId || '').trim(),
      parentTitle: String(data?.parentTitle || '').trim(),
      cdpClient,
    })
  ));
  return { ResponseClass };
}

async function startSubagentsSidecar() {
  if (!process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN?.trim()) {
    throw new Error('Missing Antigravity sidecar UI token');
  }
  // Module-relative assets and absolute state paths have been resolved by now.
  // Do not change the cwd (or the proxy environment) just by importing this API.
  cdp.prepareBackgroundProcess();
  const htmlSnapshot = createSubagentsHtmlSnapshot();
  const { Response, SidecarApp } = await import('sidecar_sdk');
  const app = new SidecarApp();
  registerSubagentsPage(app, Response, { htmlSnapshot });
  registerSubagentsApis(app, Response, { readConfigFn: defaultReadConfig });

  let shuttingDown = false;
  let watchdog = null;
  let detachErrors = null;
  let logger = null;

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const forceTimer = setTimeout(() => process.exit(0), 1500);
    forceTimer.unref?.();
    try {
      watchdog?.stop();
      detachErrors?.();
      logger?.dispose();
      await app.close();
    } catch {
      // Ignore close errors
    } finally {
      clearTimeout(forceTimer);
      lifecycle.exitProcessCleanly(0, 50);
    }
  };

  logger = lifecycle.createSafeLogger({
    enableConsole: false,
    logFile: null,
    onBrokenPipe: () => {
      void shutdown();
    },
  });
  detachErrors = logger.installProcessErrorGuards({
    onFatalPipe: () => {
      void shutdown();
    },
  });

  watchdog = lifecycle.startHostWatchdog({
    lsAddress: process.env.ANTIGRAVITY_LS_ADDRESS,
    watchStdin: false,
    checkIntervalMs: 3000,
    maxLsFailures: 2,
    onShutdown: () => {
      void shutdown();
    },
  });

  await app.run();
  return app;
}

function safeRealpath(filePath) {
  if (!filePath) return '';
  try {
    return realpathSync(filePath);
  } catch {
    return resolve(filePath);
  }
}

function isSameEntryPath(a, b) {
  if (!a || !b) return false;
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

const invokedPath = process.argv[1] ? safeRealpath(process.argv[1]) : '';
const currentPath = safeRealpath(fileURLToPath(import.meta.url));
if (isSameEntryPath(invokedPath, currentPath)) {
  startSubagentsSidecar().catch((err) => {
    console.error('[agy-claude-studio subagents sidecar] failed:', err?.message || err);
    process.exit(1);
  });
}

export {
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
  SUBAGENTS_STYLE_PARTS,
  SUBAGENTS_SCRIPT_PARTS,
};
