/**
 * Pure Cursor ACP mode and model pickers.
 *
 * Parses the modes and configOptions a `cursor-agent acp` session advertises
 * and validates a later `session/set_mode` or `session/set_config_option`.
 * Option values follow the same bounds as Rust `config_option_value_ok`:
 * non-empty, at most 120 bytes, ASCII graphic, no quotes or backslashes, and
 * not a leading `--` flag. Session ids are opaque and may contain `--`.
 * It does not spawn the CLI and it never reads account identity.
 */

import type { AcpConfigOption, AcpConfigOptionChoice } from './acp-types';

const MODEL_MAX = 120;
const VALUE_MAX = 120;
const ID_MAX = 160;
const LABEL_MAX = 80;
const OPTION_LIMIT = 16;
const CHOICE_LIMIT = 64;
const SESSION_ID_MAX = 200;

export interface CursorAdvertisedSession {
  readonly currentModeId: string | null;
  readonly modes: readonly AcpConfigOptionChoice[];
  readonly currentModelId: string | null;
  readonly models: readonly AcpConfigOptionChoice[];
  readonly configOptions: readonly AcpConfigOption[];
}

export interface CursorModeSelection {
  readonly method: 'session/set_mode';
  readonly params: { readonly sessionId: string; readonly modeId: string };
}

export interface CursorModelSelection {
  readonly method: 'session/set_config_option';
  readonly params: {
    readonly sessionId: string;
    readonly configId: 'model';
    readonly value: string;
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clipLabel(value: unknown, fallback: string): string {
  const raw = typeof value === 'string' ? value : fallback;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const text = cleaned.length > 0 ? cleaned : fallback;
  return text.slice(0, LABEL_MAX);
}

/** Same acceptance rule as Rust `config_option_value_ok`. */
export function cursorOptionValueOk(value: string): boolean {
  if (value.length === 0 || value.length > VALUE_MAX || value.startsWith('--')) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x21 || code > 0x7e || value[index] === '"' || value[index] === '\\') return false;
  }
  return true;
}

/** Bracketed Cursor slugs such as `default[]` and `composer-2.5[fast=true]`. */
export function cursorModelIdOk(value: string): boolean {
  if (value.length === 0 || value.length > MODEL_MAX) return false;
  if (value.startsWith('-') || value.includes('--')) return false;
  return /^[A-Za-z0-9._\-[\],=]+$/.test(value);
}

/** Advertised mode ids use the shared option-value rule, not a fixed list. */
export function cursorModeIdOk(value: string): boolean {
  return cursorOptionValueOk(value);
}

function cursorConfigIdOk(value: string): boolean {
  return value.length > 0 && value.length <= ID_MAX && /^[A-Za-z0-9_.:-]+$/.test(value);
}

function sessionIdOk(value: string): boolean {
  return value.length > 0 && value.length <= SESSION_ID_MAX && !/[\u0000-\u001f\u007f\s]/.test(value);
}

function unwrapSession(value: unknown): Record<string, unknown> {
  if (!record(value)) return {};
  if (record(value.result)) return value.result;
  return value;
}

function choiceList(
  items: unknown,
  accept: (id: string) => boolean,
): AcpConfigOptionChoice[] {
  if (!Array.isArray(items)) return [];
  const out: AcpConfigOptionChoice[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (out.length >= CHOICE_LIMIT || !record(item)) continue;
    const id =
      typeof item.modelId === 'string'
        ? item.modelId
        : typeof item.value === 'string'
          ? item.value
          : typeof item.id === 'string'
            ? item.id
            : '';
    if (!accept(id) || seen.has(id)) continue;
    seen.add(id);
    const description = typeof item.description === 'string' ? clipLabel(item.description, '') : '';
    out.push({
      id,
      label: clipLabel(item.name ?? item.label, id),
      ...(description ? { description } : {}),
    });
  }
  return out;
}

function modesFromSession(session: Record<string, unknown>): {
  currentModeId: string | null;
  modes: AcpConfigOptionChoice[];
} {
  const modes = record(session.modes) ? session.modes : {};
  const listed = choiceList(modes.availableModes, cursorModeIdOk);
  const current =
    typeof modes.currentModeId === 'string' && cursorModeIdOk(modes.currentModeId)
      ? modes.currentModeId
      : null;
  return { currentModeId: current, modes: listed };
}

