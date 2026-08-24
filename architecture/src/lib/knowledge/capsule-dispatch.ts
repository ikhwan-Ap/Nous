/**
 * K2 composition: bind the bounded transport to durable capsule persistence.
 *
 * `k2-transport.ts` is deliberately unwired — it takes `persistence` and an
 * optional `adapter` as injected options and constructs nothing. That keeps the
 * transport testable and schema-free, but it means SOMETHING has to perform the
 * composition for production, and doing it at each call site would let every
 * caller choose its own persistence, its own fencing, and eventually its own
 * definition of a valid dispatch. This module is that single composition point.
 *
 * It is a WIRING module and nothing more:
 *
 *   - it derives no capsule, grades no result, and mints no identity — the
 *     transport and the frozen validator keep sole authority over all three;
 *   - it opens no connection and reads no environment. The client is supplied
 *     by the caller, exactly as `createK2TransportPersistence` requires, so the
 *     authority boundary cannot drift into this lane;
 *   - it binds no harness. The adapter stays OPTIONAL and absent by default, so
 *     the composed service is `unavailable` and fails closed until a genuine H0
 *     adapter is passed in — the same posture H0's host-control service holds
 *     before a real adapter exists.
 *
 * The transactional current-lease check lives in `capsule-persistence.ts`'s
 * single fenced statement, where it belongs: composing it here would mean this
 * module knew the lease rules, and there would then be two places that define
 * what a current lease is.
 *
 * ponytail: composition only. Nothing here dispatches on its own, and no
 * caller in this lane is yet wired to a real harness.
 */

import { createK2TransportPersistence } from './capsule-persistence.js';
import {
  createK2TransportService,
  type K2SemanticAdapter,
  type K2TransportService,
} from './k2-transport.js';

export const K2_CAPSULE_DISPATCH_CONTRACT_VERSION = 'k2_capsule_dispatch/v1' as const;

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

export type K2CapsuleDispatchOptions = {
  /** Pool, dedicated client, or transaction client. Never opened here. */
  client: QueryClient;
  /**
   * A genuine harness adapter. Absent by default ON PURPOSE: an unbound
   * transport reports `unavailable` and records nothing, which is the correct
   * fail-closed behaviour. A stub that fabricated results would be strictly
   * worse than no adapter, because its output would be graded and admitted.
   */
  adapter?: K2SemanticAdapter;
  /** Injectable clock for tests. Production reads the system clock; the LEASE
   *  fence never consults it, being the database's verdict. */
  now?: () => number;
};

/**
 * Compose the production K2 transport over durable PostgreSQL capsule identity.
 *
 * The returned service is the transport's own, unchanged: `dispatch` derives,
 * fences, records, sends, and grades; `validateDeliveredResult` grades a
 * `submit_result` payload against the capsule that was actually dispatched.
 * Both now read and write real durable identity, so a result arriving after a
 * crash, a restart, or a lease takeover is matched against what Nous actually
 * sent rather than against process memory.
 */
export function createDurableK2TransportService(
  options: K2CapsuleDispatchOptions,
): K2TransportService {
  return createK2TransportService({
    persistence: createK2TransportPersistence(options.client),
    adapter: options.adapter,
    now: options.now,
  });
}
