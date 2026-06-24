# 00 — Hermes Overview

## Definisi

Hermes adalah **Project Operating System** untuk mengatur agent, risiko, keputusan, aktual progress, dokumentasi, dan approval.

Hermes bukan sekadar RAG chatbot. Hermes adalah sistem yang:

- menyimpan konteks proyek,
- membaca rencana dan aktual progress,
- mendeteksi drift dan risiko,
- mengatur agent,
- menyiapkan brief,
- meminta approval untuk area kritis,
- membuat action plan,
- mencatat feedback,
- dan mengkalibrasi policy secara terkendali.

## Masalah yang diselesaikan

```txt
1. AI/agent sering lupa konteks.
2. Dokumentasi sering busuk / tidak update.
3. Rencana dan aktual kode sering berbeda.
4. Risk baru terlihat setelah proyek meledak.
5. Agent sering over-scope.
6. PM/owner terlalu capek jadi pusat memori.
7. Banyak keputusan lisan tidak tercatat.
8. Banyak warning tapi tidak ada action.
9. Banyak log/diff/test noise yang membuang token.
10. Butuh approval gate sebelum agent menyentuh area kritis.
```

## High-level Architecture

```txt
Raw Sources
→ Universal Noise Filter
→ Raw Sensors
→ Project Event Store
→ Projection Layer
   - Hot State / Redis
   - Canonical State / Postgres
   - Analytical State
→ Analyzer Layer
→ Event Loop Guard
→ Hermes CNS
→ Policy / Trust / Conflict Resolver
→ Approval Gate
→ Action Queue
→ Action Brain
→ Audit Log
→ Feedback Brain
→ Draft Policy / Trust Updates
```

## Tujuan MVP

Hermes MVP tidak perlu langsung menjadi sistem multi-agent penuh. Target awal:

```txt
1. Markdown project memory.
2. Telegram commands.
3. Task ledger.
4. Decision log.
5. Risk register.
6. Agent brief generator.
7. Manual approval gate.
```

## Tujuan versi production-grade

```txt
1. Event-driven project intelligence.
2. CNS / Central Nervous System sebagai pengambil keputusan final.
3. Hot Projection untuk incident response cepat.
4. Canonical Project State sebagai source of truth operasional.
5. Risk Brain berbasis plan vs actual.
6. Action Brain yang tunduk pada approval.
7. Feedback Governance yang tidak merusak policy.
```
