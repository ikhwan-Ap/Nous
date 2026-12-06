# Adit's decisions for Nous plan v2 / DoD revision (Dec 7 2026, 00:00-00:12 WIB)
These are final owner decisions. Apply them; don't re-decide.

A. BYOK: Nous may store provider keys (OS keychain, never plaintext; UI shows only "configured") and may choose models. Amend DoD D10/B1 and PRD R15 plus guards in the same commit.
B. Permissions: auto-allow inside the workspace folder, deny outside; host/ACP client decides; never store raw decisions in nous_events.
C. Jev/K2 = LLM lane with a labeled calibration set plus a deterministic prefilter.
Open questions from randomx/doc-revisions.md:
1. Automatic fallback between providers IS allowed (make it visible/recorded, not silent).
2. Env wins over keychain.
3. Headless Linux without keychain: env only, no key file.
4. Rust (Tauri host) owns keychain access.
5. Shell commands without a path: ask the user.
6. Remove Grok --always-approve; Grok follows the same permission policy.
7. Model list comes from what the harness advertises (session/new configOptions).
8. Harness keys (xAI/Cursor) optionally in keychain; CLI logins keep working.
9. Yes: add the H0-ACP section and reorder the DoD change log (keep acceptance-harness-guard required strings intact).

## 10. Settings toggles: follow T3 Code (Adit, Dec 7 00:12)
Open source needs visible switches, especially for anything env/credential related. Mirror T3 (.t3code-ref):
- Per-provider/harness settings schema like `makeProviderSettingsSchema` in packages/contracts/src/settings.ts: `enabled` toggle (default on), `binaryPath`, `launchArgs`, `apiKey` typed as a secret value.
- Secret value pattern from packages/contracts/src/settingsSecretValue.ts: a literal (kept in the OS keychain, redacted to clients) OR a reference such as an env var name, shown as written. The UI shows where each value comes from (env / keychain / CLI login) and the env-wins override.
- UI sections modeled on apps/web/src/components/settings/: ProviderSettingsPanel + ProviderInstanceCard (enable toggle, status), ProviderModelsSection (harness-advertised models), SecretsSettings/SecretInput/RedactedSensitiveText, SessionPermissions (workspace auto-allow toggle, ask for pathless commands), LoadBalancingSettings (auto provider fallback toggle, visible + recorded), SettingInheritance/ScopedSwitch (global vs project scope), DiagnosticsSettings.
- Every behavior Adit decided (fallback, auto-allow, Grok approval policy, keychain use) gets a visible toggle with a sane default; nothing env-only and invisible.
