# Hermes Architecture Pack v3.5

Hermes adalah **Project Operating System** untuk agent orchestration, project memory, risk intelligence, approval gate, action planning, dan feedback governance.

Paket ini berisi rancangan lengkap Hermes v3.5:

- Event-driven architecture
- Universal Noise Filter
- Project Event Store
- Hot / Normal / Slow Projection
- Canonical Project State
- Risk Brain
- Evidence Quality Brain
- Complexity Brain
- Forecast Brain
- CNS / Central Orchestrator
- Policy Engine
- Human Approval Gate
- Action Brain
- Feedback Governance
- Mermaid diagrams
- YAML policy examples
- Event/state schema examples
- Roadmap implementasi
- Telegram command draft

## Struktur

```txt
hermes-architecture-pack/
├─ README.md
├─ docs/hermes/
│  ├─ 00_OVERVIEW.md
│  ├─ 01_CORE_PRINCIPLES.md
│  ├─ 02_COMPONENTS.md
│  ├─ 03_EVENT_MODEL.md
│  ├─ 04_STATE_MODEL.md
│  ├─ 05_CNS_ORCHESTRATOR.md
│  ├─ 06_RISK_MANAGEMENT.md
│  ├─ 07_ACTION_BRAIN.md
│  ├─ 08_FEEDBACK_GOVERNANCE.md
│  ├─ 09_SLA_PROJECTION.md
│  ├─ 10_ROADMAP.md
│  ├─ 11_TELEGRAM_COMMANDS.md
│  ├─ 12_SMARTPOS_ADAPTER.md
│  ├─ diagrams/
│  └─ examples/
├─ config/
│  ├─ hermes.project.example.yaml
│  ├─ risk-rules.example.yaml
│  ├─ analyzer-subscriptions.example.yaml
│  └─ policy-governance.example.yaml
├─ db/
│  └─ schema.sql
├─ scripts/hermes/
│  ├─ telegram-assistant.ts   # active controller (grammy)
│  ├─ noise-filter.stub.ts
│  ├─ projector.stub.ts
│  └─ event-types.ts
└─ templates/
   ├─ AGENT_BRIEF_TEMPLATE.md
   ├─ RISK_REPORT_TEMPLATE.md
   └─ ACTION_PLAN_TEMPLATE.md
```

## Cara mulai paling realistis

1. Salin folder `docs/hermes` ke repo proyek.
2. Isi `ACTIVE_STATE`, `FINAL_DECISIONS`, dan `RISK_REGISTER` sesuai proyek.
3. Pakai `config/risk-rules.example.yaml` sebagai rule awal.
4. Jalankan Hermes MVP hanya sebagai Telegram + Markdown memory terlebih dulu.
5. Baru naik ke Event Store + Projection + CNS setelah stabil.

## Prinsip penting

Hermes bukan AI yang bebas mengeksekusi. Hermes adalah sistem saraf proyek:

```txt
Raw Sources
→ Universal Noise Filter
→ Raw Sensors
→ Project Event Store
→ Projection Layer
→ Analyzer Layer
→ Event Loop Guard
→ CNS / Orchestrator
→ Policy / Trust / Conflict Resolver
→ Approval Gate
→ Action Queue
→ Action Brain
→ Audit Log
→ Feedback Brain
→ Draft Policy Updates
```

