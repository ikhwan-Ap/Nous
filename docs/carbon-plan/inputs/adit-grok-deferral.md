# Adit's Grok deferral — 2026-12-07 08:44 WIB (Asia/Jakarta)

Final owner decision. Do not re-decide.

- **Statement (Indonesian, as relayed in the owner chat; ellipsis marks elided words):** "Grok ntr dulu ... pastiin cursor dulu sama agy aman dulu"
- **Meaning:** Grok is deferred by the owner. Cursor (`cursor-agent`) and Antigravity (`agy`) must be made safe and working first.
- **Host fact at the time:** `grok` CLI 1.0.104 is installed on the box (`~/.local/bin/grok` -> `~/.grok/bin/grok`) but is **not signed in** (`grok auth status` exits 1). `WP-05` stays `implemented, acceptance held (live smoke pending)`; `grok-build` stays `mock-proven only` / live approval parity `UNPROVEN`.
- **Effect on the plan (v2.4):**
  - `WP-11` does NOT spawn live `grok-build`; it records `deferred_by_owner` for the `grok-build` row (not `auth_required`, not lane-halting).
  - This file is NOT a `WP-18` close-out waiver (v2.4.1). Before `WP-18` `PASS`, Adit is asked whether this remark waives finishing with `H0-ACP` `mock-proven only`, or whether `WP-05` §5.4 must still run. DoD `H0-ACP` keeps `grok-build` labeled `mock-proven only` / `UNPROVEN` until then.
  - Live grok smoke (`WP-05` §5.4) runs later only when Adit signs grok in and explicitly asks for it; a later PASS promotes `WP-05` to `ACCEPTED`.
- **Not changed:** `OQ-7` itself (`docs/carbon-plan/inputs/adit-oq-answers.md`) still holds `WP-05` acceptance; this file only records that the owner chose to defer the smoke and proceed with Cursor and agy first.

> **Later decision (2026-12-08 05:10 WIB):** OQ-7 was waived by Adit on 2026-12-08 (mock-only proof accepted; live grok smoke deferred). See [`adit-oq7-waiver.md`](./adit-oq7-waiver.md). The record above is kept as written on 2026-12-07.
