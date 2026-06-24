# Hermes Checkpoint — 2026-06-07 Self-Awareness P0/P1/P2

## Status

```txt
CHECKPOINT_AUDIT_FIXES_P0_P1_P2_DONE
```

## Snapshot

| Item | Value |
|------|-------|
| Branch | main |
| Latest commit | `a1bf487` |
| Tests | 140/140 PASS |
| Typecheck | OK |
| Phase 4 Runtime | NOT_ENABLED |
| Raw 1k RAG | BLOCKED (metadata only) |

## Commits Sejak Audit (`c7612a4` -> `a1bf487`)

| Commit | Tema |
|--------|------|
| `235bb29` | `/api/analytics` + `/dashboard` chart UI |
| `5ee4d9c` | metadata-driven loader (24 doc + 15 conflict + 7 allowlist) |
| `1bff3dc` | P0: cleanLlmAnswer bare-prefix, store cleanedAnswer, tier-guard UPSERT |
| `6b7bf9f` | P1: role `general`, label sumber Telegram, `GENERAL_KNOWLEDGE` mode, simplify maxIterations |
| `a1bf487` | P2: null-guard, contextual small-talk, unit tests cleanLlmAnswer/trustTier |

## Audit Gap Closure

| Gap (audit) | Status |
|-------------|--------|
| 4.1 metadata leak bare-prefix | FIXED + tested |
| 4.2 memory double-wrap | FIXED |
| 4.3 overwrite knowledge tinggi | FIXED (tier guard) |
| 4.4 Telegram tak tahu sumber | FIXED (footer label) |
| 4.5 prompt general kontradiktif | FIXED (role general) |
| 5.3 deriveAwareness salah | FIXED (GENERAL_KNOWLEDGE) |
| 5.4 maxIterations dead code | FIXED |
| 4.6 race reused_count | NOT NEEDED (UPDATE atomic) |
| 7 null guard pmGateNote | FIXED |

## Memory State

```txt
total knowledge : 53 (52 active, 1 rejected)
metadata seeded : 46 (24 doc + 15 conflict + 7 allowlist)
top topics      : governance(18), conflict(17), allowlist(7), laundry(3), authority(2), rbac(2), history(2), stock(1)
source mix      : data_project=52, llm_general=0
risk mix        : medium=4, high=2 (legacy), metadata-fed mostly low
reuse           : 2 baris pernah, total 7x
```

## Posture Tetap

- `analysis_only_read_only`
- runtime gate: `developmentTrial`
- raw 1k MD RAG: BLOCKED
- Postgre raw MD canonical import: BLOCKED
- autonomous execution: BLOCKED

## Next Steps

1. Jalankan matrix H-01..H-12 (multi-bahasa self-awareness scenarios), simpan hasil ke `docs/test/HERMES_MATRIX_RUN_*.md`.
2. Review 14 entri confidence 41-60 di memori.
3. Review 4 high-risk items.
4. Tambah coverage `stock`, `rbac`, `laundry`, `payment`.
5. Naikkan memory reuse (lebih banyak fingerprint match).
6. Wire `/rag` runtime ke source/tier/confidence (sekarang masih limited raw RAG).
