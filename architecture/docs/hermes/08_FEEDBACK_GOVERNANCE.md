# 08 — Feedback Governance

## Masalah utama

Feedback manusia sering tidak konsisten. Karena itu Feedback Brain tidak boleh langsung mengubah Policy Engine.

Hermes harus membedakan:

```txt
- PM reject karena policy salah
- PM reject karena konteks belum tercatat
- PM reject karena mood/strategi sementara
- PM reject karena AI salah baca evidence
```

## Feedback classifications

```txt
VALID_RULE_CORRECTION
SITUATIONAL_OVERRIDE
MISSING_CONTEXT
FALSE_POSITIVE
FALSE_NEGATIVE
HUMAN_PREFERENCE
TEMPORARY_EXCEPTION
```

## Allowed effects

Feedback Brain boleh:

```txt
- mencatat outcome
- membuat eval case
- mengusulkan draft policy update
- mengusulkan draft trust update
- update agent performance score
```

Feedback Brain tidak boleh:

```txt
- mengubah hard guardrail
- mengubah high-risk policy langsung
- membuka approval gate
- menghapus risk rule
- override CNS decision tanpa approval
```

## Policy layers

```txt
1. Hard Guardrails
   Tidak bisa diubah AI.
   Contoh: no auto deploy production, no auto merge main, no destructive DB command.

2. Project Policy
   Bisa diubah dengan PM/Admin approval.
   Contoh: refund always high risk, tenant branch high risk.

3. Heuristic Calibration
   Bisa diusulkan otomatis, tapi tetap review.
   Contoh: notification template risk LOW, notification retry logic risk MEDIUM.
```

## Example

PM reject:

```txt
"Ini cuma ubah template WA, bukan trigger notification. Jangan HIGH."
```

Feedback Brain:

```txt
Classification: VALID_RULE_CORRECTION
Proposal:
- notification_template_only = LOW
- notification_trigger_retry_idempotency = MEDIUM/HIGH
```

PM reject:

```txt
"Jangan warning ginian dulu, saya lagi pusing."
```

Feedback Brain:

```txt
Classification: SITUATIONAL_OVERRIDE
Policy impact: none
```
