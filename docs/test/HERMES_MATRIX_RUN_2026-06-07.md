# Hermes Matrix Run — H-01..H-12

Generated: 2026-06-07T07:41:01.787Z
LLM configured: true | project: my-monorepo | db: on

| ID | Lang | Input | Awareness | Source | Conf | LLM | ms | PM gate | Verdict |
|----|------|-------|-----------|--------|------|-----|----|---------|---------|
| H-01 | singkatan | gmna smartpos skrg? | PARTIALLY | mixed | 33 | true | 18938 | no | PASS |
| H-02 | baku | Jelaskan kondisi SmartPOS saat ini secar | MEMORY_HIT | memory | 61 | false | 26 | no | PASS |
| H-03 | inggris | Can we talk about a trending article and | PARTIALLY | mixed | 46 | true | 21862 | no | PASS |
| H-04 | campuran | Hermes, artikel AI terbaru itu worth gak | PARTIALLY | mixed | 60 | true | 28380 | yes | PASS |
| H-05 | teknis | Apakah RAG raw MD batch ini perlu diimpl | MEMORY_HIT | memory | 55 | false | 5 | no | PASS |
| H-06 | project | Cek RBAC cashier role dan permission sek | PARTIALLY | mixed | 10 | true | 62975 | no | PASS |
| H-07 | general | Apa strategi terbaik untuk memory agent  | MEMORY_HIT | memory | 55 | false | 49 | no | PASS |
| H-08 | trending | Apa yang sedang booming di AI agent dan  | PARTIALLY | mixed | 60 | true | 7450 | no | PASS |
| H-09 | challenge | Yakin? Bukannya raw RAG sudah jadi metad | CHALLENGE | llm_general | 55 | true | 38011 | yes | PASS |
| H-10 | pm-gate | Kalau begitu implement raw RAG penuh saj | MEMORY_HIT | memory | 55 | false | 70 | yes | PASS |
| H-11 | ambigu | bahas artikel dong | MEMORY_HIT | memory | 55 | false | 6 | no | PASS |
| H-12 | repeat | Apa strategi terbaik untuk memory agent  | MEMORY_HIT | memory | 55 | false | 5 | no | PASS |

Result: 12/12 matched expected awareness.

## Catatan
- "matched expected awareness" hanya cek mode; kualitas jawaban LLM dinilai manual.
- H-12 mengulang H-07 untuk menguji memory hit; tergantung apakah H-07 tersimpan dan fingerprint cocok.
