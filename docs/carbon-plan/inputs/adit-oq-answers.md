# Adit's owner-question answers — 2026-12-07 07:18 WIB (Asia/Jakarta)
Final owner decisions. Do not re-decide.

- OQ-1: Desk auto-fallback ON by default (autoFallbackEnabled = true). Still visible + recorded (Decision 1). K2 fallback still fails closed without calibration receipt.
- OQ-2: agy lists claude-* models SHOWN, badged "third-party via agy", NEVER default, explicit pick allowed. (hideThirdPartyAgyModels = false; badge + no-default rule instead.)
- OQ-3: Keep AskUser with 60s timeout for in-workspace .env*/.pem/.key/*secret*/*credentials* (as shipped in WP-04). Outside-workspace sensitive files stay Denied.
- OQ-4: Cross-harness desk replay: per-project consent OFF; instead CONFIRM EACH REPLAY of prompt plus context (per-event confirmation, no per-project standing consent).
- OQ-5: Not answered (skipped). Keep the plan's recommended default (visible toggles useOsKeychain=true, authMode=cli_login, env as badged override) and mark it "default, owner skipped".
- OQ-6: Retarget PR #17 directly to main after merging main into it (not via docs/tauri-host-direction).
- OQ-7: HOLD WP-05 as not-accepted until grok is installed and a live smoke passes. WP-05 code stays on the branch, but its acceptance is pending a live grok smoke (no --always-approve; watchdog stays).

> **Superseded for OQ-7 only (2026-12-08 05:10 WIB):** OQ-7 was waived by Adit on 2026-12-08 (mock-only proof accepted; live grok smoke deferred). See [`adit-oq7-waiver.md`](./adit-oq7-waiver.md). The OQ-1..OQ-6 answers above are unchanged.
