/**
 * acceptance/guard.ts — explicit isolation guard for the Nous acceptance harness.
 *
 * The harness MUST fail closed unless NOUS_ACCEPTANCE_DATABASE_URL is set and
 * resolves to exactly the disposable local acceptance PostgreSQL target.
 * This module is pure (no DB or network) so it can be unit-tested without
 * side effects.
 *
 * It mirrors the fail-closed pattern of the lifecycle worker
 * (`architecture/src/cli/lifecycle-worker.ts`), which never inherits the
 * developer NOUS_DATABASE_URL.
 */

export type AcceptanceTarget = {
  scheme: 'postgres' | 'postgresql';
  host: string;
  port: number;
  database: string;
};

/** Exact throwaway target shared by the guard and local cluster runner. */
export const ACCEPTANCE_TARGET: AcceptanceTarget = {
  scheme: 'postgresql',
  host: '127.0.0.1',
  port: 55433,
  database: 'nous_acceptance',
};

export const ACCEPTANCE_URL_EXAMPLE =
  'postgresql://nous_acceptance:nous_acceptance_password@127.0.0.1:55433/nous_acceptance';

// The cluster binds 127.0.0.1 only. `localhost` is rejected because it may
// resolve to ::1 first (observed on this Windows host); ::1 is not listening.
const ACCEPTED_HOSTS = new Set(['127.0.0.1']);
const ACCEPTED_SCHEMES = new Set(['postgres', 'postgresql']);

export type AcceptanceUrlGuardResult =
  | { ok: true; url: string; target: AcceptanceTarget }
  | { ok: false; error: string; message: string };

export type AcceptanceUrlGuardInput = {
  acceptanceUrl: string | undefined;
  developerUrl?: string | undefined;
  workerUrl?: string | undefined;
};

type StructuralUrl = {
  scheme: string;
  host: string;
  port: number;
  database: string;
};

/** Structural parse only — no scheme policy here. */
function parseStructure(url: string): StructuralUrl | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const scheme = parsed.protocol.replace(/:$/, '');
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const port = parsed.port ? Number(parsed.port) : 5432;
  const database = parsed.pathname.replace(/^\//, '');
  if (!host || !database || !Number.isInteger(port)) return null;
  return { scheme, host, port, database };
}

/**
 * Normalizes a URL to its host:port/database identity, ignoring credentials,
 * query parameters, and postgres:// vs postgresql:// scheme spelling. This is
 * what makes "different throwaway password" still count as the SAME database
 * as the developer URL — and therefore be rejected.
 */
function normalizeTarget(url: string): string | null {
  const parsed = parseStructure(url);
  if (!parsed) return null;
  if (!ACCEPTED_SCHEMES.has(parsed.scheme)) return null;
  return `${parsed.scheme}://${parsed.host}:${parsed.port}/${parsed.database}`;
}

function fail(error: string, message: string): AcceptanceUrlGuardResult {
  return { ok: false, error, message };
}

export function validateAcceptanceDatabaseUrl(
  input: AcceptanceUrlGuardInput,
): AcceptanceUrlGuardResult {
  const { acceptanceUrl, developerUrl, workerUrl } = input;

  if (!acceptanceUrl) {
    return fail(
      'missing_acceptance_url',
      'NOUS_ACCEPTANCE_DATABASE_URL is not set. Refusing to run: the acceptance harness only targets the disposable acceptance PostgreSQL. Set it to '
        + `${ACCEPTANCE_URL_EXAMPLE} (see scripts/acceptance/README.md) and retry.`,
    );
  }

  const parsed = parseStructure(acceptanceUrl);
  if (!parsed) {
    return fail(
      'invalid_url',
      `NOUS_ACCEPTANCE_DATABASE_URL is not a parseable postgres URL. Got: ${acceptanceUrl}`,
    );
  }
  if (!ACCEPTED_SCHEMES.has(parsed.scheme)) {
    return fail(
      'unsupported_scheme',
      `NOUS_ACCEPTANCE_DATABASE_URL must be postgres:// or postgresql://. Got scheme: ${parsed.scheme}`,
    );
  }

  // Safety-first: the developer/worker identity check runs BEFORE the
  // acceptance-target shape checks, so a URL that is the developer (or worker)
  // database is always reported as that specific refusal, never as a mere
  // port/db mismatch.
  const identity = normalizeTarget(acceptanceUrl);
  if (developerUrl && identity === normalizeTarget(developerUrl)) {
    return fail(
      'matches_developer_url',
      'NOUS_ACCEPTANCE_DATABASE_URL resolves to the same host:port/database as NOUS_DATABASE_URL. Refusing to run — the acceptance harness never targets the developer database.',
    );
  }
  if (workerUrl && identity === normalizeTarget(workerUrl)) {
    return fail(
      'matches_worker_url',
      'NOUS_ACCEPTANCE_DATABASE_URL resolves to the same host:port/database as NOUS_WORKER_DATABASE_URL. Refusing to run — the acceptance harness never targets the worker database.',
    );
  }

  if (!ACCEPTED_HOSTS.has(parsed.host)) {
    return fail(
      'host_mismatch',
      `NOUS_ACCEPTANCE_DATABASE_URL host must be ${ACCEPTANCE_TARGET.host} (the local acceptance cluster binds 127.0.0.1 only). Got: ${parsed.host}`,
    );
  }
  if (parsed.port !== ACCEPTANCE_TARGET.port) {
    return fail(
      'port_mismatch',
      `NOUS_ACCEPTANCE_DATABASE_URL port must be ${ACCEPTANCE_TARGET.port} (non-default acceptance port). Got: ${parsed.port}`,
    );
  }
  if (parsed.database !== ACCEPTANCE_TARGET.database) {
    return fail(
      'database_mismatch',
      `NOUS_ACCEPTANCE_DATABASE_URL database must be '${ACCEPTANCE_TARGET.database}'. Got: '${parsed.database}'`,
    );
  }

  return {
    ok: true,
    url: acceptanceUrl,
    target: {
      scheme: parsed.scheme as AcceptanceTarget['scheme'],
      host: parsed.host,
      port: parsed.port,
      database: parsed.database,
    },
  };
}
