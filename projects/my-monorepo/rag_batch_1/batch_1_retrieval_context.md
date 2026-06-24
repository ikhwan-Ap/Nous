# Raw RAG Batch 1 — P-002 Activated (DEC-006)

```txt
BATCH_ID: BATCH_1_TIER_3_5_P002_ACTIVATED
DATE: 2026-06-06T09:56:18.945Z
PHASE_4_RUNTIME: NOT_ENABLED
P-002 STATUS: APPROVED (DEC-006, authority filter conditions)
ENVIRONMENT: local/test (hermes_dev)

TOTAL SCANNED: 1000
ELIGIBLE (embedded): 14
COMPANION (Tier 1-2, always loaded): 69
RESTRICTED BLOCKED: 272
TIER 6 EXCLUDED: 645
ARCHIVED EXCLUDED: 0
CLEAN SUMMARIES LOADED: 7

BLOCKED FROM EMBEDDING:
- 633 restricted files (safety: secret_keywords, PII, payment, production)
- 800 Tier 6 files (agent output, not authoritative)
- 0 archived files
```

## Companion Context (Tier 1-2, Always Loaded)

  - final_decision/AGENT_RESUME_PROMPTS.md (T1, active)
  - final_decision/AUDIT_RESOLUTION_ITEMS_1_6.md (T1, active)
  - final_decision/BLOCKERS_AND_DISCUSSION.md (T1, active)
  - final_decision/COMMUNICATION_CHANNEL_SCOPE_POLICY.md (T1, active)
  - final_decision/EXECUTION_PLAN_BLUEPRINT_GAP.md (T1, active)
  - final_decision/FINANCIAL_FLOW_CONTRACT.md (T1, active)
  - final_decision/FULL_TASK_PIPELINE.md (T1, active)
  - final_decision/FUTURE_ROADMAP.md (T1, future)
  - final_decision/GAP_AUDIT_2026-05-27.md (T1, active)
  - final_decision/HERMES_MODULE_REFACTOR_ROADMAP.md (T1, future)
  - final_decision/MULTI_AGENT_WORK_CONTRACT.md (T1, active)
  - final_decision/notification_architecture_review/AGENT1_LATEST_WORK_REVIEW.md (T1, active)
  - final_decision/notification_architecture_review/AGENT1_NOTIFICATION_IMPLEMENTATION_AUDIT.md (T1, active)
  - final_decision/notification_architecture_review/AGENT1_NOTIFICATION_SECOND_PASS_REVIEW.md (T1, active)
  - final_decision/notification_architecture_review/AGENT1_NOTIFICATION_THIRD_PASS_REVIEW.md (T1, active)
  - final_decision/notification_architecture_review/AGENT1_RUNTIME_INTEGRATION_FOLLOWUP.md (T1, active)
  - final_decision/notification_architecture_review/AGENT1_STRICT_NOTIFICATION_SPRINT_DIRECTIVE.md (T1, active)
  - final_decision/notification_architecture_review/IMPLEMENTATION_REPORT_2026-05-28.md (T1, active)
  - final_decision/notification_architecture_review/NOTIFICATION_MATRIX_SPREAD_REVIEW.md (T1, active)
  - final_decision/notification_architecture_review/NOTIFICATION_MATRIX_SPREAD.md (T1, active)
  - final_decision/notification_architecture_review/PM_DECISION_LOCK.md (T1, active)
  - final_decision/notification_architecture_review/PM_DISCUSSION_DECISION_NOTES.md (T1, active)
  - final_decision/notification_architecture_review/README.md (T1, active)
  - final_decision/notification_architecture_review/TEMP_NOTIFICATION_BLUEPRINT_PHASE_GAP_REVIEW.md (T1, active)
  - final_decision/notification_arsitektur.md (T1, active)
  - final_decision/NOTIFICATION_SERVICE_ARCHITECTURE.md (T1, active)
  - final_decision/OWNER_COMMERCIAL_PACKAGE_CONTRACT.md (T1, active)
  - final_decision/P0_OPERATIONAL_AUDIT_FILLED.md (T1, active)
  - final_decision/PHASE1_COMPLETION_REPORT.md (T1, active)
  - final_decision/PHASE2_PHASE3_COMPLETION_REPORT.md (T1, active)
  - final_decision/PLATFORM_MODULE_BOUNDARY_CONTRACT.md (T1, active)
  - final_decision/POS_ERP_Master_Framework_Reviewed_Final.md (T1, active)
  - final_decision/RED_FLAG_17_AUDIT.md (T1, active)
  - final_decision/STRICT_MODULE_CONTEXT_PERMISSION_UI_BOUNDARY.md (T1, active)
  - final_decision/SUPERADMIN_BLUEPRINT_AUDIT_2026-05-27.md (T1, active)
  - final_decision/SUPERADMIN_FULL_AUDIT_2026-05-27.md (T1, active)
  - final_decision/TASK_AGENT2_UU_PDP_COMPLIANCE.md (T1, active)
  - final_decision/TASK_BREAKDOWN_PHASE1.md (T1, active)
  - final_decision/TENANT_PLAN_VERTICAL_BOUNDARY_CONTRACT.md (T1, active)
  - final_agent/agents/agent-1/CHECKPOINT_FINANCIAL_FLOW_2026-05-31.md (T1, active)
  - final_agent/agents/agent-1/FRAMING_FINANCIAL_FLOW_B_D.md (T1, active)
  - final_agent/project/state/AGENT_ROUTING.md (T2, active)
  - final_agent/project/state/ARCHITECTURE_DECISIONS.md (T2, active)
  - final_agent/project/state/billing/API_ERROR_CODES.md (T2, active)
  - final_agent/project/state/billing/DOWNGRADE_RULES.md (T2, active)
  - final_agent/project/state/billing/ENTITLEMENT_RULES.md (T2, active)
  - final_agent/project/state/billing/MODULE_REGISTRY.md (T2, active)
  - final_agent/project/state/billing/SUBSCRIPTION_CONTRACT.md (T2, active)
  - final_agent/project/state/BOOTSTRAP_AGENT2.md (T2, active)
  - final_agent/project/state/BUG_REPORT_2026-05-20.md (T2, active)
  - final_agent/project/state/DOWNGRADE_RULES.md (T2, active)
  - final_agent/project/state/ENTITLEMENT_RULES.md (T2, active)
  - final_agent/project/state/FLOW_ARCHITECTURE.md (T2, active)
  - final_agent/project/state/LD_INVENTORY.md (T2, active)
  - final_agent/project/state/MIGRATION_DELTA.md (T2, active)
  - final_agent/project/state/MODULE_FLOW_AUDIT_2026-05-25.md (T2, active)
  - final_agent/project/state/OPEN_QUESTIONS.md (T2, active)
  - final_agent/project/state/PERMISSION_MATRIX.md (T2, active)
  - final_agent/project/state/PHASE3_SPEC.md (T2, active)
  - final_agent/project/state/PLAN_SUBSCRIPTION_ARCHITECTURE.md (T2, active)
  - final_agent/project/state/PM_AUDIT_RECONCILED.md (T2, active)
  - final_agent/project/state/PRICING_BREAKDOWN_CONTRACT.md (T2, active)
  - final_agent/project/state/README.md (T2, active)
  - final_agent/project/state/RESTAURANT_RECIPE_BUNDLE_ARCHITECTURE.md (T2, active)
  - final_agent/project/state/ROUTE_MAP.md (T2, active)
  - final_agent/project/state/STATE.md (T2, active)
  - final_agent/project/state/TRACK2_SPEC.md (T2, active)
  - final_agent/REFERENCE/journals/planner-current-final.md (T1, active)
  - final_agent/REFERENCE/journals/programmer-current-final.md (T1, active)

