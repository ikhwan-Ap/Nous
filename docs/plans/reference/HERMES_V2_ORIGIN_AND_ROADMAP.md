# Hermes v2 + Composer — Origin and Roadmap

Status: LIVING ROADMAP / REFERENCE — not an execution plan

> Living doc. PM (Ikhwan) kurang dokumentasi sehingga sering lupa apa yang sudah dilakukan.
> Ini BUKAN catatan sampingan -- ini SEBAB benda ini lahir. Tulis di sini biar tidak nguap.

## Origin (kenapa ada)
- SmartPOS = produk solo PM, develop sekitar 1 bulan, lalu DI-FREEZE.
- 2 minggu setelah SmartPOS jalan, lahir Composer plus Hermes v2.
- Pemicu: PM capek, tidak kuat, dan LUPA apa yang sudah dikerjakan (dokumentasi kurang).
- Hermes v2 = memori eksternal plus governance untuk 1 otak kelebihan beban,
  BUKAN enterprise knowledge-management untuk tim 500.
- Composer = tacit knowledge PM yang di-freeze jadi sistem: tiap policy gate,
  forbidden action, needs_pm_review = hasil error masa lalu. Biar agent tidak mengulang.

## Kenapa bentuknya begini
- parallel_composer_chain plus synthesize_with_role plus composer_chain = HASIL dari PM
  pernah coba tanpa composer, berakhir banyak metadata di-mapping manual. Sistematisasi.
- Aggregator pattern: 1 LLM besar (mahal) sebagai judge, sisanya murah. Ekonomi solo-dev.
- Token reduction NYATA dan sudah jauh lebih baik dari versi awal. Benchmark Graphify:
  302k words jadi 18k token per query = 22x (beberapa query 249x). Moat ekonomi.
- Self-evolving, graph-native, multi-project. SmartPOS = proving ground, bukan tujuan.

## Plot twist (posisi vs global)
- Jauh beda dari pasar sekarang. Kalau enterprise pasti sudah ada, tapi top-down/mahal/kaku.
  Punya PM bottom-up dari solo-dev-yang-lupa.
- Moat = AKUMULASI (graph plus evidence plus memory plus PM-override-as-signal), BUKAN kode.
  Graphify open-source (komoditas). Yang mahal ditiru: apa yang Hermes v2 lakukan DENGAN graph.
- Per-user accumulation = lock-in alami.

## Status (2026-06-21)
- Project HIDUP tapi PM sebut mangkrak/sampah/gak-proper: yang penting jadi,
  dokumentasi kurang, belum dirapikan karena fokus pindah-pindah.
- BUKAN untuk launching. Fokus utama tetap SmartPOS (biar kerja kantor gampang).
- PM PAKE Hermes Agent Nous (bukan Hermes v2 langsung) karena Hermes v2 masih belepotan,
  kalah jauh soal kosa-kata/bahasa/skill dibanding Hermes Agent Nous.
- Integrasi yang ada: n8n. Governance diakses via skill injection di Hermes Agent Nous (maksa).

## Cita-cita: saling berbagi (dua arah)
- Aggregator (LLM mahal) memberi reasoning/sintesis/judgment.
- Hermes v2 (substrat murah) memberi graph/memory/governance/"ini sudah pernah".
- Tiap putaran: substrat makin tebal (moat), aggregator makin murah dan akurat (tidak mengulang).
- Aturan kerja aman: agent BACA substrat (skill/memory/plan) DULU, kerja, lalu TULIS BALIK.
  Pelajaran hari ini: agent frontier yang tidak baca skill dulu = re-discover bug 30 menit.
  Itu BUKTI HIDUP kenapa benda ini perlu ada.

## "Tanpa inject tapi konek" (BESOK)
- Maunya: siapapun, model apapun, CLI apapun konek ke Hermes v2 TANPA skill injection.
- PM nolak MCP (sering timeout, semantic sempit). PM mau PRIVATE, butuh UANG.
- Provider-proxy: CLI set base URL, ke Hermes v2, optional inject, forward ke LLM, balik.
- KUNCI tenang: skill/kosa-kata/bahasa Nous di-inject di SISI CLIENT sebelum HTTP call.
  Hermes v2 terima prompt yang SUDAH packed. Mode 1 passthrough = output identik. Nous tetap Nous.
- Mode: 1 passthrough (0 risiko) / 2 append-graph / 3 replace-evidence (50k jadi 2k) / 4 pre-gate.
- Risk: tool-call schema passthrough byte-by-byte; SSE chunk demi chunk; latency di bawah 100ms;
  Hermes v2 down maka CLI fallback base URL.
- Business: simpan API key di Hermes v2 = proxy plus revenue; BYOK = subscription governance.
- Verifikasi murah: Mode 1 sekitar 50 baris, test 1 minggu, pastikan Nous identik, baru Mode 2-4.

## Roadmap revenue (bintang-bintang)
- Fase 1 internal multi-device: OpenAI-compatible facade; API key per-device; sync Postgres;
  test sendiri laptop plus HP plus VPS lewat 3 CLI beda.
- Fase 2 paid early-access: adapter slim per CLI; 5-10 user; BYOK only.
- Fase 3 broad opsional: marketing, docs, free tier.
- SmartPOS revenue dulu (5-20 user cukup) untuk danai Hermes v2 bertahap.
- Game-changer Graphify untapped (lihat skill graphify-code-graph): watch, hook install,
  affected/explain, merge-graphs plus global add (cross-project super-graph multi-device),
  export callflow-html, benchmark.

## Anti-pikun
- "PASS tsc/scanner" bukan berarti done. UI/UX runtime beda layer. Verify sebagai user nyata.
- Naming: Hermes Agent (Nous runtime) vs Hermes v2 (produk PM) vs Hermes-Nous (model). Rename besok.
