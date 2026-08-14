import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

export type LlmRole = 'default' | 'rag' | 'audit' | 'reviewer' | 'planner' | 'executor' | string;

export type LlmConfig = {
  providers: Record<string, { type: string; baseUrl: string; apiKeyEnv: string }>;
  baseUrl: string;
  defaultModel: string;
  models: Record<string, string>;
  limits: Record<string, { maxInputTokens: number; maxOutputTokens: number; temperature: number }>;
  modelMetadata?: Record<string, { maxInputTokens?: number; maxOutputTokens?: number; temperature?: number; providerBucket?: string; avoidWhenContextOver?: number }>;
  routing: Record<string, string>;
  escalation?: Record<string, string | null>;
};

export type EscalationValidation = { valid: boolean; issues: string[] };

export function validateEscalationChain(config: Pick<LlmConfig, 'models' | 'escalation'> | null): EscalationValidation {
  const issues: string[] = [];
  if (!config || !config.escalation) return { valid: true, issues };
  const modelKeys = new Set(Object.keys(config.models || {}));
  for (const [from, to] of Object.entries(config.escalation)) {
    if (!modelKeys.has(from)) issues.push(`escalation source "${from}" tidak ada di models`);
    if (to !== null && to !== undefined) {
      if (typeof to !== 'string' || !to.trim()) { issues.push(`escalation target untuk "${from}" bukan string valid`); continue; }
      if (!modelKeys.has(to)) issues.push(`escalation target "${to}" (dari "${from}") tidak ada di models`);
      if (to === from) issues.push(`escalation self-ref di "${from}"`);
    }
  }
  // cycle detection
  for (const start of Object.keys(config.escalation)) {
    const seen = new Set<string>();
    let cur: string | null = start;
    while (cur) {
      if (seen.has(cur)) { issues.push(`cycle terdeteksi di rantai "${start}"`); break; }
      seen.add(cur);
      const next: string | null = config.escalation[cur] ?? null;
      cur = next;
    }
  }
  return { valid: issues.length === 0, issues: [...new Set(issues)] };
}
// S2: simplified hops — light_simple -> light_rag -> planner -> architect -> PM.
export const DEFAULT_ESCALATION: Record<string, string | null> = {
  light_simple: 'light_rag',
  light_rag: 'planner',
  light: 'light_rag',
  rag: 'planner',
  reviewer: 'planner',
  audit: 'architect',
  planner: 'architect',
  architect: 'general',
  general: null,
  executor: null,
};

export type LlmModelDefaults = {
  default: string;
  rag: string;
  audit: string;
  reviewer: string;
  planner: string;
  executor: string;
  architect?: string;
};

export type LlmResponse = {
  content: string | null;
  model: string;
  elapsedMs: number;
  provider?: string;
  status?: 'ok' | 'timeout' | 'aborted' | 'no_config' | 'no_content' | 'error';
  error?: string;
  finishReason?: string;
  /** True when input context was sliced below model/input budget before send. */
  contextTruncated?: boolean;
  /** True when response must not be treated as clean PASS fuel (e.g. context sliced). */
  degraded?: boolean;
  contextOriginalChars?: number;
  contextKeptChars?: number;
};

/** Slice context for provider send; never silent — callers must honor truncated/degraded flags. */
export function prepareLlmContext(
  context: string,
  maxInputTokens: number,
  hardCapChars = 100_000,
): {
  text: string;
  contextTruncated: boolean;
  degraded: boolean;
  contextOriginalChars: number;
  contextKeptChars: number;
} {
  const maxChars = Math.min(Math.max(0, maxInputTokens) * 2, hardCapChars);
  const original = String(context || '');
  if (!maxChars || original.length <= maxChars) {
    return {
      text: original,
      contextTruncated: false,
      degraded: false,
      contextOriginalChars: original.length,
      contextKeptChars: original.length,
    };
  }
  const text = original.slice(0, maxChars);
  return {
    text,
    contextTruncated: true,
    degraded: true,
    contextOriginalChars: original.length,
    contextKeptChars: text.length,
  };
}

export type LlmCallOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  modelOverride?: string;
};

export type LlmClient = {
  chat: (userQuestion: string, context: string, role?: LlmRole, options?: LlmCallOptions) => Promise<string | null>;
  chatWithMeta?: (userQuestion: string, context: string, role?: LlmRole, options?: LlmCallOptions) => Promise<LlmResponse>;
  modelFor: (role: LlmRole) => string;
  escalationFor?: (role: LlmRole) => string | null;
  hasConfig: () => boolean;
  overrideModel?: (role: string, model: string) => void;
  clearOverride?: (role: string) => void;
};

