/**
 * Pure Cursor ACP mode and model pickers.
 *
 * Parses the modes and configOptions a `cursor-agent acp` session advertises
 * and validates a later `session/set_mode` or `session/set_config_option`.
 * It does not spawn the CLI and it never reads account identity.
 */

import type { AcpConfigOption, AcpConfigOptionChoice } from './acp-types';

export const CURSOR_MODE_IDS = ['agent', 'plan', 'ask'] as const;
export type CursorModeId = (typeof CURSOR_MODE_IDS)[number];

const MODEL_MAX = 120;
const LABEL_MAX = 80;
const OPTION_LIMIT = 16;
const CHOICE_LIMIT = 32;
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
  readonly params: { readonly sessionId: string; readonly modeId: CursorModeId };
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

/** Bracketed Cursor slugs such as `default[]` and `composer-2.5[fast=true]`. */
export function cursorModelIdOk(value: string): boolean {
  if (value.length === 0 || value.length > MODEL_MAX) return false;
  if (value.startsWith('-') || value.includes('--')) return false;
  return /^[A-Za-z0-9._\-[\],=]+$/.test(value);
}

export function cursorModeIdOk(value: string): value is CursorModeId {
  return (CURSOR_MODE_IDS as readonly string[]).includes(value);
}

function sessionIdOk(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= SESSION_ID_MAX &&
    !value.includes('--') &&
    !/[\u0000-\u001f\u007f\s]/.test(value)
  );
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

/**
 * Read advertised Cursor modes and config options from a `session/new` result
 * or a JSON-RPC envelope whose `result` is that object.
 */
export function parseCursorSessionOptions(created: unknown): CursorAdvertisedSession {
  const session = unwrapSession(created);
  const modeState = modesFromSession(session);
  const modelChoices = modelsFromSession(session);
  const modelRaw = configOptionRaw(session, 'model');
  const modeRaw = configOptionRaw(session, 'mode');
  const modeChoices =
    modeRaw !== undefined ? choiceList(modeRaw.options, cursorModeIdOk) : modeState.modes;
  const currentModeId = currentValue(modeRaw, cursorModeIdOk) ?? modeState.currentModeId;
  const currentModelId =
    currentValue(modelRaw, cursorModelIdOk) ??
    (record(session.models) &&
    typeof session.models.currentModelId === 'string' &&
    cursorModelIdOk(session.models.currentModelId)
      ? session.models.currentModelId
      : null);

  const configOptions: AcpConfigOption[] = [];
  if (modeChoices.length > 0 || currentModeId) {
    configOptions.push({
      id: 'mode',
      label: clipLabel(modeRaw?.name, 'Mode'),
      category: 'mode',
      type: 'select',
      ...(currentModeId ? { currentValue: currentModeId } : {}),
      options: modeChoices,
    });
  }
  if (modelChoices.length > 0 || currentModelId) {
    configOptions.push({
      id: 'model',
      label: clipLabel(modelRaw?.name, 'Model'),
      category: 'model',
      type: 'select',
      ...(currentModelId ? { currentValue: currentModelId } : {}),
      options: modelChoices,
    });
  }
  return {
    currentModeId,
    modes: modeChoices,
    currentModelId,
    models: modelChoices,
    configOptions: configOptions.slice(0, OPTION_LIMIT),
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
