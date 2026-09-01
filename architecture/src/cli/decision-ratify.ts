#!/usr/bin/env npx tsx
/**
 * PM decision ratification — the operator surface.
 *
 *   npx tsx architecture/src/cli/decision-ratify.ts \
 *     --project=nous --decision=D-DEC-001 \
 *     --rationale="Tenant-owned PaymentMethod and gateway entitlement." \
 *     [--supersedes=D-DEC-000] [--dependents=plan:PLAN-7,knowledge:K-42]
 *
 * This is the missing producer for `lifecycle:decision:ratified`. The type had
 * three production consumers and nothing that wrote it, so
 * `decision_authority_store` stayed empty for every real project and every lane
 * that resolves authority from it stayed dormant.
 *
 * It is argv-driven rather than stdin-JSON like `orchestration-dispatch`,
 * because the two surfaces carry different acts: dispatch relays a
 * machine-produced envelope, this records a human decision that a person types.
 *
 * All envelope validation lives in `lifecycle/decision-ratification.ts` and is
 * deliberately NOT duplicated here — this layer parses argv, calls the builder,
 * and appends. The one rule it adds is its own: a rationale is required.
 */
import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { appendNousEvent, closeNousEventPool } from '../lib/events/store.js';
import type { EventPersistResult } from '../lib/events/types.js';
import {
  buildDecisionRatificationEvent,
  type DecisionRatificationInput,
} from '../lib/lifecycle/decision-ratification.js';
import {
  DECISION_DEPENDENT_KINDS,
  type DecisionDependentKind,
} from '../lib/lifecycle/invalidation.js';
import type { LifecycleEventEnvelope } from '../lib/lifecycle/contracts.js';

type CliOptions = {
  databaseUrl?: string;
  append?: (envelope: LifecycleEventEnvelope, opts: { databaseUrl: string }) => Promise<EventPersistResult>;
  closePool?: () => Promise<void>;
  now?: () => string;
};

type CliOutput = { exitCode: number; stdout: string; stderr: string };

function failure(error: string): CliOutput {
  return { exitCode: 1, stdout: '', stderr: `decision_ratify_failed:${error}\n` };
}

function arg(argv: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  const found = argv.find((item) => item.startsWith(prefix));
  return found === undefined ? undefined : found.slice(prefix.length);
}

/**
 * Parse `--dependents=kind:id,kind:id`.
 *
 * Only the FIRST colon separates kind from id, because a dependent id is not
 * charset-bound and may legitimately contain colons. Splitting on every colon
 * would silently truncate such an id and bind the decision to the wrong thing.
 */
function parseDependents(
  raw: string | undefined,
): { ok: true; dependents: Array<{ kind: DecisionDependentKind; id: string }> } | { ok: false } {
  if (raw === undefined) return { ok: true, dependents: [] };
  const dependents: Array<{ kind: DecisionDependentKind; id: string }> = [];
  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const separator = trimmed.indexOf(':');
    if (separator <= 0) return { ok: false };
    const kind = trimmed.slice(0, separator);
    const id = trimmed.slice(separator + 1).trim();
    if (!(DECISION_DEPENDENT_KINDS as readonly string[]).includes(kind)) return { ok: false };
    if (!id) return { ok: false };
    dependents.push({ kind: kind as DecisionDependentKind, id });
  }
  return { ok: true, dependents };
}

export async function runDecisionRatifyCli(
  argv: readonly string[],
  options: CliOptions = {},
): Promise<CliOutput> {
  const databaseUrl = options.databaseUrl ?? process.env.NOUS_DATABASE_URL ?? '';
  const closePool = options.closePool ?? closeNousEventPool;
  try {
    if (!databaseUrl) return failure('no_database_url');

    // `--project` is REQUIRED, with no NOUS_PROJECT_SLUG fallback, unlike the
    // reporting CLIs. Those record an observation; this one writes the only
    // event that activates decision authority. An env fallback means a PM in
    // the wrong shell silently ratifies against whatever project the
    // environment happens to name — the same silent-misbinding class that made
    // slug/UUID confusion report clean zero-work passes over real backlogs.
    // Naming the project is cheap; discovering a decision governs the wrong one
    // is not.
    const projectId = (arg(argv, 'project') ?? '').trim();
    if (!projectId) return failure('missing_project');

    const decisionId = (arg(argv, 'decision') ?? '').trim();
    if (!decisionId) return failure('missing_decision');

    // The builder tolerates an empty rationale, since the worker stores ''.
    // This surface does not: a ratification with no stated reason becomes an
    // active authority that no later reader can evaluate, and this is the last
    // point at which a human can still supply one.
    const rationale = (arg(argv, 'rationale') ?? '').trim();
    if (!rationale) return failure('missing_rationale');

    const parsedDependents = parseDependents(arg(argv, 'dependents'));
    if (!parsedDependents.ok) return failure('invalid_dependents');

    const supersedesRaw = arg(argv, 'supersedes');
    const input: DecisionRatificationInput = {
      projectId,
      decisionId,
      rationale,
      ratifiedAt: options.now ? options.now() : new Date().toISOString(),
      supersedesId: supersedesRaw === undefined ? null : supersedesRaw.trim(),
      dependents: parsedDependents.dependents,
    };

    const built = buildDecisionRatificationEvent(input);
    if (!built.ok) return failure(built.error);

    const append = options.append ?? ((envelope, opts) => appendNousEvent(envelope, opts));
    let persisted: EventPersistResult;
    try {
      persisted = await append(built.envelope, { databaseUrl });
    } catch {
      // The thrown message is never echoed: a driver error can carry the
      // connection string, and this writes to an operator's terminal.
      return failure('append_failed');
    }
    if (!persisted.ok) return failure(persisted.error ?? 'append_failed');

    // Deduped is reported distinctly from success on purpose. `appendNousEvent`
    // keys on idempotencyKey, so re-running an identical ratification writes
    // nothing; reporting it as a fresh success would tell the PM they created a
    // second authority when they did not.
    return {
      exitCode: 0,
      stdout: `${JSON.stringify({
        status: persisted.status === 'deduped' ? 'DECISION_RATIFICATION_DEDUPED' : 'DECISION_RATIFIED',
        eventId: persisted.eventId,
        projectId,
        decisionId,
        supersedesId: input.supersedesId ?? null,
        dependents: parsedDependents.dependents.length,
      })}\n`,
      stderr: '',
    };
  } catch {
    return failure('ratification_failed');
  } finally {
    await closePool().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const output = await runDecisionRatifyCli(process.argv.slice(2));
  if (output.stdout) process.stdout.write(output.stdout);
  if (output.stderr) process.stderr.write(output.stderr);
  process.exitCode = output.exitCode;
}

if (
  process.argv[1]
  && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])
) void main();