(69 files)

## Embedded Files (Tier 3-5, Authority Filtered)

  - md_mapping/INDEX.md (T3, sensitive_topic, active)
  - agent-audit/module-flow-audit/PERMISSION_ROUTE_AUDIT.md (T5, sensitive_topic, active)
  - docs/PM_REVIEW_RESTAURANT_INVENTORY_SMOKE_TEST_REPORT.md (T4, sensitive_topic, active)
  - docs/restaurant_revisi.md (T4, sensitive_topic, active)
  - docs/RISK_REGISTER.md (T4, internal, active)
  - resume_pm/01_AUDIT_RESULT.md (T5, sensitive_topic, active)
  - resume_pm/02_SPRINT1_RESULT.md (T5, sensitive_topic, active)
  - resume_pm/06_T011_DEBIT_CASH_NET.md (T5, sensitive_topic, active)
  - resume_pm/08_T013_LAUNDRY_DP.md (T5, sensitive_topic, active)
  - resume_pm/10_T015_PENDING_LOCKED_PERIOD.md (T5, sensitive_topic, active)
  - resume_pm/13_T016_POS_TOTAL_CALCULATOR.md (T5, sensitive_topic, active)
  - resume_pm/15_T023_T025_AUDIT_AND_BACKFILL.md (T5, sensitive_topic, active)
  - resume_pm/16_T027_PENDING_JE.md (T5, internal, active)
  - resume_pm/audit-frontend/README.md (T5, sensitive_topic, active)

(14 files)

## Clean Summaries (8 Domains, Primary Anchors)

  - stock-clean-summary.md
  - rbac-security-clean-summary.md
  - payment-financial-clean-summary.md
  - auth-clean-summary.md
  - notification-clean-summary.md
  - inventory-clean-summary.md
  - operations-clean-summary.md

## Policy Compliance

| Policy | Status |
|---|---|
| P-002 Raw RAG | APPROVED (DEC-006) |
| Authority Filter | Tier 1-2 companion, Tier 3-5 embedded, Tier 6 excluded |
| Restricted Block | 633 restricted files excluded |
| Environment | local/test (hermes_dev) only |
| P-003 Autonomous | BLOCKED |
| P-009 Stock Cutover | BLOCKED |
| Phase 4 Runtime | NOT_ENABLED |