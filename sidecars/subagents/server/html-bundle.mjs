import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const SUBAGENTS_TEMPLATE_PATH = 'ui/index.template.html';
export const SUBAGENTS_STYLE_PARTS = Object.freeze(['ui/subagents.css']);
export const SUBAGENTS_SCRIPT_PARTS = Object.freeze(['ui/subagents.js']);
export const SUBAGENTS_CORE_PATH = '../../src/subagent-cards-core.js';

const PALETTE_PLACEHOLDER = 'data-initial-palette="host"';
const STYLE_PLACEHOLDER = '/* __SUBAGENTS_STYLES__ */';
const CORE_PLACEHOLDER = '/* __SUBAGENTS_CORE__ */';
const SCRIPT_PLACEHOLDER = '/* __SUBAGENTS_SCRIPTS__ */';
const ALLOWED_PALETTES = new Set(['claude', 'claude-dark', 'obsidian', 'obsidian-dark']);

const subagentsDir = new URL('../', import.meta.url);

function resolveBaseUrl(baseDir = subagentsDir) {
  if (baseDir instanceof URL) return baseDir;
  const raw = String(baseDir || '');
  if (!raw) return subagentsDir;
  const withSlash = /[\\/]$/.test(raw) ? raw : `${raw}/`;
  return pathToFileURL(withSlash);
}

function readPart(relPath, baseUrl = subagentsDir) {
  return readFileSync(new URL(relPath, baseUrl), 'utf8');
}

function findSingleLiteral(text, literal, label) {
  const first = text.indexOf(literal);
  if (first < 0) {
    throw new Error(`Missing required ${label} placeholder in subagents HTML`);
  }
  if (text.indexOf(literal, first + literal.length) >= 0) {
    throw new Error(`Expected exactly one ${label} placeholder in subagents HTML`);
  }
  return first;
}

export function isSubagentsDevReloadEnabled(env = process.env) {
  return String(env?.AGY_STUDIO_DEV_RELOAD || '').trim() === '1';
}

export function assembleSubagentsHtml(template, stylesText, coreText, scriptsText) {
  const slots = [
    { placeholder: STYLE_PLACEHOLDER, label: '__SUBAGENTS_STYLES__', value: stylesText },
    { placeholder: CORE_PLACEHOLDER, label: '__SUBAGENTS_CORE__', value: coreText },
    { placeholder: SCRIPT_PLACEHOLDER, label: '__SUBAGENTS_SCRIPTS__', value: scriptsText },
  ]
    .map((slot) => ({
      index: findSingleLiteral(template, slot.placeholder, slot.label),
      length: slot.placeholder.length,
      value: slot.value,
    }))
    .sort((a, b) => a.index - b.index);

  let out = '';
  let cursor = 0;
  for (const slot of slots) {
    out += template.slice(cursor, slot.index) + slot.value;
    cursor = slot.index + slot.length;
  }
  return out + template.slice(cursor);
}

export function renderSubagentsHtmlPalette(baseHtml, palette, followSystem = false) {
  // Only expose a known palette and a boolean in public HTML.
  const initial = ALLOWED_PALETTES.has(palette) ? palette : 'host';
  const follow = initial !== 'host' && followSystem === true ? ' data-initial-follow-system="1"' : '';
  const idx = findSingleLiteral(baseHtml, PALETTE_PLACEHOLDER, 'data-initial-palette');
  const replacement = `data-initial-palette="${initial}"${follow}`;
  return baseHtml.slice(0, idx) + replacement + baseHtml.slice(idx + PALETTE_PLACEHOLDER.length);
}

export function buildBaseSubagentsHtml({
  baseDir = subagentsDir,
  templatePath = SUBAGENTS_TEMPLATE_PATH,
  styleParts = SUBAGENTS_STYLE_PARTS,
  scriptParts = SUBAGENTS_SCRIPT_PARTS,
  corePath = SUBAGENTS_CORE_PATH,
} = {}) {
  const baseUrl = resolveBaseUrl(baseDir);
  const template = readPart(templatePath, baseUrl);
  // Validate the palette placeholder is present once before assembly so inlined content cannot spoof it.
  findSingleLiteral(template, PALETTE_PLACEHOLDER, 'data-initial-palette');
  const stylesText = styleParts.map((rel) => readPart(rel, baseUrl)).join('\n');
  const coreText = readPart(corePath, baseUrl);
  const scriptsText = scriptParts.map((rel) => readPart(rel, baseUrl)).join('\n');
  const assembled = assembleSubagentsHtml(template, stylesText, coreText, scriptsText);
  // Re-verify single palette placeholder on assembled output.
  findSingleLiteral(assembled, PALETTE_PLACEHOLDER, 'data-initial-palette');
  for (const placeholder of [STYLE_PLACEHOLDER, CORE_PLACEHOLDER, SCRIPT_PLACEHOLDER]) {
    if (assembled.includes(placeholder)) {
      throw new Error(`Unresolved placeholder ${placeholder} in subagents HTML`);
    }
  }
  return assembled;
}

export function createSubagentsHtmlSnapshot({
  baseDir = subagentsDir,
  devReload = isSubagentsDevReloadEnabled(),
  templatePath = SUBAGENTS_TEMPLATE_PATH,
  styleParts = SUBAGENTS_STYLE_PARTS,
  scriptParts = SUBAGENTS_SCRIPT_PARTS,
  corePath = SUBAGENTS_CORE_PATH,
} = {}) {
  const baseUrl = resolveBaseUrl(baseDir);
  const buildOpts = { baseDir: baseUrl, templatePath, styleParts, scriptParts, corePath };
  // Build base HTML eagerly at startup (never lazily on first request).
  let currentBaseHtml = buildBaseSubagentsHtml(buildOpts);

  function render(palette, followSystem = false) {
    if (devReload) {
      try {
        currentBaseHtml = buildBaseSubagentsHtml(buildOpts);
      } catch {
        // Keep last known good snapshot if a dev edit is mid-save.
      }
    }
    return renderSubagentsHtmlPalette(currentBaseHtml, palette, followSystem);
  }

  function refreshCandidate() {
    try {
      const candidate = buildBaseSubagentsHtml(buildOpts);
      // Verify candidate renders cleanly for whitelisted palette before atomic swap.
      renderSubagentsHtmlPalette(candidate, 'claude', false);
      currentBaseHtml = candidate;
      return { ok: true, swapped: true };
    } catch (err) {
      return { ok: false, swapped: false, error: err?.message || String(err) };
    }
  }

  return {
    isDevReload: Boolean(devReload),
    render,
    refreshCandidate,
    getBaseHtml: () => currentBaseHtml,
  };
}

export function readSubagentsHtml(palette, followSystem = false) {
  return renderSubagentsHtmlPalette(buildBaseSubagentsHtml(), palette, followSystem);
}