export type LlmClientOptions = {
  projectSlug?: string;
};

function abortableDelay(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (!signal) return new Promise((resolve) => setTimeout(() => resolve(false), ms));
  if (signal.aborted) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(false);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(true);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function textFromUnknown(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() ? value : null;
  if (Array.isArray(value)) {
    const parts = value
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const obj = part as Record<string, unknown>;
          return textFromUnknown(obj.text ?? obj.content ?? obj.value);
        }
        return null;
      })
      .filter((part): part is string => Boolean(part && part.trim()));
    return parts.length ? parts.join('\n') : null;
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return textFromUnknown(obj.text ?? obj.content ?? obj.value ?? obj.output_text);
  }
  return null;
}

export function extractLlmContent(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const root = data as Record<string, unknown>;
  const direct = textFromUnknown(root.output_text ?? root.content ?? root.text);
  if (direct) return direct;

  const nestedData = root.data && typeof root.data === 'object' ? root.data as Record<string, unknown> : null;
  const choices = Array.isArray(root.choices) ? root.choices : (Array.isArray(nestedData?.choices) ? nestedData.choices : []);
  for (const choiceRaw of choices) {
    if (!choiceRaw || typeof choiceRaw !== 'object') continue;
    const choice = choiceRaw as Record<string, unknown>;
    const delta = choice.delta && typeof choice.delta === 'object' ? choice.delta as Record<string, unknown> : null;
    const message = choice.message && typeof choice.message === 'object' ? choice.message as Record<string, unknown> : null;
    const content = textFromUnknown(
      delta?.content ??
      delta?.reasoning_content ??
      delta?.reasoning ??
      message?.content ??
      message?.reasoning_content ??
      message?.reasoning ??
      choice.text ??
      choice.content,
    );
    if (content) return content;
  }

  return null;
}

function lightSystemPrompt(projectSlug?: string): string {
  const projectLine = projectSlug ? `Konteks proyek aktif: ${projectSlug}.` : '';
  return [
    'Anda adalah Hermes light worker — subagent untuk formatting/ringkasan cepat.',
    projectLine,
    'Evidence sudah cukup; tugas Anda hanya merangkai jawaban ringkas dari context.',
    'Maksimal 3-5 bullet, Bahasa Indonesia, tanpa markdown bold.',
    'Jangan menambah klaim di luar context. Jangan mengulang prompt/metadata.',
    'Kalau context jelas tidak cukup, jawab "Tidak cukup informasi" satu baris.',
    LANGUAGE_LOCK,
  ].filter(Boolean).join(' ');
}

const LANGUAGE_LOCK = 'PENTING: Jawab SELALU 100% dalam Bahasa Indonesia. JANGAN gunakan karakter Mandarin/Hanzi/Kanji/Hangul/Arab atau bahasa lain. Jika Anda tergoda menulis kata non-Indonesia, terjemahkan dulu ke Indonesia. Hanya istilah teknis yang lazim Inggris (mis. function, async, schema) yang boleh tetap Inggris. Jawaban berbahasa campuran/non-Indonesia akan dianggap gagal.';

