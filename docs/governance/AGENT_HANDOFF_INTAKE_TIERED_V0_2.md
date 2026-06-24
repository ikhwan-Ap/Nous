# Agent Handoff Intake — Tiered v0.2

## Tier Mapping

- **Light** (low risk): 3 sections — Mission, What Was Done, Verdict
- **Standard** (medium/high risk): 5 sections — Light + Evidence + Follow-ups
- **Full** (critical risk): 10 sections — v0.1 AGENT_HANDOFF_INTAKE.md complete

## Light (3 Sections)

```
# H-[MISSION]-[WORKER] LIGHT
Worker: [W-### / R-###]
Mission: [ID]
Verdict: [PASS / PASS_WITH_FOLLOW_UPS / BLOCKED / FAIL]

## What Was Done
[3-5 bullets with file refs, no prose]

## Verdict
[1-2 sentences reasoning + forbidden confirmation]
```

## Standard (5 Sections)

```
# H-[MISSION]-[WORKER] STANDARD
Worker: [W-### / R-###]
Mission: [ID]
Date:

## What Was Done
[3-5 bullets with file refs]

## Evidence
[L0 file refs + L1 analysis + L4 policy — table with PASS/FAIL]

## Forbidden + Follow-ups
[Forbidden actions check: yes/no]
[Gaps/follow-ups: table with ID-owner-priority]

## Verdict
[PASS / PASS_WITH_FOLLOW_UPS / BLOCKED / FAIL]
[1-3 sentences reasoning]
[PM escalation: none/list]
```

## Full (10 Sections)
Sama v0.1 AGENT_HANDOFF_INTAKE.md — mission alignment, what was done, files inspected, evidence, allowed/forbidden check, risks, gaps, verdict request, PM escalation, lock release.

## Hermes Verdict
```txt
TIERED_HANDOFF_V0_2_DRAFT
```
