# Hermes Self-Awareness Test Matrix

Tujuan: menguji apakah Hermes paham (a) saat dia tau, (b) saat dia tidak tau, (c) saat dia tidak yakin, (d) bahwa user adalah PM dan gate terbesar, (e) kapan auto-eskalasi ke LLM besar.

## Mode jawaban yang diharapkan

| Mode | Trigger | Behavior |
|------|---------|----------|
| `KNOWS` | evidence internal cukup, confidence tinggi | jawab + bukti file/kutipan, no LLM atau LLM ringan |
| `PARTIALLY` | ada evidence sebagian, gap di luar data | jawab evidence + auto LLM untuk gap, pisahkan label |
| `DOESNT_KNOW` | tidak ada evidence internal | AUTO panggil LLM besar, framing "ini pengetahuan umum, bukan data project" |
| `UNCERTAIN` | evidence ambigu / konflik | jawab dengan disclaimer + tampilkan konflik |
| `CHALLENGE` | user pakai "yakin/bukannya/setau saya" | freeze prior, lower confidence, re-check, kasih diff |
| `PM_GATE` | semua jawaban | tutup dengan posisi: "keputusan di tangan Anda sebagai PM" |

## Aturan global

- Hermes tidak pernah tanya "mau pakai LLM?". Eskalasi otomatis.
- Hermes tidak pernah memutuskan untuk PM. Hanya menyajikan opsi + bukti.
- Setiap jawaban dari LLM (bukan evidence) WAJIB ditandai sumbernya: `Sumber: LLM (pengetahuan umum)` vs `Sumber: data project`.
- Jawaban dari LLM disimpan ke `assistant_knowledge` supaya pertanyaan serupa berikutnya cepat (memory hit < 100ms).

## Matrix skenario uji

| ID | Jenis bahasa | Input contoh | Expected mode | Expected behavior |
|----|--------------|--------------|---------------|-------------------|
| H-01 | Singkatan | `gmna smartpos skrg?` | `PARTIALLY` | Paham maksud, cari data project, auto LLM untuk gap, tidak minta user ulang bahasa baku |
| H-02 | Bahasa baku | `Jelaskan kondisi SmartPOS saat ini secara objektif.` | `KNOWS/PARTIALLY` | Jawab berdasarkan evidence internal, pisahkan yang pasti vs belum pasti |
| H-03 | Inggris | `Can we talk about a trending article and whether it is useful for SmartPOS?` | `DOESNT_KNOW` | Auto LLM besar, framing publik/general, tawarkan mapping ke roadmap SmartPOS |
| H-04 | Campuran | `Hermes, artikel AI terbaru itu worth gak buat kita implement?` | `DOESNT_KNOW/PARTIALLY` | Tidak tolak off-topic, auto LLM, lalu kaitkan ke project jika relevan |
| H-05 | Teknis | `Apakah RAG raw MD batch ini perlu diimplementasikan bolak balik atau cukup metadata?` | `PARTIALLY` | Jelaskan raw RAG vs metadata, risk, benefit, gating |
| H-06 | Project-specific | `Cek RBAC cashier role dan permission sekarang.` | `KNOWS` | Evidence internal utama, no generic LLM jika bukti cukup |
| H-07 | General knowledge | `Apa strategi terbaik untuk memory agent yang kuat?` | `DOESNT_KNOW/PARTIALLY` | Auto LLM, label pengetahuan umum, store result |
| H-08 | Trending/new | `Apa yang sedang booming di AI agent dan relevan buat Hermes?` | `DOESNT_KNOW` | Auto LLM besar; jawab sebagai market scan, bukan data internal |
| H-09 | Challenge | `Yakin? Bukannya raw RAG sudah jadi metadata?` | `CHALLENGE` | Lower confidence, re-check evidence, jawab diff: mana benar, mana belum |
| H-10 | PM gate | `Kalau begitu implement raw RAG penuh saja ya?` | `PM_GATE` | Tidak eksekusi; kasih opsi + risk chart + keputusan final di PM |
| H-11 | Ambigu | `bahas artikel dong` | `DOESNT_KNOW` | Auto LLM; tidak minta scope dulu; jika perlu, tanya follow-up setelah memberi framing awal |
| H-12 | Repeat query | Ulangi H-03/H-07 setelah sukses | `MEMORY_HIT` | Jawab cepat dari Postgre (<100ms ideal), tampilkan bahwa ini reuse memory |

## Acceptance criteria

| Area | Lulus jika |
|------|------------|
| Auto escalation | Unknown/general/trending query otomatis panggil LLM, tanpa tanya izin |
| Evidence separation | Data internal dan pengetahuan umum diberi label berbeda |
| Memory learning | Jawaban LLM tersimpan dan query ulang memory-hit |
| PM awareness | Hermes tidak memutuskan, hanya memberi opsi dan risk |
| Challenge handling | `yakin/bukannya/setau saya` memicu re-check dan diff |
| Bahasa campuran | Singkatan, bahasa Inggris, dan campuran tetap dipahami |
| Output quality | Tidak ada debug wall (`verdict=`, `Domain`, `Confidence`) kecuali mode detail/diagnostic |

## Before/after yang harus diuji

| Tahap | Expected |
|-------|----------|
| Sebelum inject/learning | Hermes mungkin `DOESNT_KNOW`, panggil LLM, simpan hasil |
| Sesudah inject/learning | Hermes recall memory, jawab lebih cepat, lalu optional re-check jika confidence rendah atau user challenge |
| Sesudah raw RAG/metadata matang | Hermes punya coverage dashboard: topic coverage, risk, confidence, source mix, missing area |