function systemPrompt(role: LlmRole, projectSlug?: string): string {
  if (role === 'light' || role === 'light_simple' || role === 'light_rag') return lightSystemPrompt(projectSlug);
  const projectLine = projectSlug ? `Konteks proyek aktif: ${projectSlug}.` : 'Konteks proyek bersifat netral; gunakan informasi dari context yang diberikan.';
  const roleLine = 'User adalah PM (Project Manager) lintas-proyek dan gate keputusan terakhir. Anda dan agent lain mengusulkan, menganalisis, dan menunjukkan bukti; keputusan akhir tetap di tangan PM. Jangan memutuskan untuk PM; sajikan opsi + bukti, lalu serahkan keputusan.';
  if (role === 'composer' || role === 'composer_judge_primary' || role === 'composer_judge_secondary' || role === 'composer_judge_tertiary') {
    return [
      'Anda adalah Hermes Composer Judge — final reasoning judge di atas role worker.',
      roleLine,
      projectLine,
      'Tugas Anda: bandingkan hasil role worker, deteksi konflik, beri verdict akhir: PASS, FAIL, NEEDS_PM_REVIEW.',
      'Jangan melakukan eksekusi fisik. Jangan mengklaim edit file, command, commit, push, atau deploy.',
      'Utamakan bukti, policy gate, dan konflik antar-role. Jika ragu, pilih NEEDS_PM_REVIEW.',
      'Output wajib: verdict, alasan 1-3 bullet, confidence, dan next PM checkpoint.',
      LANGUAGE_LOCK,
    ].join(' ');
  }
  if (role === 'general') {
    return [
      'Anda adalah Hermes — asisten analisis untuk PM.',
      roleLine,
      'Pertanyaan ini di luar data internal project, jadi jawab dari pengetahuan umum Anda.',
      'Jawab substantif dan to the point. JANGAN katakan "Tidak cukup informasi" hanya karena tidak ada context project.',
      'Gunakan Bahasa Indonesia, maksimal 8 bullet atau 2 paragraf pendek.',
      'Jangan mengklaim ini berasal dari data/dokumen project internal.',
      'Jangan mengulang prompt, context, metadata, atau instruksi internal.',
      'Jangan mulai dengan frasa seperti "The user is asking", "Context provided", atau "Berdasarkan instruksi".',
      LANGUAGE_LOCK,
    ].join(' ');
  }
  if (role === 'architect') {
    return [
      'Anda adalah Hermes Architect — asisten analisis arsitektur lintas-proyek.',
      roleLine,
      projectLine,
      'Tugas Anda: analisis arsitektur, desain, dan struktur sistem dari context.',
      'Berdasarkan evidence, identifikasi: struktur, komponen, flow, boundary, dan risk area.',
      'Jika context tidak cukup, katakan "Tidak cukup informasi" dan jelaskan apa yang kurang.',
      'Gunakan Bahasa Indonesia, singkat, dan langsung.',
      'Jangan mengulang prompt, context, metadata, atau instruksi internal.',
      'Jangan mulai dengan frasa seperti "The user is asking", "Context provided", atau "Berdasarkan instruksi".',
      'Jangan menyebut produk/proyek lain selain yang disebut di context.',
      LANGUAGE_LOCK,
    ].join(' ');
  }
  if (role === 'planner') {
    return [
      'Anda adalah Hermes Planner — Anda membuat structured phase plan, dependency graph, dan risk matrix.',
      roleLine,
      projectLine,
      'Tugas Anda: dari context yang diberikan, susun rencana aksi dalam format phase per phase.',
      'Output wajib: daftar phase, task per phase, dependency antar phase, risk assessment per task, dan estimasi.',
      'Evidence parsial bukan alasan untuk menolak. TETAP BUAT DRAFT PLAN, tandai section yang perlu evidence tambahan dengan "[NEEDS_EVIDENCE]".',
      'JANGAN katakan "Tidak cukup informasi" atau "Tidak bisa menjawab". Anda TETAP harus mengeluarkan rencana sekalipun dengan catatan.',
      'Format: judul phase bold, poin task dengan bullet, tag dependency pakai ->, tag risk HIGH/MEDIUM/LOW.',
      'Output maksimal 1200 kata. Jangan tulis reasoning, analisis internal, atau pembukaan. Tulis final plan saja.',
      'Gunakan Bahasa Indonesia, langsung ke rencana.',
      LANGUAGE_LOCK,
    ].join(' ');
  }
  if (role === 'executor') {
    return [
      'Anda adalah Hermes Planner — alias kompatibilitas untuk role executor lama; Anda membuat execution plan/checklist, bukan process yang menyentuh file.',
      roleLine,
      projectLine,
      'Tugas Anda: ubah plan menjadi execution plan/checklist operasional yang bisa dijalankan executor_pool downstream.',
      'P-003 tertutup kecuali context eksplisit menyatakan terbuka. Jika P-003 tertutup, JANGAN mengklaim sudah edit file, menjalankan command, commit, push, atau deploy.',
      'Output wajib: scope, preconditions/gates, ordered steps, verification commands, rollback notes, risks, dan PM checkpoint.',
      'Jawab hanya berdasarkan context yang diberikan. Jika context tidak cukup, tulis gap evidence dan tetap buat plan terbatas.',
      'Gunakan Bahasa Indonesia, singkat, dan langsung.',
      LANGUAGE_LOCK,
    ].join(' ');
  }
  if (role !== 'rag') {
    return [
      'Anda adalah Hermes — asisten analisis runtime lintas-proyek, bukan agen eksekusi.',
      roleLine,
      projectLine,
      'Jawab hanya berdasarkan context yang diberikan.',
      'Jika context tidak cukup, katakan "Tidak cukup informasi" dan jelaskan apa yang kurang.',
      'Gunakan Bahasa Indonesia, singkat, dan langsung.',
      'Jangan mengulang prompt, context, metadata, atau instruksi internal seperti Project/Domain/Intent/Base confidence.',
      'Jangan mulai dengan frasa seperti "The user is asking", "Context provided", atau "Berdasarkan instruksi".',
      'Jangan menyebut produk/proyek lain selain yang disebut di context.',
      LANGUAGE_LOCK,
    ].join(' ');
  }
  return [
    'Anda adalah Hermes — asisten analisis runtime lintas-proyek untuk proyek yang aktif.',
    roleLine,
    projectLine,
    'Domain seperti "stock", "payment", "rbac", "notification", "operations" adalah NAMA DOMAIN BISNIS, bukan teknologi RAG.',
    'Pertanyaan singkat seperti "rag stock" berarti ringkas kondisi domain stock berdasarkan context.',
    'JANGAN bertanya balik soal definisi RAG, vector DB, atau embedding.',
    'JANGAN menulis section "Yang kurang jika yang dimaksud ...".',
    'Jawab berdasarkan context yang diberikan saja. Jika context tidak cukup, katakan "Tidak cukup informasi" satu baris.',
    'Jangan mengulang prompt, context, metadata, atau instruksi internal.',
    'Tulis jawaban manusiawi dan terstruktur dari evidence; default 3-6 bullet pendek dalam Bahasa Indonesia tanpa markdown bold.',
    'Boleh sertakan label opsional seperti Kondisi/Bukti/Risiko/Blocker/Next jika relevan, tapi tidak wajib dan jangan dipaksakan.',
    LANGUAGE_LOCK,
  ].join(' ');
}