function modelsFromSession(session: Record<string, unknown>): AcpConfigOptionChoice[] {
  const models = record(session.models) ? session.models : {};
  const fromModels = choiceList(models.availableModels, cursorModelIdOk);
  if (fromModels.length > 0) return fromModels;
  const modelOption = configOptionRaw(session, 'model');
  return modelOption ? choiceList(modelOption.options, cursorModelIdOk) : [];
}

function configOptionRaw(
  session: Record<string, unknown>,
  id: string,
): Record<string, unknown> | undefined {
  if (!Array.isArray(session.configOptions)) return undefined;
  return session.configOptions.find((item) => record(item) && item.id === id) as
    | Record<string, unknown>
    | undefined;
}

function currentValue(raw: Record<string, unknown> | undefined, accept: (id: string) => boolean): string | null {
  const value = raw && typeof raw.currentValue === 'string' ? raw.currentValue : '';
  return accept(value) ? value : null;
}

function optionFromRaw(raw: Record<string, unknown>, acceptChoice: (id: string) => boolean): AcpConfigOption | null {
  const id = typeof raw.id === 'string' ? raw.id : typeof raw.configId === 'string' ? raw.configId : '';
  if (!cursorConfigIdOk(id)) return null;
  const category = typeof raw.category === 'string' && cursorConfigIdOk(raw.category) ? raw.category : id;
  const kind = typeof raw.type === 'string' && cursorConfigIdOk(raw.type) ? raw.type : 'select';
  const current = currentValue(raw, acceptChoice);
  return {
    id,
    label: clipLabel(raw.name ?? raw.label, id),
    category: category.slice(0, 40),
    type: kind.slice(0, 24),
    ...(current ? { currentValue: current } : {}),
    options: choiceList(raw.options, acceptChoice),
  };
}

/**
 * Read advertised Cursor modes and config options from a `session/new` result
 * or a JSON-RPC envelope whose `result` is that object.
 */
export function parseCursorSessionOptions(created: unknown): CursorAdvertisedSession {
  const session = unwrapSession(created);
  const modeState = modesFromSession(session);
  const modelChoices = modelsFromSession(session);
  const parsed: AcpConfigOption[] = [];
  if (Array.isArray(session.configOptions)) {
    for (const item of session.configOptions) {
      if (parsed.length >= OPTION_LIMIT || !record(item)) continue;
      const accept = item.id === 'model' || item.category === 'model' ? cursorModelIdOk : cursorOptionValueOk;
      const option = optionFromRaw(item, accept);
      if (option && !parsed.some((existing) => existing.id === option.id)) parsed.push(option);
    }
  }
  if (!parsed.some((option) => option.id === 'mode') && (modeState.modes.length > 0 || modeState.currentModeId)) {
    parsed.push({
      id: 'mode',
      label: 'Mode',
      category: 'mode',
      type: 'select',
      ...(modeState.currentModeId ? { currentValue: modeState.currentModeId } : {}),
      options: modeState.modes,
    });
  }
  const modeOption = parsed.find((option) => option.id === 'mode');
  const modelOption = parsed.find((option) => option.id === 'model');
  const currentModeId = modeOption?.currentValue ?? modeState.currentModeId;
  const currentModelId =
    modelOption?.currentValue ??
    (record(session.models) &&
    typeof session.models.currentModelId === 'string' &&
    cursorModelIdOk(session.models.currentModelId)
      ? session.models.currentModelId
      : null);
  const modes = modeOption && modeOption.options.length > 0 ? modeOption.options : modeState.modes;
  const models = modelOption && modelOption.options.length > 0 ? modelOption.options : modelChoices;
  return {
    currentModeId: currentModeId ?? null,
    modes,
    currentModelId,
    models,
    configOptions: parsed.slice(0, OPTION_LIMIT),
  };
}

export function selectCursorMode(
  sessionId: string,
  modeId: string,
  advertised: CursorAdvertisedSession,
): CursorModeSelection | null {
  if (!sessionIdOk(sessionId) || !cursorModeIdOk(modeId)) return null;
  if (!advertised.modes.some((mode) => mode.id === modeId)) return null;
  return { method: 'session/set_mode', params: { sessionId, modeId } };
}

export function selectCursorModel(
  sessionId: string,
  modelId: string,
  advertised: CursorAdvertisedSession,
): CursorModelSelection | null {
  if (!sessionIdOk(sessionId) || !cursorModelIdOk(modelId)) return null;
  if (advertised.models.length > 0 && !advertised.models.some((model) => model.id === modelId)) {
    return null;
  }
  return {
    method: 'session/set_config_option',
    params: { sessionId, configId: 'model', value: modelId },
  };
}
