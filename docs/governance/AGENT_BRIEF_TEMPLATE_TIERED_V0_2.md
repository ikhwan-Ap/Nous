# Agent Brief Template — Tiered v0.2

Light (3 section): Mission, Scope, Evidence
Standard (5): Mission, Scope, Evidence, Review Routing, Verdict
Full (10): semua dari v0.1

Default tier: `standard` untuk mission medium/high risk. `light` untuk mission low risk. `full` untuk critical.

## Header (semua tier)

```txt
BRIEF: [Mission] | Tier: [light/standard/full] | Worker: [W-###/R-###]
```

## T1 — Light Tier (3 Sections, ~40-60 lines)

```
1. Mission (1 paragraph: PM command verbatim + role + expected output path)
2. Scope (2 lists: files to inspect, forbidden actions, stop conditions)
3. Evidence (checklist: L0 + L4 policy match, no prose)
```

## T2 — Standard Tier (5 Sections, ~80-120 lines)

```
1. Mission (PM command, role, phase gate)
2. Scope (in-scope, forbidden, stop conditions)
3. Evidence (L0/L1/L4 ladder with checkboxes)
4. Review Routing (template type, next reviewer, PM escalation triggers)
5. Handoff Format (output path + brief intake form)
```

## T3 — Full Tier (10 Sections, ~180-250 lines)

```
Sama v0.1 AGENT_BRIEF_TEMPLATE.md (10 sections complete).
```

## Tier Selection Rules

| Risk Level | Tier | Review Template | Max Workers |
|---|---|---|---|
| low | light | A (single review) | 2 |
| medium | standard | B (dual review) | 3 |
| high | standard or full | C (full chain) | 3-4 |
| critical | full | D (PM always) | 4+ |

C-014 adalah `high` risk — bisa pakai `standard` (rekomendasi) atau `full` (jika PM ingin completeness).

## Hermes Verdict

```txt
TIERED_TEMPLATE_V0_2_DRAFT
PHASE_4_RUNTIME_NOT_ENABLED
```
