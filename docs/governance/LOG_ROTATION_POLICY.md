# Log Rotation Policy

Status: ACTIVE LOCAL
Date: 2026-06-08
Owner: opencode / PM

## Scope

Local Hermes logs and append-only audit ledger:

- `hermes-server.log`
- `cloudflared.out`
- `cloudflared.err`
- `audit/ledger.jsonl`

## Defaults

| Setting | Value |
|---|---|
| Max file size | 5 MB |
| Backup count | 3 |
| Tool | `scripts/rotate-logs.ps1` |
| Audit event | `eventType=log_rotation` |

## Manual Run

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/rotate-logs.ps1
```

## Scheduled Run

Local workstation option:

```powershell
schtasks /Create /TN "HermesLogRotation" /SC DAILY /ST 23:30 /TR "powershell -NoProfile -ExecutionPolicy Bypass -File D:\App\laragon\www\JS-Project\hermes\scripts\rotate-logs.ps1"
```

Server option:

- Use `logrotate` for file logs.
- Keep `audit/ledger.jsonl` append-only; rotate by rename + recreate, never edit
  existing events.

## Failure Handling

- If rotation fails, run `npm run security:audit` and inspect file permissions.
- If audit ledger grows past 5 MB but rotation fails twice, escalate to PM.

## Evidence

The rotation script writes a ledger event every run. The current ledger must
exist at:

```txt
audit/ledger.jsonl
```
