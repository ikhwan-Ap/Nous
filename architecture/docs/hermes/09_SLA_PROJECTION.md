# 09 — SLA Projection & Latency

## Problem

Jika CNS hanya berjalan setelah Canonical State diproyeksikan dari Event Store, maka Projector menjadi bottleneck.

Alur dasar:

```txt
Event Store → Projector → Canonical State → STATE_EVENT → CNS
```

Kalau Projector lambat, Hermes telat merespons.

## Solution: Dual/Triple Lane Projection

```txt
1. Fast Lane / Hot Projection
   Untuk insiden kritis dan state operasional cepat.

2. Normal Lane / Full Projection
   Untuk Canonical Project State.

3. Slow Lane / Analytical Projection
   Untuk analytics, forecast, historical learning.
```

## Projection SLA

| Lane | Target Latency | Storage | Tujuan |
|---|---:|---|---|
| Hot Projection | <1–3 detik | Redis | Incident response |
| Normal Projection | <5–30 detik | Postgres | Project state |
| Slow Projection | menit–jam | Analytical DB | Forecast / learning |

## Critical event handling

Critical event boleh memicu CNS lewat Hot State, tetapi action terbatas:

```txt
Allowed:
- notify
- freeze risky actions
- open incident
- attach evidence

Not allowed:
- auto patch
- auto deploy
- auto migrate
- auto merge
```

## Consistency gate

CNS normal decision allowed only when:

```txt
- CS.projection_status = caught_up
- CS.last_event_sequence >= triggering_event_sequence
- no active lock for same fingerprint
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

## State metadata

```json
{
  "state_type": "hot_state",
  "project_id": "smartpos",
  "last_event_sequence": 98212,
  "last_projected_at": "2026-06-02T10:00:02Z",
  "projection_lag_ms": 420,
  "projection_status": "caught_up"
}
```
