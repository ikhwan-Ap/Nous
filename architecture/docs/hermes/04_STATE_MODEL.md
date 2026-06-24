# 04 — State Model

Hermes memakai tiga jenis state:

```txt
1. Hot State
2. Canonical Project State
3. Analytical State
```

## 1. Hot State / Redis

Untuk incident response cepat.

Target latency: `<1–3 detik`.

Contoh:

```json
{
  "project_id": "smartpos",
  "active_incidents": [
    {
      "incident_id": "inc_123",
      "type": "PAYMENT_CALLBACK_FAILED_SPIKE",
      "severity": "CRITICAL",
      "status": "OPEN",
      "first_seen_at": "2026-06-02T10:00:00Z",
      "last_seen_at": "2026-06-02T10:00:02Z"
    }
  ],
  "active_locks": [
    "payment",
    "refund"
  ],
  "projection_lag_ms": 420,
  "last_event_sequence": 98212
}
```

Dipakai untuk:

```txt
- production down
- payment failure spike
- tenant leakage suspected
- queue backlog critical
- deployment failed
```

Action default:

```txt
notify, freeze, escalate
```

Bukan auto patch.

## 2. Canonical Project State / Postgres

Sumber keputusan normal.

Target latency: `<5–30 detik`.

Contoh:

```json
{
  "project_id": "smartpos",
  "state_version": 1842,
  "last_event_sequence": 98212,
  "projection_status": "caught_up",
  "active_sprint": "Stabilization Gate",
  "active_decisions": [],
  "active_tasks": [],
  "active_risks": [],
  "pending_approvals": [],
  "known_documentation_drift": [],
  "known_code_drift": [],
  "updated_at": "2026-06-02T10:00:02Z"
}
```

CNS mengambil keputusan normal dari sini.

## 3. Analytical State

Untuk forecast, trend, historical learning.

Target latency: menit–jam.

Contoh:

```json
{
  "project_id": "smartpos",
  "forecast": {
    "planned_duration_days": 3,
    "predicted_duration_days": 7,
    "confidence": "medium"
  },
  "agent_performance": {
    "kimi": {
      "frontend_score": 82,
      "over_scope_risk": "medium"
    },
    "mimo": {
      "audit_score": 88,
      "context_forget_risk": "medium"
    }
  }
}
```

## Consistency Gate

CNS normal decision allowed only when:

```txt
- CS.projection_status = caught_up
- CS.last_event_sequence >= triggering_event_sequence
- no active lock for same fingerprint
```

For critical event:

```txt
Allowed action = escalate only
Not allowed = auto patch
```

## Degraded Mode

Jika projection lag tinggi:

```txt
Hermes masuk DEGRADED_MODE:
- stop normal action decision
- allow report only
- allow incident escalation
- notify PM: "Projection lag detected"
```
