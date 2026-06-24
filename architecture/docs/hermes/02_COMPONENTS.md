# 02 — Components

## 1. Raw Sources

Sumber data mentah:

```txt
- Blueprint / MD / SOP / ADR
- Codebase / Git diff / Pull Request
- CI / test result / Playwright
- Runtime log / deployment log
- Task board / Jira / GitHub Issues
- Human notes / Telegram / Slack / meeting summary
- Agent output / audit result
```

## 2. Universal Noise Filter

Noise Filter menyaring semua data besar sebelum masuk ke brain.

Disaring:

```txt
- runtime log repetitif
- stack trace panjang
- package-lock.json
- pnpm-lock.yaml
- generated files
- minified JS
- build artifacts
- dist/
- .next/
- coverage output besar
- binary/image assets
- PR diff terlalu besar
```

Output berupa **structural summary**, bukan raw text panjang.

## 3. Raw Sensor Layer

Sensor mengubah raw source menjadi event.

### Knowledge Brain

```txt
- parse docs
- parse decision log
- parse ADR
- detect stale docs
```

### Actual Brain

```txt
- parse git diff
- parse PR
- parse test result
- parse CI
- parse runtime signal
```

### Human Signal Brain

```txt
- parse human note
- classify as decision / venting / blocker / idea / concern
- tidak boleh langsung mengubah state kecuali eksplisit
```

### Agent Output Brain

```txt
- summarize agent output
- extract files changed
- extract tests run
- extract verification gaps
- detect over-scope
```

## 4. Project Event Store

Semua data menjadi event append-only.

Contoh:

```txt
DOC_UPDATED
DOC_STALE_DETECTED
GIT_DIFF_DETECTED
TEST_FAILED
CI_FAILED
TASK_CREATED
TASK_DELAYED
PM_DECISION_RECORDED
HUMAN_BLOCKER_REPORTED
AGENT_RUN_FINISHED
RISK_INSIGHT_CREATED
APPROVAL_REJECTED
ACTION_PLAN_CREATED
```

## 5. Projection Layer

Tiga jalur:

```txt
Hot Projection:
- Redis
- <1–3 detik
- incident response

Normal Projection:
- PostgreSQL
- <5–30 detik
- canonical project state

Slow Projection:
- analytical DB
- menit–jam
- forecast, learning, trend
```

## 6. Analyzer Layer

Analyzer membaca ES + CS dan menghasilkan insight event.

```txt
Evidence Quality Brain:
- trust score
- freshness score
- conflict detection

Risk Brain:
- risk prediction
- scope drift
- verification gap

Complexity Brain:
- coupling
- blast radius
- architecture complexity

Forecast Brain:
- estimate vs actual
- sprint forecast
- agent performance trend
```

## 7. Event Loop Guard

Mencegah infinite loop/event storm.

```txt
- idempotency key
- generation counter
- source self-loop guard
- fingerprint dedupe
- cooldown window
```

## 8. Hermes CNS

Central Nervous System. Pengambil keputusan sistem.

```txt
- membaca Canonical State
- membaca Hot State untuk critical event
- resolve conflict
- policy check
- trust/freshness check
- dedupe action
- route ke report/action/approval/clarification
```

## 9. Action Brain

Hanya bergerak dari Action Queue.

```txt
- create task
- draft doc update
- generate agent brief
- draft patch plan
- create PR draft with approval
```

## 10. Feedback Brain

Tidak mengubah policy langsung. Hanya membuat proposal.

```txt
- eval case
- agent score update
- draft policy update
- draft trust update
- false positive/negative log
```
