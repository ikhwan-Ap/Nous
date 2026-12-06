# Plan v2.1 re-check (Randomx) — @6985bd9 · 2026-12-07 01:58 WIB
Verdict: AGREE WITH CHANGES (5 remaining, none blocks Gate A). Verified tree 504d4ca, 35 edges/19 nodes no cycles, FIFO valid, ownership serialized, v2 items #2,#3,#5-#11 fixed; #1,#4 mostly.

## Remaining changes
1. MED K2 seam missing Node entry: acp_k2_dispatch_once spawns "one-shot Node K2 worker" no WP creates (WP-12.md:25,75; not in WP-12 :41-53 / WP-11 :30-34 owned paths). knowledge-dispatch-runtime.ts only exports factories (:366,:444), used by long-lived architecture/src/mcp-server.ts reading env only. Fix: WP-12 owns new architecture/src/scripts/k2-dispatch-once.ts + test with argv/stdout/exit contract; state keychain secrets apply only to Tauri-spawned runs, or inject at MCP-server spawn.
2. MED Linux keychain proof can pass w/o running: WP-12.md:63 cross-process test only "when session D-Bus + Secret Service running". Box has bus + /usr/bin/gnome-keyring-daemon but busctl --user shows no Secret Service -> skip -> PASS. Fix: test provisions `dbus-run-session -- gnome-keyring-daemon --unlock`, else reports UNPROVEN and DoD shows that label, not PASS.
3. MED agy kill-by-name, no foreign-process rule: SCHEDULE.md §5 Loop1 step3 SIGTERM->SIGKILL + `pgrep -x agy == 0` can kill Adit's own agy/login; check-then-spawn not atomic; Loop1 header says "zero LLM cost" yet launches agy. Fix: flock around check-and-spawn; record PID, kill only that PID; foreign agy (incl `agy … --login`) = slot busy, alert, never kill; name Loop1 the sole launcher; fix header.
4. LOW Gate A step 4: SCHEDULE.md:21 says tree 4ae17a4 "is an ancestor" (trees can't be). Fix: `git merge-base --is-ancestor 2dc0d1a origin/integration/nous-desktop`. Also state what PR #18 becomes after step 3 (base cursor/tauri-host-run-8247 fast-forwarded to contain head -> empty) and which PR carries review/merge.
5. MED Grok unproven after dropping --always-approve: WP-05.md:41,81 mock fixtures only; `which grok` empty; fixture placeholder. Fix: DoD/WP-05 label Grok "mock-proven only"; bounded behavior: no session/request_permission or tool progress within N s on a tool turn -> surface "grok not honoring permissions", don't hang; manual smoke when grok installed.

## OQ comments (owner decides)
- OQ-1: right; say it covers desk; K2 fallback already fails closed w/o calibration receipt (WP-12.md:78).
- OQ-2: mis-framed ("keeps agy on Gemini quotas" is inference). Real choice: hide vs show badged "third-party via agy", not default; whether explicit pick (Decision 1) stays possible.
- OQ-3: fine; add outside-workspace sensitive files stay Denied; pathless `cat .env` caught only by pathless ask.
- OQ-4: "vendor" fuzzy (cursor-agent routes many vendors). Boundary = different harness/provider; define "context" (prompt only or files too); consent per project or per event.
- OQ-5: fine; add useOsKeychain=false means env or CLI login only (no plaintext file, Decision 3); headless Linux w/o Secret Service fails closed (WP-12.md:23).
- OQ-6: default sensible; docs/tauri-host-direction is 41 ahead / 3 behind main -> final PR needs main merged in first. See item 4 for PR #18.
- Add OQ-7: Grok approval parity live behavior unproven; options mock-only for now vs hold WP-05 until grok installed.
