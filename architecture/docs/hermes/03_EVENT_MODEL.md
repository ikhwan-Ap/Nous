# 03 — Event Model

## Event classes

```txt
RAW_EVENT
- data mentah yang sudah dinormalisasi

INSIGHT_EVENT
- hasil analisis analyzer

DECISION_EVENT
- keputusan CNS atau PM

ACTION_EVENT
- action yang dibuat Action Brain

FEEDBACK_EVENT
- outcome / reject / approve / correction

POLICY_PROPOSAL_EVENT
- usulan perubahan policy

CALIBRATION_EVENT
- perubahan yang disetujui ke trust/rules
```

## Required metadata

Semua event wajib punya metadata berikut:

```json
{
  "event_id": "evt_001",
  "project_id": "smartpos",
  "event_type": "GIT_DIFF_DETECTED",
  "event_class": "RAW_EVENT",
  "source": "actual_brain",
  "subject_fingerprint": "owner-branch-selector",
  "sequence": 98212,
  "causation_id": null,
  "correlation_id": "corr_123",
  "generation": 0,
  "idempotency_key": "actual_brain:smartpos:gitdiff:commit_abc123",
  "confidence": 0.87,
  "trust_level": "medium",
  "created_at": "2026-06-02T10:00:00Z"
}
```

## Insight event example

```json
{
  "event_id": "evt_002",
  "project_id": "smartpos",
  "event_type": "RISK_INSIGHT_CREATED",
  "event_class": "INSIGHT_EVENT",
  "source": "risk_brain",
  "subject_fingerprint": "owner-branch-selector",
  "sequence": 98213,
  "causation_id": "evt_001",
  "correlation_id": "corr_123",
  "generation": 1,
  "idempotency_key": "risk_brain:smartpos:owner-branch-selector:state_v1842:rules_v12",
  "risk_level": "HIGH",
  "confidence": 0.78,
  "created_at": "2026-06-02T10:00:02Z"
}
```

## Idempotency key formula

```txt
idempotency_key = analyzer_name + project_id + subject_fingerprint + state_version + rule_version
```

Contoh:

```txt
risk_brain:smartpos:tenant-branch-switch:state_v1842:rules_v12
```

## Analyzer loop rules

```txt
1. Analyzer tidak boleh memproses event yang ia hasilkan sendiri.
2. Jika idempotency_key sudah ada, update existing insight, jangan create baru.
3. Jika generation > 2, stop.
4. Jika fingerprint sama dalam cooldown window, suppress duplicate.
5. Analyzer hanya mendengarkan event type yang diizinkan.
```

## Event lifecycle

```txt
RAW_EVENT
→ projected to state
→ analyzer reads state/event
→ INSIGHT_EVENT
→ CNS decision
→ DECISION_EVENT
→ Action Queue
→ ACTION_EVENT
→ Audit Log
→ FEEDBACK_EVENT
→ Policy Proposal / Eval Case
```