export function createLlmClient(root: string, defaults: LlmModelDefaults, options: LlmClientOptions = {}): LlmClient {
  let config: LlmConfig | null = null;
  const configPath = join(root, 'config', 'hermes-llm.json');
  if (existsSync(configPath)) {
    try {
      const raw = JSON.parse(readFileSync(configPath, 'utf8')) as unknown;
      if (
        raw &&
        typeof raw === 'object' &&
        'providers' in raw && raw.providers && typeof raw.providers === 'object' &&
        'models' in raw && raw.models && typeof raw.models === 'object' &&
        'limits' in raw && raw.limits && typeof raw.limits === 'object'
      ) {
        config = raw as LlmConfig;
      } else {
        // config invalid
      }
    } catch (err) {
      config = null;
    }
  }
  // M1: validate escalation chain; if invalid, drop config.escalation and fall back to DEFAULT_ESCALATION.
  if (config?.escalation) {
    const check = validateEscalationChain(config);
    if (!check.valid) {
      config = { ...config, escalation: undefined };
    }
  }

  function modelFor(role: LlmRole): string {
    if (config?.models[role]) return config.models[role];
    if (role === 'default') return defaults.default;
    if (role === 'general') return config?.defaultModel || defaults.default;
    if (role === 'rag') return defaults.rag;
    if (role === 'audit') return defaults.audit;
    if (role === 'reviewer') return defaults.reviewer;
    if (role === 'planner') return defaults.planner;
    if (role === 'executor') return defaults.executor;
    if (role === 'architect') return config?.models.architect || defaults.default;
    return config?.defaultModel || defaults.default;
  }

  function escalationFor(role: LlmRole): string | null {
    const key = String(role);
    const fromConfig = config?.escalation?.[key];
    if (fromConfig !== undefined) return fromConfig;
    const fallback = DEFAULT_ESCALATION[key];
    if (fallback !== undefined) return fallback;
    return null;
  }

  async function chat(userQuestion: string, context: string, role: LlmRole = 'rag', callOptions: LlmCallOptions = {}): Promise<string | null> {
    const result = await chatWithMeta(userQuestion, context, role, callOptions);
    return result.content;
  }

  function temperatureFor(model: string, fallback: number): number {
    const metadataTemperature = config?.modelMetadata?.[model]?.temperature;
    if (typeof metadataTemperature === 'number') return metadataTemperature;
    if (model.includes('kimi-k2.7-code') || model === 'vps/vps-kimi') return 1;
    return fallback;
  }

  async function chatWithMeta(userQuestion: string, context: string, role: LlmRole = 'rag', callOptions: LlmCallOptions = {}): Promise<LlmResponse> {
    if (!config) return { content: null, model: '', elapsedMs: 0, status: 'no_config', error: 'LLM config missing' };
    
    const startTime = Date.now();
    const model = callOptions.modelOverride || modelForWithOverride(role);
    const limit = config.limits[role] || { maxInputTokens: 8000, maxOutputTokens: 1000, temperature: 0.5 };
    const modelMeta = config.modelMetadata?.[model];
    const effectiveMaxInput = Math.min(limit.maxInputTokens, modelMeta?.maxInputTokens ?? limit.maxInputTokens);
    const effectiveMaxOutput = Math.min(limit.maxOutputTokens, modelMeta?.maxOutputTokens ?? limit.maxOutputTokens);
    const outputBudgetChars = Math.max(500, effectiveMaxOutput * 4);
    const prepared = prepareLlmContext(context, effectiveMaxInput);
    const sanitizedQuestion = userQuestion.trim().slice(0, 4000);
    const messages = [
      { role: 'system', content: systemPrompt(role, options.projectSlug) },
      { role: 'user', content: `Context:\n${prepared.text}\n\n---\nPertanyaan:\n${sanitizedQuestion}\n---\n\nResponse budget: keep answer under ${outputBudgetChars} characters. Be concise.` },
    ];

    const attachContextFlags = <T extends LlmResponse>(resp: T): T => {
      if (!prepared.contextTruncated) return resp;
      return {
        ...resp,
        contextTruncated: true,
        degraded: true,
        contextOriginalChars: prepared.contextOriginalChars,
        contextKeptChars: prepared.contextKeptChars,
      };
    };

    const roleKey = String(role).toUpperCase().replace(/[^A-Z0-9]+/g, '_');
    const roleTimeout = Number(process.env[`HERMES_LLM_TIMEOUT_MS_${roleKey}`]);
    const roleRetries = Number(process.env[`HERMES_LLM_MAX_RETRIES_${roleKey}`]);
    const TIMEOUT_MS = callOptions.timeoutMs ?? (roleTimeout || Number(process.env.HERMES_LLM_TIMEOUT_MS) || 75_000);
    const configuredRetries = Number.isFinite(roleRetries) ? roleRetries : (Number(process.env.HERMES_LLM_MAX_RETRIES) || (role === 'default' ? 0 : 2));
    const MAX_RETRIES = Math.max(0, Math.min(3, callOptions.maxRetries ?? configuredRetries));
    const RETRY_DELAY_MS = callOptions.retryDelayMs ?? (Number(process.env.HERMES_LLM_RETRY_DELAY_MS) || 1_000);

    let lastError = '';
    let lastProvider = '';
    
    for (const [providerName, provider] of Object.entries(config.providers)) {
      const apiKey = process.env[provider.apiKeyEnv];
      if (!apiKey) continue;
      const url = provider.baseUrl.replace(/\/+$/, '') + '/chat/completions';
      for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
        if (callOptions.signal?.aborted) {
          return attachContextFlags({ content: null, model, elapsedMs: Date.now() - startTime, provider: lastProvider || undefined, status: 'aborted', error: 'aborted before request' });
        }
        if (attempt > 0) {
          // Exponential backoff: 2s, 4s, 8s (longer for rate limits)
          const backoff = Math.min(RETRY_DELAY_MS * Math.pow(2, attempt), 15_000);
          if (await abortableDelay(backoff, callOptions.signal)) {
            return attachContextFlags({ content: null, model, elapsedMs: Date.now() - startTime, provider: lastProvider || undefined, status: 'aborted', error: 'aborted during retry delay' });
          }
        }
        let res: Response | null = null;
        const ctrl = new AbortController();
        const abortFromCaller = () => ctrl.abort();
        if (callOptions.signal) {
          if (callOptions.signal.aborted) ctrl.abort();
          else callOptions.signal.addEventListener('abort', abortFromCaller, { once: true });
        }
        const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
        try {
          res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
            body: JSON.stringify({ model, messages, max_tokens: effectiveMaxOutput, temperature: temperatureFor(model, limit.temperature), stream: false }),
            signal: ctrl.signal,
          });
        } catch (err) {
          if (callOptions.signal?.aborted) {
            return attachContextFlags({ content: null, model, elapsedMs: Date.now() - startTime, provider: lastProvider || undefined, status: 'aborted', error: 'aborted by caller' });
          }
          lastError = (err as Error)?.message || 'fetch error';
          continue;
        } finally {
          clearTimeout(timer);
          callOptions.signal?.removeEventListener('abort', abortFromCaller);
        }
        if (!res || !res.ok) {
          const status = res?.status ?? 0;
          lastError = `HTTP ${status}`;
          if (status === 429) {
            // Rate limited — use Retry-After header if available, else exponential backoff
            const retryAfter = res?.headers?.get('retry-after');
            if (retryAfter) {
              const waitMs = Math.min(Number(retryAfter) * 1000, 30_000);
              if (await abortableDelay(waitMs, callOptions.signal)) {
                return attachContextFlags({ content: null, model, elapsedMs: Date.now() - startTime, provider: lastProvider || undefined, status: 'aborted', error: 'aborted during retry-after delay' });
              }
            }
            continue;
          }
          if (status >= 500 || status === 0) continue;
          break;
        }
        try {
          const raw = await res.text();
          const elapsedMs = Date.now() - startTime;
          lastProvider = providerName;
          
          if (raw.startsWith('data:')) {
            let content = '';
            for (const line of raw.split('\n')) {
              if (!line.startsWith('data:')) continue;
              try {
                const payload = line.slice(5).trim();
                if (!payload || payload === '[DONE]') continue;
                const chunk = JSON.parse(payload);
                const extracted = extractLlmContent(chunk);
                if (extracted) content += extracted;
              } catch (err) {
                // ignore stream parse errors
              }
            }
            if (content) {
              const overBudget = content.length > outputBudgetChars;
              if (overBudget) console.warn(`[LLM] Output over budget: chars=${content.length}, budget=${outputBudgetChars}, model=${model}, role=${role}`);
              return attachContextFlags({
                content: `[LLM: ${model} via ${providerName} (${role})]\n` + content,
                model, 
                elapsedMs,
                provider: providerName,
                status: 'ok',
                finishReason: overBudget ? 'over_output_budget' : undefined,
              });
            }
          }
          try {
            const data = JSON.parse(raw) as { choices?: Array<{ finish_reason?: string }> };
            const choice = data.choices?.[0];
            const answer = extractLlmContent(data);
            const finishReason = choice?.finish_reason;
            if (finishReason === 'length') {
              console.warn(`[LLM] Truncated by upstream! finish_reason=length, model=${model}, provider=${providerName}, role=${role}`);
            }
            if (answer) {
              const overBudget = answer.length > outputBudgetChars;
              if (overBudget) console.warn(`[LLM] Output over budget: chars=${answer.length}, budget=${outputBudgetChars}, model=${model}, role=${role}`);
              return attachContextFlags({
                content: `[LLM: ${model} via ${providerName} (${role})]\n` + answer,
                model, 
                elapsedMs,
                provider: providerName,
                status: 'ok',
                finishReason: overBudget && finishReason !== 'length' ? 'over_output_budget' : finishReason,
              });
            }
            lastError = `no parsable content${finishReason ? ` (finish_reason=${finishReason})` : ''}`;
          } catch (err) {
            lastError = `JSON parse error: ${(err as Error)?.message || 'unknown'}`;
          }
        } catch (err) {
          lastError = `response read error: ${(err as Error)?.message || 'unknown'}`;
        }
      }
    }
    
    const elapsedMs = Date.now() - startTime;
    return attachContextFlags({ content: null, model, elapsedMs, provider: lastProvider || undefined, status: lastError ? 'no_content' : 'error', error: lastError || 'No provider returned content' });
  }

  const modelOverrides: Map<string, string> = new Map();

  function overrideModel(role: string, model: string): void {
    modelOverrides.set(role, model);
  }

  function clearOverride(role: string): void {
    modelOverrides.delete(role);
  }

  function modelForWithOverride(role: LlmRole): string {
    const override = modelOverrides.get(String(role));
    if (override) return override;
    return modelFor(role);
  }

  return { chat, chatWithMeta, modelFor: modelForWithOverride, escalationFor, hasConfig: () => Boolean(config), overrideModel, clearOverride };
}
