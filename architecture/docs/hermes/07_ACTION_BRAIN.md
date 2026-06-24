# 07 — Action Brain

## Definisi

Action Brain mengubah risk/decision menjadi tindakan. Namun Action Brain tidak boleh bergerak langsung dari Risk Brain. Action Brain hanya berjalan dari **Action Queue** yang sudah disetujui CNS.

## Action levels

```txt
Level 0: Observe only
Level 1: Recommend action
Level 2: Create task/checklist
Level 3: Draft doc update
Level 4: Draft patch plan
Level 5: Create PR draft
Level 6: Modify code
Level 7: Merge/deploy
```

## Default permission

```txt
Auto allowed:
- Level 0–3

Approval required:
- Level 4–6

Forbidden auto:
- Level 7
```

## Action permission matrix

| Action | Auto | Approval |
|---|---:|---|
| Report risk | Yes | No |
| Create low-risk task | Yes | Optional |
| Draft doc update | Yes | Light review |
| Generate agent brief | Yes | No |
| Create checklist | Yes | No |
| Draft patch plan | No default | Yes |
| Create PR draft | No default | Yes |
| Modify code | No default | Yes |
| Merge main | No | Human required |
| Deploy production | No | Human required |
| DB migration | No | Human required |
| Change final decision | No | PM required |
| Change policy | No | Admin required |

## Action Brain outputs

```txt
- Create / update task
- Draft doc update
- Generate agent brief
- Draft patch plan
- Create PR draft with approval
- Incident notification
- Freeze risky actions
```

## Required action report format

```txt
Finding:
Evidence:
Risk:
Confidence:
Recommended Action:
Owner:
Approval Needed:
Next Step:
```

## Safety rule

```txt
Hermes boleh mempercepat persiapan.
Hermes tidak boleh mengambil keputusan irreversible sendiri.
```
