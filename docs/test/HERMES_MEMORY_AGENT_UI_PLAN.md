# Hermes Memory Agent — Raw RAG, Metadata, and UI Plan

## Current understanding

Raw RAG sudah pernah diproses menjadi batch dan companion context. Namun statusnya bukan berarti semua raw MD otomatis menjadi source of truth.

Current artifacts:

- `lib/raw-rag.ts` — handler limited raw RAG batch 1/2.
- `projects/my-monorepo/rag_batch_1/batch_1_pipeline_report.json` — raw/eligible/blocked/companion entries.
- `projects/my-monorepo/phase3_curated_rag_eval_report.json` dan `limited_rag_eval_report.json` — evaluasi retrieval terbatas.
- Metadata/source validators sudah ada di `lib/metadata-source.ts`.

Kesimpulan: raw RAG menarik untuk diimplementasikan bolak-balik, tetapi harus melalui metadata + risk + confidence, bukan dump MD mentah.

## Design principle

Hermes harus menjadi memory agent yang kuat:

1. Search evidence internal dulu.
2. Jika data kurang, auto panggil LLM besar.
3. Pisahkan label:
   - `data_project`
   - `metadata_raw_rag`
   - `llm_general`
   - `user_decision_pm`
4. Simpan hasil ke Postgre dengan confidence, source mix, risk, topic, dan status.
5. Query berikutnya recall memory dulu, lalu re-check hanya jika confidence rendah, expired, atau user challenge.

## Raw RAG implementation policy

| Mode | Kapan dipakai | Risk |
|------|---------------|------|
| Metadata only | Default boot / broad query | Low |
| Limited raw RAG | Query spesifik, topic jelas, source allowlisted | Medium |
| Full raw RAG | Tidak aktif default; hanya diagnostic/PM-approved | High |
| LLM synthesis | Saat evidence kurang atau public/trending query | Medium (harus dilabeli) |

## UI kebutuhan

Hermes butuh UI dashboard agar perkembangan terlihat, bukan cuma teks.

### Widgets minimal

| Widget | Isi |
|--------|-----|
| Coverage chart | topic/domain: smartpos, rbac, stock, payment, notification, laundry, restaurant, general |
| Confidence distribution | active knowledge by confidence bucket (0-40, 41-60, 61-80, 81-100) |
| Source mix | data_project vs raw_rag_metadata vs llm_general vs PM decision |
| Risk chart | low/medium/high/critical based on policy matrix |
| Memory reuse | rows reused_count > 0, top reused topics |
| Unknown queue | recent DOESNT_KNOW answers that need project mapping |
| Challenge queue | user challenges + superseded knowledge |
| Missing evidence | topic with LLM answer but no internal source |

### Before/after UI

| State | UI should show |
|-------|----------------|
| Before inject | many unknown/general, low project coverage, high LLM_general ratio |
| After LLM learning | more assistant_knowledge rows, faster memory hits, still labeled as LLM_general |
| After metadata/raw RAG integration | more data_project / metadata_raw_rag, lower unknown queue |
| After PM decisions | more canonical/PM decision source, lower uncertainty |

## Implementation candidates

| Priority | Item | Why |
|----------|------|-----|
| P0 | Add self-awareness mode (`KNOWS/PARTIALLY/DOESNT_KNOW/CHALLENGE/MEMORY_HIT`) to orchestrator result | Needed for matrix + UI |
| P0 | Store LLM general answers instead of skipping `general` | Current memory should learn public/general context |
| P0 | Auto LLM on unknown/off-topic, no refusal | Aligns blueprint |
| P1 | Add source_type/source_mix metadata in `assistant_knowledge` | UI chart needs it |
| P1 | Add `/api/analytics` dashboard endpoint | UI charts |
| P1 | Add raw RAG metadata coverage summary | Show whether MD is useful or risky |
| P2 | Full UI dashboard charts | Visual PM tracking |

## Risk note

This does not mean Hermes becomes an unrestricted general chatbot. It means Hermes can use LLM general knowledge as advisory memory while labeling it clearly and keeping PM as final gate.
