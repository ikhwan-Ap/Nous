# Hermes Topic Series — Index

Folder ini berisi dokumen **TOPIK** (analisis-only, plan, decision-rationale) yang dipakai sebagai bahan diskusi PM ↔ agent sebelum dieksekusi.

Berbeda dari:
- `docs/plans/` = implementation plan (sesudah PM approve)
- `docs/handoffs/` = post-action record
- `topic/` = **forum diskusi** terstruktur **sebelum** plan dibuat

## Identity Lock (Anti-Drift)

Hermes & Hermes-runtime adalah **personal tool PM untuk membantu mengerjakan banyak project**. Bukan SaaS. Bukan service untuk orang lain. SaaS = SmartPOS (produk PM yang dijual).

Tujuan utama Hermes: **anti-drift guardian untuk LLM besar**.

Lihat `HERMES_TOPIC_2_ANTI_DRIFT_GUARDIAN.md` untuk identity lock detail.

## Konvensi Penamaan

```
HERMES_TOPIC_<id>_<short-slug>.md
```

## Folder Structure

- Root `topic/` = original topics
- `topic/adjustment-topic/` = follow-up audits, reviews, and adjustment topics spawned from original topics

## Status Topik

| ID | Title | Status | Decision |
|----|-------|--------|----------|
| TOPIC-0 | Project Context Isolation (Telegram ↔ Dashboard ↔ n8n) | IMPLEMENTED Phase 1-3 | Typecheck PASS |
| TOPIC-1 | Composer Paradigm: Engine vs LLM-Replacement vs Metadata | IN-ANALYSIS | Pending PM Q1-Q4 |
| TOPIC-2 | Hermes Identity: Anti-Drift Guardian (bukan SaaS) | LOCKED | Identity confirmed |
| TOPIC-3 | Composer Flow Detail (e2e) | DRAFT placeholder | — |
| TOPIC-4 | Boundary Nous vs Hermes (audit posture leak) | DRAFT placeholder | — |
| TOPIC-5 | Composer Rev A0-A12 gap audit | DRAFT placeholder | — |
| TOPIC-6 | Phase 4 Runtime Enablement | DRAFT placeholder | — |
| TOPIC-7 | Learning Loop n8n poisoning risk | DRAFT placeholder | — |
| TOPIC-8 | tenant_assistant / C-016 (SmartPOS execution backlog) | DRAFT placeholder | — |
| TOPIC-9 | ECC Feature Adoption (Claude Code → Hermes v2) | IN-ANALYSIS | Awaiting PM Q1-Q4 |
| TOPIC-9B | [adjustment-topic] ECC Adoption (TOPIC-9) Review & Audit | IN-ANALYSIS | Awaiting PM Q1-Q3 |
| TOPIC-10 | Repository Structure Audit & Cleanup | IN-ANALYSIS | Awaiting PM Q1-Q4 |
| TOPIC-10A | [adjustment-topic] Repo Structure Audit Review | IN-ANALYSIS | Awaiting PM Q1-Q3 |
| TOPIC-11 | Swarm Coordinator (Hermes-native multi-agent layer) | IN-ANALYSIS | Awaiting PM Q1-Q4 |
| TOPIC-11A | [adjustment-topic] Parallel Composer Chain Deep Audit | IN-ANALYSIS | Awaiting PM Q1-Q3 |
| TOPIC-11B | [adjustment-topic] Task-Level Swarm Deep Audit | IN-ANALYSIS | Awaiting PM Q1-Q3 |
| TOPIC-12 | Architecture Flow (PostgreSQL vs Graphify vs Server) | REFERENCE | — |
| TOPIC-12A | [adjustment-topic] Architecture Flow Review | IN-ANALYSIS | Awaiting PM Q1-Q3 |
| TOPIC-13 | Code Quality Audit (lib/ modules) | COMPLETE | Score 7/10, no blockers |
| TOPIC-13A | [adjustment-topic] Code Quality Audit Review | IN-ANALYSIS | Awaiting PM Q1-Q3 |
| TOPIC-14 | ECC Role Catalog → Hermes Mapping | REFERENCE | Roles mapped, skills added |
| TOPIC-14A | [adjustment-topic] ECC Role Catalog Review | IN-ANALYSIS | Awaiting PM Q1-Q3 |
| TOPIC-15 | Skill Gap Audit & Per-Role Skill Packs | IN_PROGRESS | Skill inventory + gaps |
| TOPIC-15A | [adjustment-topic] Skill Gap Audit Review | IN-ANALYSIS | Awaiting PM Q1-Q3 |
| TOPIC-16 | Unified Orchestrator (parallel_composer_chain + forensics merge) | DECISION_NEEDED | Awaiting PM Q1-Q3 |
| TOPIC-16A | [adjustment-topic] Unified Orchestrator Review | IN-ANALYSIS | Awaiting PM Q1-Q3 |

## Status Lifecycle

```
DRAFT → IN-ANALYSIS → PLAN_APPROVED → EXECUTING → CLOSED
                          ↘ BLOCKED (escalate)
                          ↘ NEEDS_REVISION (back to IN-ANALYSIS)
```

## Rules

1. **One file per topic**. Tidak boleh ada topic yang menulis ulang topic lain.
2. **Cross-reference**: pakai relative path.
3. **Status field WAJIB ada** di setiap file.
4. **Acceptance criteria WAJIB ada** untuk topic yang akan dieksekusi.
5. **Diskusi PM** dicatat di section `Decision Required` atau `PM Final Gate`.
6. Setelah topic selesai → status `CLOSED`, link ke handoff yang dihasilkan.
7. Jangan hapus topic yang sudah ada. Yang sudah CLOSED tetap di repo sebagai authority.

## Cara Pakai Folder Ini

1. PM/Architect kasih dorongan "saya butuh diskusi tentang X" → buat `HERMES_TOPIC_<N>_<slug>.md` dengan status `DRAFT`.
2. Agen tulis analisis evidence-based di topic doc.
3. PM review + kasih decision (`PLAN_APPROVED` / `BLOCKED` / `NEEDS_REVISION`).
4. Setelah `PLAN_APPROVED` → buat plan di `docs/plans/`, eksekusi, lalu handoff di `docs/handoffs/`.
5. Status topic → `CLOSED` setelah handoff selesai.

## Hubungan dengan Authority Lain

- **`FINAL_DECISIONS.md`** = decisions yang sudah diambil PM (DEC-001..DEC-N). Topic boleh mereferensi DEC-* tapi tidak boleh mengubahnya.
- **`docs/plans/`** = implementation plan setelah topic disetujui PM.
- **`docs/handoffs/`** = post-action record (apa yang sudah dikerjakan).
- **`audit/ledger.jsonl`** = audit immutable.

---

**Maintainer**: PM
**Last updated**: 2026-07-01
