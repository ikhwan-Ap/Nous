/**
 * Settled commit-visibility watermark, shared by every nous_events ledger
 * worker that advances a cursor by id.
 *
 * The defect this closes is a property of BIGSERIAL, not of any one lane:
 *   `nous_events.id` defaults to nextval(), evaluated during INSERT — before
 *   the inserting transaction is assigned an xid and long before it commits.
 *   Id allocation order is therefore INDEPENDENT of commit order. A writer can
 *   take id 10, stall, and commit after another writer takes id 11 and commits.
 *   A worker selecting `id > cursor` sees 11 without ever seeing 10, advances
 *   the cursor to 11, and when 10 commits it lands below the cursor and is
 *   excluded from the projection FOREVER — silently, with no error and no
 *   dead letter.
 *
 * This is not confined to events that reference each other. An event nothing
 * else refers to cannot be noticed as missing by any consistency check, so
 * per-event reasoning cannot close the gap; only a watermark can.
 *
 * The barrier: record the highest visible id plus pg_snapshot_xmax at that
 * instant, and consume only up to it once pg_snapshot_xmin has reached that
 * xmax — which proves every transaction then in flight has ended. No id at or
 * below a settled watermark can still appear, so absence below it is stable.
 *
 * An unsettled watermark is never re-observed: on a busy stream that would
 * reset the settle clock on every run and starve the lane. A fresh watermark
 * is observed only once consumption has drained the current one.
 *
 * These helpers are deliberately pure — the ordering rules above are the part
 * that is easy to get subtly wrong, and they are worth testing without a
 * database. The SQL fragments are shared so the three lanes cannot drift into
 * three different definitions of "settled".
 */

/**
 * Cursor-row projection of the watermark columns. Callers append it to their
 * own SELECT against their own cursor table (column names are identical
 * across lanes) and read `watermark_event_id`, `watermark_snapshot_xmax`,
 * and the derived boolean `settled`.
 *
 * `settled` is computed by the DATABASE from the live snapshot on every read —
 * never cached, never derived from wall clock or run count. A NULL
 * watermark_snapshot_xmax means "never observed" (first run) and is not
 * settled: there is no proven-safe range yet.
 */
export const WATERMARK_CURSOR_SELECT_SQL = `watermark_event_id::text AS watermark_event_id,
        watermark_snapshot_xmax,
        (watermark_snapshot_xmax IS NOT NULL
          AND pg_snapshot_xmin(pg_current_snapshot()) >= watermark_snapshot_xmax) AS settled`;

/**
 * Probe projection: the highest visible id in the lane's own filtered stream,
 * plus the first xid not yet assigned at that same instant. Callers supply the
 * FROM/WHERE so each lane observes exactly the rows it consumes — a watermark
 * taken over a wider stream would stall the lane behind unrelated writers.
 */
export const WATERMARK_PROBE_SELECT_SQL = `COALESCE(MAX(e.id), 0)::text AS max_id,
                pg_snapshot_xmax(pg_current_snapshot()) AS xmax`;

/**
 * True when the current watermark has been fully consumed and a fresh one may
 * be observed. An unobserved watermark counts as drained so a first run (or a
 * cursor row that predates these columns) can bootstrap one.
 *
 * For a lane whose position is a single cursor id, "drained" is `cursor >=
 * watermark`. A lane with per-project cursors and one shared watermark instead
 * uses "the bounded select returned no rows", which is the same predicate.
 */
export function watermarkDrained(
  cursor: string,
  storedWatermark: string,
  observed: boolean,
): boolean {
  return !observed || BigInt(cursor) >= BigInt(storedWatermark);
}

export type WatermarkConsumption = {
  /** Highest id it is provably safe to consume this run. `0` means none. */
  consumeTo: string;
  /** True when the freshly probed watermark must be persisted. */
  persist: boolean;
  /** True when events sit unconsumed — a lane waiting here is stuck, not idle. */
  pendingAbove: boolean;
};

/**
 * Decide what this run may consume and whether a freshly probed watermark
 * advances the stored one.
 *
 * `probedMax` is null when the caller did NOT probe (the current watermark is
 * not yet drained). That case is exactly the one where events are known to be
 * waiting, so it reports `pendingAbove` without needing a query.
 *
 * The consumable bound comes from the STORED watermark only. A watermark
 * observed this run is by construction not settled yet — its xmax is the xid
 * frontier as of a moment ago — so using it would defeat the barrier.
 */
export function planWatermarkConsumption(input: {
  cursor: string;
  storedWatermark: string;
  settled: boolean;
  probedMax: string | null;
}): WatermarkConsumption {
  const consumeTo = input.settled ? input.storedWatermark : '0';
  if (input.probedMax === null) {
    // Not drained, so the watermark still bounds unconsumed events.
    return { consumeTo, persist: false, pendingAbove: true };
  }
  return {
    consumeTo,
    // A watermark never moves backwards: a range already proven safe must stay
    // consumable even if the probe races a retention/cleanup lane.
    persist: BigInt(input.probedMax) > BigInt(input.storedWatermark),
    pendingAbove: BigInt(input.probedMax) > BigInt(input.cursor),
  };
}
