# 05 — CNS / Central Orchestrator

## Definisi

Hermes CNS adalah **Central Nervous System**. Semua brain lain adalah sensor/analyzer/advisor. CNS adalah satu-satunya komponen yang boleh menentukan keputusan sistem.

## Tugas CNS

```txt
1. Membaca Canonical Project State.
2. Membaca Hot State untuk critical incident.
3. Mengecek policy.
4. Mengecek trust/freshness.
5. Menyelesaikan konflik.
6. Menentukan apakah perlu report, approval, action, suppress, atau clarification.
7. Menulis audit log.
```

## Decision outputs

```txt
REPORT_ONLY
SUPPRESS_DUPLICATE
HUMAN_CLARIFICATION_REQUIRED
HUMAN_APPROVAL_REQUIRED
ACTION_ALLOWED
INCIDENT_MODE
```

## CNS read rules

```txt
Normal decision:
- baca Canonical Project State
- wajib projection caught_up

Critical incident:
- boleh baca Hot State + Critical Raw Event
- hanya boleh notify/freeze/escalate

Strategic decision:
- boleh baca Analytical State
- tidak real-time
```

## Conflict examples

### Case 1: Documentation drift

```txt
Blueprint lama bilang A.
Kode aktual + test bilang B.
Decision Log terbaru bilang B disetujui.
```

Decision:

```txt
DOCUMENTATION_DRIFT
→ draft doc update
```

### Case 2: Code drift

```txt
Final Decision aktif bilang A.
Kode aktual bilang B.
```

Decision:

```txt
CODE_DRIFT
→ require review / block high-risk action
```

### Case 3: Ambiguous drift

```txt
Blueprint lama bilang A.
Kode aktual + test bilang B.
Decision Log tidak ada.
```

Decision:

```txt
AMBIGUOUS_DRIFT
→ ask PM clarification
```

## Human clarification loop

```txt
Ambiguous event
→ CNS kirim ke Human Clarification Queue
→ PM menjawab
→ PM_CLARIFICATION_RECORDED event
→ Projector update CS
→ CNS reprocess pending decision
```

## CNS audit requirement

Setiap keputusan harus punya:

```txt
- evidence used
- evidence ignored
- policy fired
- confidence
- decision output
- human approval status
- timestamp
```
