# T-016 Batch 500 Metadata Trial

## Status

```txt
BATCH_500_COMPLETED_METADATA_ONLY
```

## Scope

```txt
No raw RAG indexing.
No Postgre import.
No app code change.
Metadata classification only.
Manual boot allowlist overrides automatic default classification.
```

## Summary

Total files classified: 500

| Metric | Count |
|---|---:|
| allow_default | 7 |
| allow_task_specific | 362 |
| block_default | 131 |
| restricted | 324 |
| sensitive_topic | 80 |
| internal | 96 |
| active | 283 |
| archived | 130 |
| future | 77 |
| stale | 0 |
| context_only | 10 |

## Category Counts

```json
{
  "reference": 175,
  "tracker": 132,
  "decision": 59,
  "runbook": 1,
  "audit": 57,
  "explanation": 76
}
```

## Safety Category Counts

```json
{
  "secret_keywords": 183,
  "customer_or_personal_data": 208,
  "production_sensitive": 275,
  "payment_sensitive": 294
}
```

## Metadata Table

| # | Path | Lifecycle | Authority | Sensitivity | Retrieval | Domains |
|---:|---|---|---:|---|---|---|
| 1 | `md_mapping/ACTION_ITEM_CLASSIFICATION.md` | active | 3 | restricted | allow_task_specific | mapping |
| 2 | `md_mapping/ACTION_ITEMS.md` | active | 3 | restricted | allow_task_specific | mapping |
| 3 | `md_mapping/ACTIVE.md` | active | 3 | restricted | allow_task_specific | mapping |
| 4 | `md_mapping/AGENT_MANIFEST.md` | active | 3 | restricted | allow_task_specific | agent,mapping |
| 5 | `md_mapping/ARCHIVED.md` | archived | 3 | restricted | block_default | mapping |
| 6 | `md_mapping/AUTHORITY_ORDER.md` | active | 3 | restricted | allow_default | auth,security,mapping |
| 7 | `md_mapping/BUG_STATUS_UPDATE.md` | active | 3 | restricted | allow_task_specific | mapping |
| 8 | `md_mapping/CONFLICT_MATRIX.md` | active | 3 | restricted | allow_default | mapping |
| 9 | `md_mapping/CROSS_REFERENCE.md` | active | 3 | restricted | allow_task_specific | mapping |
| 10 | `md_mapping/DECISION_LOG_ADR.md` | active | 3 | restricted | allow_task_specific | mapping |
| 11 | `md_mapping/DIATAXIS.md` | active | 3 | restricted | allow_task_specific | mapping |
| 12 | `md_mapping/HERMES_CONTEXT.md` | active | 3 | restricted | allow_default | mapping |
| 13 | `md_mapping/INDEX.md` | active | 3 | sensitive_topic | allow_default | mapping |
| 14 | `md_mapping/INTEGRATION.md` | active | 3 | restricted | allow_task_specific | mapping |
| 15 | `md_mapping/MODULE_DEPENDENCY.md` | active | 3 | restricted | allow_task_specific | mapping |
| 16 | `md_mapping/PHASE_0_VERIFICATION.md` | active | 3 | restricted | allow_task_specific | mapping |
| 17 | `md_mapping/REMINDER.md` | active | 3 | restricted | allow_task_specific | mapping |
| 18 | `md_mapping/RETRIEVAL_ALLOWLIST.md` | active | 3 | restricted | allow_default | mapping |
| 19 | `md_mapping/RETRIEVAL_GOVERNANCE.md` | active | 3 | restricted | allow_default | mapping |
| 20 | `md_mapping/RUNBOOK.md` | active | 3 | restricted | allow_task_specific | mapping |
| 21 | `md_mapping/SUMMARY.md` | active | 3 | restricted | allow_task_specific | mapping |
| 22 | `md_mapping/TIMELINE.md` | active | 3 | restricted | allow_task_specific | mapping |
| 23 | `md_mapping/UNDOCUMENTED_MODULES.md` | active | 3 | restricted | allow_task_specific | mapping |
| 24 | `md_mapping/UNMAPPED.md` | active | 3 | internal | block_default | mapping |
| 25 | `md_mapping/VERIFICATION.md` | active | 3 | restricted | allow_default | mapping |
| 26 | `md_mapping/WHY.md` | active | 3 | restricted | allow_task_specific | mapping |
| 27 | `final_decision/AGENT_RESUME_PROMPTS.md` | active | 1 | sensitive_topic | allow_task_specific | agent |
| 28 | `final_decision/AUDIT_RESOLUTION_ITEMS_1_6.md` | active | 1 | restricted | allow_task_specific | general |
| 29 | `final_decision/BLOCKERS_AND_DISCUSSION.md` | active | 1 | restricted | allow_task_specific | general |
| 30 | `final_decision/COMMUNICATION_CHANNEL_SCOPE_POLICY.md` | active | 1 | sensitive_topic | allow_task_specific | general |
| 31 | `final_decision/EXECUTION_PLAN_BLUEPRINT_GAP.md` | active | 1 | restricted | allow_task_specific | general |
| 32 | `final_decision/FINANCIAL_FLOW_CONTRACT.md` | active | 1 | restricted | allow_task_specific | payment,financial |
| 33 | `final_decision/FULL_TASK_PIPELINE.md` | active | 1 | restricted | allow_task_specific | general |
| 34 | `final_decision/FUTURE_ROADMAP.md` | future | 1 | restricted | allow_task_specific | general |
| 35 | `final_decision/GAP_AUDIT_2026-05-27.md` | active | 1 | restricted | allow_task_specific | general |
| 36 | `final_decision/HERMES_MODULE_REFACTOR_ROADMAP.md` | future | 1 | restricted | allow_task_specific | general |
| 37 | `final_decision/MULTI_AGENT_WORK_CONTRACT.md` | active | 1 | restricted | allow_task_specific | agent |
| 38 | `final_decision/notification_architecture_review/AGENT1_LATEST_WORK_REVIEW.md` | active | 1 | restricted | allow_task_specific | notification,agent |
| 39 | `final_decision/notification_architecture_review/AGENT1_NOTIFICATION_IMPLEMENTATION_AUDIT.md` | active | 1 | restricted | allow_task_specific | notification,agent |
| 40 | `final_decision/notification_architecture_review/AGENT1_NOTIFICATION_SECOND_PASS_REVIEW.md` | active | 1 | restricted | allow_task_specific | notification,agent |
| 41 | `final_decision/notification_architecture_review/AGENT1_NOTIFICATION_THIRD_PASS_REVIEW.md` | active | 1 | restricted | allow_task_specific | notification,agent |
| 42 | `final_decision/notification_architecture_review/AGENT1_RUNTIME_INTEGRATION_FOLLOWUP.md` | active | 1 | restricted | allow_task_specific | notification,agent |
| 43 | `final_decision/notification_architecture_review/AGENT1_STRICT_NOTIFICATION_SPRINT_DIRECTIVE.md` | active | 1 | restricted | allow_task_specific | notification,agent |
| 44 | `final_decision/notification_architecture_review/IMPLEMENTATION_REPORT_2026-05-28.md` | active | 1 | sensitive_topic | allow_task_specific | notification |
| 45 | `final_decision/notification_architecture_review/NOTIFICATION_MATRIX_SPREAD_REVIEW.md` | active | 1 | restricted | allow_task_specific | notification |
| 46 | `final_decision/notification_architecture_review/NOTIFICATION_MATRIX_SPREAD.md` | active | 1 | restricted | allow_task_specific | notification |
| 47 | `final_decision/notification_architecture_review/PM_DECISION_LOCK.md` | active | 1 | restricted | allow_task_specific | notification |
| 48 | `final_decision/notification_architecture_review/PM_DISCUSSION_DECISION_NOTES.md` | active | 1 | restricted | allow_task_specific | notification |
| 49 | `final_decision/notification_architecture_review/README.md` | active | 1 | restricted | allow_task_specific | notification |
| 50 | `final_decision/notification_architecture_review/TEMP_NOTIFICATION_BLUEPRINT_PHASE_GAP_REVIEW.md` | active | 1 | restricted | allow_task_specific | notification |
| 51 | `final_decision/notification_arsitektur.md` | active | 1 | restricted | allow_task_specific | notification |
| 52 | `final_decision/NOTIFICATION_SERVICE_ARCHITECTURE.md` | active | 1 | restricted | allow_task_specific | notification |
| 53 | `final_decision/OWNER_COMMERCIAL_PACKAGE_CONTRACT.md` | active | 1 | restricted | allow_task_specific | general |
| 54 | `final_decision/P0_OPERATIONAL_AUDIT_FILLED.md` | active | 1 | restricted | allow_task_specific | general |
| 55 | `final_decision/PHASE1_COMPLETION_REPORT.md` | active | 1 | sensitive_topic | allow_task_specific | general |
| 56 | `final_decision/PHASE2_PHASE3_COMPLETION_REPORT.md` | active | 1 | restricted | allow_task_specific | general |
| 57 | `final_decision/PLATFORM_MODULE_BOUNDARY_CONTRACT.md` | active | 1 | restricted | allow_task_specific | general |
| 58 | `final_decision/POS_ERP_Master_Framework_Reviewed_Final.md` | active | 1 | restricted | allow_task_specific | operations |
| 59 | `final_decision/RED_FLAG_17_AUDIT.md` | active | 1 | restricted | allow_task_specific | general |
| 60 | `final_decision/STRICT_MODULE_CONTEXT_PERMISSION_UI_BOUNDARY.md` | active | 1 | restricted | allow_task_specific | auth,security |
| 61 | `final_decision/SUPERADMIN_BLUEPRINT_AUDIT_2026-05-27.md` | active | 1 | restricted | allow_task_specific | general |
| 62 | `final_decision/SUPERADMIN_FULL_AUDIT_2026-05-27.md` | active | 1 | restricted | allow_task_specific | general |
| 63 | `final_decision/TASK_AGENT2_UU_PDP_COMPLIANCE.md` | active | 1 | restricted | allow_task_specific | agent |
| 64 | `final_decision/TASK_BREAKDOWN_PHASE1.md` | active | 1 | sensitive_topic | allow_task_specific | general |
| 65 | `final_decision/TENANT_PLAN_VERTICAL_BOUNDARY_CONTRACT.md` | active | 1 | restricted | allow_task_specific | auth,security |
| 66 | `final_agent/AGENT_1_CRITICAL_TENANT_CARD_SCOPE_TASK.md` | active | 6 | restricted | allow_task_specific | auth,security,agent |
| 67 | `final_agent/AGENT_1_FULL_BREAKDOWN_TENANT_SCOPE_AND_PHASE1.md` | active | 6 | restricted | allow_task_specific | auth,security,agent |
| 68 | `final_agent/AGENT_1_MVP_PHASE1_CORE_BACKEND_BOUNDARY_TASKS.md` | context_only | 6 | restricted | allow_task_specific | agent |
| 69 | `final_agent/AGENT_2_MVP_PHASE1_UI_SCOPE_TASKS.md` | context_only | 6 | sensitive_topic | allow_task_specific | agent |
| 70 | `final_agent/AGENT_2_MVP02_BILLING_CHECKOUT_IMPL_NOTES.md` | active | 6 | sensitive_topic | allow_task_specific | payment,financial,agent |
| 71 | `final_agent/AGENT_2_MVP04_RESTAURANT_COMPLAINT_UI_MAPPING.md` | active | 6 | sensitive_topic | allow_task_specific | operations,agent |
| 72 | `final_agent/AGENT_2_MVP05_LAUNDRY_COMPLAINT_UI_MAPPING.md` | active | 6 | sensitive_topic | allow_task_specific | operations,agent |
| 73 | `final_agent/AGENT_2_SESSION_REPORT_2026-06-02.md` | active | 6 | restricted | allow_task_specific | auth,security,agent |
| 74 | `final_agent/AGENT_2_SESSION_REPORT_2026-06-03.md` | active | 6 | restricted | allow_task_specific | auth,security,agent |
| 75 | `final_agent/AGENT_2_TENANT_CARD_SCOPE_IMPL_NOTES.md` | active | 6 | restricted | allow_task_specific | auth,security,agent |
| 76 | `final_agent/AGENT_2_TENANT_CARD_SCOPE_IMPLEMENTATION.md` | active | 6 | sensitive_topic | allow_task_specific | auth,security,agent |
| 77 | `final_agent/AGENT_3_MVP_PHASE1_SMOKE_AND_INTEGRATION_GATE.md` | active | 6 | restricted | allow_task_specific | agent |
| 78 | `final_agent/AGENT_3_SMOKE_MATRIX.md` | active | 6 | restricted | allow_task_specific | agent |
| 79 | `final_agent/agents/_TEMPLATE/CURRENT.md` | active | 6 | internal | allow_task_specific | agent |
| 80 | `final_agent/agents/_TEMPLATE/JOURNAL.md` | active | 6 | internal | allow_task_specific | agent |
| 81 | `final_agent/agents/_TEMPLATE/PROFILE.md` | active | 6 | internal | allow_task_specific | agent |
| 82 | `final_agent/agents/agent-1/ANALYSIS_CORRECTION_STRATEGY.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 83 | `final_agent/agents/agent-1/ARCHITECTURE_STATUS_MAP.md` | active | 6 | restricted | allow_task_specific | agent |
| 84 | `final_agent/agents/agent-1/AUDIT_A1_MVP_02_stock_decimal.md` | active | 6 | restricted | allow_task_specific | stock,inventory,agent |
| 85 | `final_agent/agents/agent-1/AUDIT_A1_MVP_03_refund_domain.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 86 | `final_agent/agents/agent-1/AUDIT_PAYMENT_MODEL.md` | active | 6 | sensitive_topic | allow_task_specific | payment,financial,agent |
| 87 | `final_agent/agents/agent-1/AUDIT_PKP_GATE_ARCHITECTURE.md` | active | 6 | restricted | allow_task_specific | payment,financial,agent |
| 88 | `final_agent/agents/agent-1/AUDIT_T028_laundry_total.md` | active | 6 | sensitive_topic | allow_task_specific | operations,agent |
| 89 | `final_agent/agents/agent-1/BUSINESS_FLOW_FREEZE_CONTRACT.md` | active | 6 | restricted | allow_task_specific | agent |
| 90 | `final_agent/agents/agent-1/CHECKPOINT_FINANCIAL_FLOW_2026-05-31.md` | active | 1 | restricted | allow_task_specific | payment,financial,agent |
| 91 | `final_agent/agents/agent-1/CURRENT.md` | active | 6 | restricted | allow_task_specific | agent |
| 92 | `final_agent/agents/agent-1/DEEP_AUDIT_basic_owner.md` | active | 6 | restricted | allow_task_specific | agent |
| 93 | `final_agent/agents/agent-1/DEEP_AUDIT_budi_owner.md` | active | 6 | restricted | allow_task_specific | agent |
| 94 | `final_agent/agents/agent-1/DEEP_AUDIT_dual_owner.md` | active | 6 | restricted | allow_task_specific | agent |
| 95 | `final_agent/agents/agent-1/DEEP_AUDIT_superadmin.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 96 | `final_agent/agents/agent-1/FRAMING_FINANCIAL_FLOW_B_D.md` | active | 1 | sensitive_topic | allow_task_specific | payment,financial,agent |
| 97 | `final_agent/agents/agent-1/FRONTEND_AUDIT_OWNER.md` | active | 6 | restricted | allow_task_specific | agent |
| 98 | `final_agent/agents/agent-1/G5_SMOKE_READINESS_REPORT.md` | active | 6 | restricted | allow_task_specific | agent |
| 99 | `final_agent/agents/agent-1/HANDOFF_AGENT2_AGENT3_PLAN_AUDIT_FIXES_2026-06-03.md` | active | 6 | restricted | allow_task_specific | agent |
| 100 | `final_agent/agents/agent-1/HANDOFF_BILLING_CHECKOUT_FLOW_UX_2026-06-03.md` | active | 6 | restricted | allow_task_specific | payment,financial,agent |
| 101 | `final_agent/agents/agent-1/HANDOFF_CHECKOUT_FLOW_FIXES_2026-06-03.md` | active | 6 | restricted | allow_task_specific | agent |
| 102 | `final_agent/agents/agent-1/HANDOFF_OWNER_PACKAGES_BILLING_STATEMENT_2026-06-03.md` | active | 6 | sensitive_topic | allow_task_specific | payment,financial,agent |
| 103 | `final_agent/agents/agent-1/JOURNAL.md` | active | 6 | restricted | allow_task_specific | agent |
| 104 | `final_agent/agents/agent-1/LAYER1_CONFIRMATION.md` | active | 6 | restricted | allow_task_specific | agent |
| 105 | `final_agent/agents/agent-1/LAYER2_CONFIRMATION.md` | active | 6 | restricted | allow_task_specific | agent |
| 106 | `final_agent/agents/agent-1/LAYER3_CONFIRMATION.md` | active | 6 | restricted | allow_task_specific | agent |
| 107 | `final_agent/agents/agent-1/MASTER_TEST_PLAN.md` | active | 6 | restricted | allow_task_specific | agent |
| 108 | `final_agent/agents/agent-1/MASTER_TRACKING.md` | active | 6 | restricted | allow_task_specific | agent |
| 109 | `final_agent/agents/agent-1/NEXT_SESSION_HANDOFF_2026-06-02.md` | active | 6 | sensitive_topic | allow_task_specific | auth,security,agent |
| 110 | `final_agent/agents/agent-1/PROFILE.md` | active | 6 | restricted | allow_task_specific | agent |
| 111 | `final_agent/agents/agent-1/REPORT_PLANS_ADDONS_OWNER_PACKAGE_2026-06-02.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 112 | `final_agent/agents/agent-1/SESSION_REPORT_2026-05-27.md` | active | 6 | restricted | allow_task_specific | auth,security,agent |
| 113 | `final_agent/agents/agent-1/SESSION_SUMMARY_2026-05-28.md` | active | 6 | restricted | allow_task_specific | auth,security,agent |
| 114 | `final_agent/agents/agent-1/superadmin-audit/CHECKLIST.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 115 | `final_agent/agents/agent-1/superadmin-audit/FINDINGS.md` | active | 6 | restricted | allow_task_specific | agent |
| 116 | `final_agent/agents/agent-1/TASK_QUEUE.md` | active | 6 | restricted | allow_task_specific | agent |
| 117 | `final_agent/agents/agent-2/CURRENT.md` | active | 6 | restricted | allow_task_specific | agent |
| 118 | `final_agent/agents/agent-2/JOURNAL.md` | active | 6 | restricted | allow_task_specific | agent |
| 119 | `final_agent/agents/agent-2/LOOP_INSTRUCTIONS.md` | active | 6 | restricted | allow_task_specific | agent |
| 120 | `final_agent/agents/agent-2/PROFILE.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 121 | `final_agent/agents/agent-2/STRICT_WORKFLOW.md` | active | 6 | restricted | allow_task_specific | agent |
| 122 | `final_agent/agents/agent-2/TASK_QUEUE.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 123 | `final_agent/agents/agent-3/CURRENT.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 124 | `final_agent/agents/agent-3/FINAL_REPORT.md` | active | 6 | restricted | allow_task_specific | agent |
| 125 | `final_agent/agents/agent-3/HANDOFF.md` | active | 6 | restricted | allow_task_specific | agent |
| 126 | `final_agent/agents/agent-3/INTEGRATION_READINESS_GATE.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 127 | `final_agent/agents/agent-3/JOURNAL.md` | active | 6 | restricted | allow_task_specific | agent |
| 128 | `final_agent/agents/agent-3/LOOP_INSTRUCTIONS.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 129 | `final_agent/agents/agent-3/PROFILE.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 130 | `final_agent/agents/agent-3/SMOKE_MATRIX_MVP_PHASE1.md` | active | 6 | restricted | allow_task_specific | agent |
| 131 | `final_agent/agents/agent-3/STRICT_WORKFLOW.md` | active | 6 | restricted | allow_task_specific | agent |
| 132 | `final_agent/agents/agent-3/T0142_PERMISSION_GAP_AUDIT.md` | active | 6 | restricted | allow_task_specific | auth,security,agent |
| 133 | `final_agent/agents/agent-3/TASK_QUEUE.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 134 | `final_agent/framework/CORE.md` | active | 6 | restricted | allow_task_specific | agent |
| 135 | `final_agent/framework/DECISION_TREE.md` | active | 6 | restricted | allow_task_specific | agent |
| 136 | `final_agent/framework/FLOW.md` | active | 6 | internal | allow_task_specific | agent |
| 137 | `final_agent/framework/roles/architect.md` | active | 6 | restricted | allow_task_specific | agent |
| 138 | `final_agent/framework/roles/planner.md` | active | 6 | internal | allow_task_specific | agent |
| 139 | `final_agent/framework/roles/programmer.md` | active | 6 | restricted | allow_task_specific | agent |
| 140 | `final_agent/framework/roles/qa.md` | active | 6 | restricted | allow_task_specific | agent |
| 141 | `final_agent/framework/roles/reviewer.md` | active | 6 | internal | allow_task_specific | agent |
| 142 | `final_agent/OWNER_SAFE_SMOKE_WHILE_RECOVERY.md` | active | 6 | restricted | allow_task_specific | agent |
| 143 | `final_agent/PLATFORM_BUGFIX_MITIGATION.md` | active | 6 | restricted | allow_task_specific | agent |
| 144 | `final_agent/PLATFORM_SUPERADMIN_TRIAGE.md` | active | 6 | restricted | allow_task_specific | agent |
| 145 | `final_agent/PM_AGENT1_RECOVERY_CONTROL.md` | active | 6 | restricted | allow_task_specific | agent |
| 146 | `final_agent/project/BASELINE/architecture.md` | active | 6 | restricted | allow_task_specific | agent |
| 147 | `final_agent/project/BASELINE/INDEX.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 148 | `final_agent/project/BASELINE/inventory.md` | active | 6 | restricted | allow_task_specific | stock,inventory,agent |
| 149 | `final_agent/project/BASELINE/laundry.md` | active | 6 | internal | allow_task_specific | operations,agent |
| 150 | `final_agent/project/BASELINE/restaurant.md` | active | 6 | internal | allow_task_specific | operations,agent |
| 151 | `final_agent/project/BASELINE/role-permission.md` | active | 6 | restricted | allow_task_specific | auth,security,agent |
| 152 | `final_agent/project/BASELINE/schema.md` | active | 6 | restricted | allow_task_specific | agent |
| 153 | `final_agent/project/BASELINE/settings.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 154 | `final_agent/project/BASELINE/sidebar.md` | active | 6 | restricted | allow_task_specific | agent |
| 155 | `final_agent/project/CONVENTIONS.md` | active | 6 | restricted | allow_task_specific | agent |
| 156 | `final_agent/project/PATH_MAP.md` | active | 6 | restricted | allow_task_specific | agent |
| 157 | `final_agent/project/PROJECT.md` | active | 6 | restricted | allow_task_specific | agent |
| 158 | `final_agent/project/state/AGENT_ROUTING.md` | active | 2 | sensitive_topic | allow_task_specific | agent |
| 159 | `final_agent/project/state/ARCHITECTURE_DECISIONS.md` | active | 2 | restricted | allow_task_specific | agent |
| 160 | `final_agent/project/state/billing/API_ERROR_CODES.md` | active | 2 | restricted | allow_task_specific | payment,financial,agent |
| 161 | `final_agent/project/state/billing/DOWNGRADE_RULES.md` | active | 2 | restricted | allow_task_specific | payment,financial,agent |
| 162 | `final_agent/project/state/billing/ENTITLEMENT_RULES.md` | active | 2 | restricted | allow_task_specific | payment,financial,agent |
| 163 | `final_agent/project/state/billing/MODULE_REGISTRY.md` | active | 2 | sensitive_topic | allow_task_specific | payment,financial,agent |
| 164 | `final_agent/project/state/billing/SUBSCRIPTION_CONTRACT.md` | active | 2 | sensitive_topic | allow_task_specific | payment,financial,agent |
| 165 | `final_agent/project/state/BOOTSTRAP_AGENT2.md` | active | 2 | restricted | allow_task_specific | agent |
| 166 | `final_agent/project/state/BUG_REPORT_2026-05-20.md` | active | 2 | restricted | allow_task_specific | agent |
| 167 | `final_agent/project/state/DOWNGRADE_RULES.md` | active | 2 | sensitive_topic | allow_task_specific | agent |
| 168 | `final_agent/project/state/ENTITLEMENT_RULES.md` | active | 2 | internal | allow_task_specific | agent |
| 169 | `final_agent/project/state/FLOW_ARCHITECTURE.md` | active | 2 | restricted | allow_task_specific | agent |
| 170 | `final_agent/project/state/LD_INVENTORY.md` | active | 2 | restricted | allow_task_specific | stock,inventory,agent |
| 171 | `final_agent/project/state/MIGRATION_DELTA.md` | active | 2 | restricted | allow_task_specific | agent |
| 172 | `final_agent/project/state/MODULE_FLOW_AUDIT_2026-05-25.md` | active | 2 | restricted | allow_task_specific | agent |
| 173 | `final_agent/project/state/OPEN_QUESTIONS.md` | active | 2 | restricted | allow_task_specific | agent |
| 174 | `final_agent/project/state/PERMISSION_MATRIX.md` | active | 2 | restricted | allow_task_specific | auth,security,agent |
| 175 | `final_agent/project/state/PHASE3_SPEC.md` | active | 2 | sensitive_topic | allow_task_specific | agent |
| 176 | `final_agent/project/state/PLAN_SUBSCRIPTION_ARCHITECTURE.md` | active | 2 | restricted | allow_task_specific | agent |
| 177 | `final_agent/project/state/PM_AUDIT_RECONCILED.md` | active | 2 | restricted | allow_task_specific | agent |
| 178 | `final_agent/project/state/PRICING_BREAKDOWN_CONTRACT.md` | active | 2 | restricted | allow_task_specific | agent |
| 179 | `final_agent/project/state/README.md` | active | 2 | internal | allow_task_specific | agent |
| 180 | `final_agent/project/state/RESTAURANT_RECIPE_BUNDLE_ARCHITECTURE.md` | active | 2 | restricted | allow_task_specific | operations,agent |
| 181 | `final_agent/project/state/ROUTE_MAP.md` | active | 2 | restricted | allow_task_specific | agent |
| 182 | `final_agent/project/state/STATE.md` | active | 2 | restricted | allow_task_specific | agent |
| 183 | `final_agent/project/state/TRACK2_SPEC.md` | active | 2 | restricted | allow_task_specific | agent |
| 184 | `final_agent/project/TRACK_OWNERSHIP.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 185 | `final_agent/REFERENCE/decisions/ARCHITECTURE_LOCKED.md` | active | 6 | restricted | allow_task_specific | agent |
| 186 | `final_agent/REFERENCE/decisions/BASELINE_LOCKED_SIDEBAR.md` | active | 6 | restricted | allow_task_specific | agent |
| 187 | `final_agent/REFERENCE/decisions/DESIGN_HOLE_G5_01_MODULE_ROUTING_AUDIT.md` | active | 6 | restricted | allow_task_specific | agent |
| 188 | `final_agent/REFERENCE/decisions/DESIGN_HOLE_G5_02_ROLE_PERMISSION_DESIGN.md` | active | 6 | restricted | allow_task_specific | auth,security,agent |
| 189 | `final_agent/REFERENCE/decisions/DESIGN_HOLE_G5_03_CASHIER_OPERATIONAL_FLOW.md` | active | 6 | restricted | allow_task_specific | operations,agent |
| 190 | `final_agent/REFERENCE/decisions/PHASE1_TASK_BREAKDOWN.md` | active | 6 | restricted | allow_task_specific | agent |
| 191 | `final_agent/REFERENCE/decisions/PRISMA_SCHEMA_DIFF.md` | active | 6 | restricted | allow_task_specific | agent |
| 192 | `final_agent/REFERENCE/decisions/SCOPE_CONTEXT_SPEC.md` | active | 6 | restricted | allow_task_specific | agent |
| 193 | `final_agent/REFERENCE/decisions/SCOPE_MATRIX.md` | active | 6 | restricted | allow_task_specific | agent |
| 194 | `final_agent/REFERENCE/decisions/SIDEBAR_FEATURE_REVIEW.md` | active | 6 | restricted | allow_task_specific | agent |
| 195 | `final_agent/REFERENCE/decisions/SOURCE_OF_TRUTH_MAP.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 196 | `final_agent/REFERENCE/INDEX.md` | active | 6 | internal | allow_task_specific | agent |
| 197 | `final_agent/REFERENCE/journals/architect-journal-2026-05.md` | active | 6 | restricted | allow_task_specific | agent |
| 198 | `final_agent/REFERENCE/journals/planner-current-final.md` | active | 1 | sensitive_topic | allow_task_specific | agent |
| 199 | `final_agent/REFERENCE/journals/planner-current.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 200 | `final_agent/REFERENCE/journals/planner-execution_plan.md` | active | 6 | restricted | allow_task_specific | agent |
| 201 | `final_agent/REFERENCE/journals/planner-handoff.md` | active | 6 | restricted | allow_task_specific | agent |
| 202 | `final_agent/REFERENCE/journals/planner-next_prompt.md` | active | 6 | restricted | allow_task_specific | agent |
| 203 | `final_agent/REFERENCE/journals/planner-programmer_task_queue.md` | active | 6 | restricted | allow_task_specific | agent |
| 204 | `final_agent/REFERENCE/journals/planner-roadmap.md` | future | 6 | restricted | allow_task_specific | agent |
| 205 | `final_agent/REFERENCE/journals/programmer-current-final.md` | active | 1 | restricted | allow_task_specific | agent |
| 206 | `final_agent/REFERENCE/journals/programmer-journal-2026-05.md` | active | 6 | restricted | allow_task_specific | agent |
| 207 | `final_agent/REFERENCE/journals/qa-journal-2026-05.md` | active | 6 | restricted | allow_task_specific | agent |
| 208 | `final_agent/REFERENCE/legacy-root-files/AGENT_ENTRY.md` | context_only | 6 | restricted | allow_task_specific | agent |
| 209 | `final_agent/REFERENCE/legacy-root-files/APPROVAL_GATE.md` | context_only | 6 | restricted | allow_task_specific | agent |
| 210 | `final_agent/REFERENCE/legacy-root-files/BOOTSTRAP.md` | context_only | 6 | restricted | allow_task_specific | agent |
| 211 | `final_agent/REFERENCE/legacy-root-files/CORE_RULES.md` | context_only | 6 | restricted | allow_task_specific | agent |
| 212 | `final_agent/REFERENCE/legacy-root-files/CURRENT.md` | context_only | 6 | restricted | allow_task_specific | agent |
| 213 | `final_agent/REFERENCE/legacy-root-files/PM_AUDIT.md` | context_only | 6 | internal | allow_task_specific | agent |
| 214 | `final_agent/REFERENCE/legacy-root-files/ROLE_SWITCH_RULES.md` | context_only | 6 | restricted | allow_task_specific | agent |
| 215 | `final_agent/REFERENCE/legacy-snapshot-2026-05/AGENT_ENTRY.md` | archived | 6 | restricted | block_default | agent |
| 216 | `final_agent/REFERENCE/legacy-snapshot-2026-05/APPROVAL_GATE.md` | archived | 6 | restricted | block_default | agent |
| 217 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/ADR_BRANCH_OWNERSHIP_FIX.md` | archived | 6 | restricted | block_default | agent |
| 218 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/ADR_PERMISSION_DOMAIN_SEPARATION.md` | archived | 6 | restricted | block_default | auth,security,agent |
| 219 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/ARCHITECTURE_LOCKED.md` | archived | 6 | restricted | block_default | agent |
| 220 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/BASELINE_LOCKED_SIDEBAR.md` | archived | 6 | restricted | block_default | agent |
| 221 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/CONFLICT_MATRIX.md` | archived | 6 | sensitive_topic | block_default | agent |
| 222 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/DESIGN_HOLE_G5_01_MODULE_ROUTING_AUDIT.md` | archived | 6 | restricted | block_default | agent |
| 223 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/DESIGN_HOLE_G5_02_ROLE_PERMISSION_DESIGN.md` | archived | 6 | restricted | block_default | auth,security,agent |
| 224 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/DESIGN_HOLE_G5_03_CASHIER_OPERATIONAL_FLOW.md` | archived | 6 | restricted | block_default | operations,agent |
| 225 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/FLOW_CORRECTION_REVIEW.md` | archived | 6 | restricted | block_default | agent |
| 226 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/FRONTEND_AUDIT_SPRINT_G.md` | archived | 6 | sensitive_topic | block_default | agent |
| 227 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/MD_INVENTORY_SUMMARY.md` | archived | 6 | restricted | block_default | stock,inventory,agent |
| 228 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/P11_REDIS_FOUNDATION_BRIEF.md` | archived | 6 | restricted | block_default | agent |
| 229 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/P11_STRUCTURE_AUDIT.md` | archived | 6 | restricted | block_default | agent |
| 230 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/P13_FLOW_ARCHITECTURE_SUMMARY.md` | archived | 6 | restricted | block_default | agent |
| 231 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/P13_RESTAURANT_POS_ARCHITECTURE_BRIEF.md` | archived | 6 | restricted | block_default | operations,agent |
| 232 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/P16_ARCHITECTURE_REVIEW_PART2.md` | archived | 6 | restricted | block_default | agent |
| 233 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/P16_ARCHITECTURE_REVIEW_PART3.md` | archived | 6 | restricted | block_default | agent |
| 234 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/P16_ARCHITECTURE_REVIEW.md` | archived | 6 | restricted | block_default | agent |
| 235 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/P16_PM_REVIEW_DECISION_DOCUMENT.md` | archived | 6 | restricted | block_default | agent |
| 236 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/P5_ARCHITECTURE_BRIEF.md` | archived | 6 | restricted | block_default | agent |
| 237 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/PHASE1_TASK_BREAKDOWN.md` | archived | 6 | restricted | block_default | agent |
| 238 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/PRISMA_SCHEMA_DIFF.md` | archived | 6 | restricted | block_default | agent |
| 239 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/SCOPE_CONTEXT_SPEC.md` | archived | 6 | restricted | block_default | agent |
| 240 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/SCOPE_MATRIX.md` | archived | 6 | restricted | block_default | agent |
| 241 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/SIDEBAR_FEATURE_REVIEW.md` | archived | 6 | restricted | block_default | agent |
| 242 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/output/SOURCE_OF_TRUTH_MAP.md` | archived | 6 | sensitive_topic | block_default | agent |
| 243 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/PROTOCOL.md` | archived | 6 | restricted | block_default | agent |
| 244 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/READ_ORDER.md` | archived | 6 | restricted | block_default | agent |
| 245 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/RULES.md` | archived | 6 | restricted | block_default | agent |
| 246 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/state/ARCHITECTURE_BRIEF.md` | archived | 6 | internal | block_default | agent |
| 247 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/state/FLOW_MAP_DRAFT.md` | archived | 6 | restricted | block_default | agent |
| 248 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/state/HANDOFF.md` | archived | 6 | restricted | block_default | agent |
| 249 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/state/JOURNAL.md` | archived | 6 | restricted | block_default | agent |
| 250 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/state/NEXT_PROMPT.md` | archived | 6 | restricted | block_default | agent |
| 251 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/state/PRODUCT_ANALYSIS_SUMMARY.md` | archived | 6 | restricted | block_default | agent |
| 252 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/state/QUESTIONS_FOR_PM.md` | archived | 6 | internal | block_default | agent |
| 253 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/templates/ANALYSIS_SUMMARY_TEMPLATE.md` | archived | 6 | restricted | block_default | agent |
| 254 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/templates/DECISION_REVIEW_TEMPLATE.md` | archived | 6 | internal | block_default | agent |
| 255 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/templates/QUESTION_LIST_TEMPLATE.md` | archived | 6 | internal | block_default | agent |
| 256 | `final_agent/REFERENCE/legacy-snapshot-2026-05/architect/templates/RISK_REVIEW_TEMPLATE.md` | archived | 6 | internal | block_default | agent |
| 257 | `final_agent/REFERENCE/legacy-snapshot-2026-05/BOOTSTRAP.md` | archived | 6 | restricted | block_default | agent |
| 258 | `final_agent/REFERENCE/legacy-snapshot-2026-05/CORE_RULES.md` | archived | 6 | restricted | block_default | agent |
| 259 | `final_agent/REFERENCE/legacy-snapshot-2026-05/CURRENT.md` | archived | 6 | restricted | block_default | agent |
| 260 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/BUG_GATE_CANDIDATES.md` | archived | 6 | restricted | block_default | agent |
| 261 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/EXECUTION_PLAN.md` | archived | 6 | restricted | block_default | agent |
| 262 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P10_EXECUTION_PLAN.md` | archived | 6 | sensitive_topic | block_default | agent |
| 263 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P10_ROADMAP.md` | archived | 6 | restricted | block_default | agent |
| 264 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P10_TASK_BREAKDOWN.md` | archived | 6 | restricted | block_default | agent |
| 265 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P11_EXECUTION_PLAN.md` | archived | 6 | restricted | block_default | agent |
| 266 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P11_ROADMAP.md` | archived | 6 | restricted | block_default | agent |
| 267 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P11_TASK_BREAKDOWN.md` | archived | 6 | restricted | block_default | agent |
| 268 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P12_EXECUTION_PLAN.md` | archived | 6 | restricted | block_default | agent |
| 269 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P12_ROADMAP.md` | archived | 6 | restricted | block_default | agent |
| 270 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P12_TASK_BREAKDOWN.md` | archived | 6 | sensitive_topic | block_default | agent |
| 271 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P13_EXECUTION_PLAN.md` | archived | 6 | sensitive_topic | block_default | agent |
| 272 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P13_ROADMAP.md` | archived | 6 | restricted | block_default | agent |
| 273 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P13_TASK_BREAKDOWN.md` | archived | 6 | restricted | block_default | agent |
| 274 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P2_EXECUTION_PLAN.md` | archived | 6 | restricted | block_default | agent |
| 275 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P2_ROADMAP.md` | archived | 6 | restricted | block_default | agent |
| 276 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P2_TASK_BREAKDOWN.md` | archived | 6 | restricted | block_default | agent |
| 277 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P3_EXECUTION_PLAN.md` | archived | 6 | restricted | block_default | agent |
| 278 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P3_ROADMAP.md` | archived | 6 | internal | block_default | agent |
| 279 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P3_TASK_BREAKDOWN.md` | archived | 6 | restricted | block_default | agent |
| 280 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P4_EXECUTION_PLAN.md` | archived | 6 | sensitive_topic | block_default | agent |
| 281 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P5_EXECUTION_PLAN.md` | archived | 6 | restricted | block_default | agent |
| 282 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P5_ROADMAP.md` | archived | 6 | restricted | block_default | agent |
| 283 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/P5_TASK_BREAKDOWN.md` | archived | 6 | restricted | block_default | agent |
| 284 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/QA_PLAN_REQUEST.md` | archived | 6 | restricted | block_default | agent |
| 285 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/ROADMAP.md` | archived | 6 | internal | block_default | agent |
| 286 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/output/TASK_BREAKDOWN.md` | archived | 6 | restricted | block_default | agent |
| 287 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/PRIORITY_MATRIX.md` | archived | 6 | restricted | block_default | agent |
| 288 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/PROTOCOL.md` | archived | 6 | internal | block_default | agent |
| 289 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/READ_ORDER.md` | archived | 6 | restricted | block_default | agent |
| 290 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/README.md` | archived | 6 | restricted | block_default | agent |
| 291 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/RULES.md` | archived | 6 | internal | block_default | agent |
| 292 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/state/CURRENT.md` | archived | 6 | sensitive_topic | block_default | agent |
| 293 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/state/EXECUTION_PLAN.md` | archived | 6 | restricted | block_default | agent |
| 294 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/state/HANDOFF.md` | archived | 6 | restricted | block_default | agent |
| 295 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/state/NEXT_PROMPT.md` | archived | 6 | restricted | block_default | agent |
| 296 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/state/PROGRAMMER_TASK_QUEUE.md` | archived | 6 | restricted | block_default | agent |
| 297 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/state/ROADMAP.md` | archived | 6 | restricted | block_default | agent |
| 298 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/templates/ROADMAP_TEMPLATE.md` | archived | 6 | internal | block_default | agent |
| 299 | `final_agent/REFERENCE/legacy-snapshot-2026-05/planner/templates/TASK_BREAKDOWN_TEMPLATE.md` | archived | 6 | internal | block_default | agent |
| 300 | `final_agent/REFERENCE/legacy-snapshot-2026-05/PM_AUDIT.md` | archived | 6 | internal | block_default | agent |
| 301 | `final_agent/REFERENCE/legacy-snapshot-2026-05/programmer/AUTO_RESUME.md` | archived | 6 | internal | block_default | agent |
| 302 | `final_agent/REFERENCE/legacy-snapshot-2026-05/programmer/output/FIX_VERIFICATION_REPORT.md` | archived | 3 | restricted | block_default | agent |
| 303 | `final_agent/REFERENCE/legacy-snapshot-2026-05/programmer/output/IMPLEMENTATION_REPORT.md` | archived | 6 | restricted | block_default | agent |
| 304 | `final_agent/REFERENCE/legacy-snapshot-2026-05/programmer/output/PATCH_SUMMARY.md` | archived | 6 | restricted | block_default | agent |
| 305 | `final_agent/REFERENCE/legacy-snapshot-2026-05/programmer/output/SELF_REVIEW.md` | archived | 6 | internal | block_default | agent |
| 306 | `final_agent/REFERENCE/legacy-snapshot-2026-05/programmer/PATCH_RULES.md` | archived | 6 | sensitive_topic | block_default | agent |
| 307 | `final_agent/REFERENCE/legacy-snapshot-2026-05/programmer/PROTOCOL.md` | archived | 6 | restricted | block_default | agent |
| 308 | `final_agent/REFERENCE/legacy-snapshot-2026-05/programmer/READ_ORDER.md` | archived | 6 | internal | block_default | agent |
| 309 | `final_agent/REFERENCE/legacy-snapshot-2026-05/programmer/README.md` | archived | 6 | restricted | block_default | agent |
| 310 | `final_agent/REFERENCE/legacy-snapshot-2026-05/programmer/RULES.md` | archived | 6 | restricted | block_default | agent |
| 311 | `final_agent/REFERENCE/legacy-snapshot-2026-05/programmer/state/CURRENT.md` | archived | 6 | restricted | block_default | agent |
| 312 | `final_agent/REFERENCE/legacy-snapshot-2026-05/programmer/state/HANDOFF.md` | archived | 6 | restricted | block_default | agent |
| 313 | `final_agent/REFERENCE/legacy-snapshot-2026-05/programmer/state/JOURNAL.md` | archived | 6 | restricted | block_default | agent |
| 314 | `final_agent/REFERENCE/legacy-snapshot-2026-05/programmer/state/NEXT_PROMPT.md` | archived | 6 | internal | block_default | agent |
| 315 | `final_agent/REFERENCE/legacy-snapshot-2026-05/programmer/templates/IMPLEMENTATION_REPORT_TEMPLATE.md` | archived | 6 | internal | block_default | agent |
| 316 | `final_agent/REFERENCE/legacy-snapshot-2026-05/programmer/templates/PATCH_SUMMARY_TEMPLATE.md` | archived | 6 | internal | block_default | agent |
| 317 | `final_agent/REFERENCE/legacy-snapshot-2026-05/programmer/templates/SELF_REVIEW_TEMPLATE.md` | archived | 6 | restricted | block_default | agent |
| 318 | `final_agent/REFERENCE/legacy-snapshot-2026-05/qa-flow/output/BUG_REPORT.md` | archived | 6 | restricted | block_default | agent |
| 319 | `final_agent/REFERENCE/legacy-snapshot-2026-05/qa-flow/output/P13_TEST_PLAN.md` | archived | 6 | restricted | block_default | agent |
| 320 | `final_agent/REFERENCE/legacy-snapshot-2026-05/qa-flow/output/P13_TEST_RESULT.md` | archived | 6 | sensitive_topic | block_default | agent |
| 321 | `final_agent/REFERENCE/legacy-snapshot-2026-05/qa-flow/output/P16_TEST_RESULT.md` | archived | 6 | restricted | block_default | agent |
| 322 | `final_agent/REFERENCE/legacy-snapshot-2026-05/qa-flow/output/P5_TEST_RESULT.md` | archived | 6 | restricted | block_default | agent |
| 323 | `final_agent/REFERENCE/legacy-snapshot-2026-05/qa-flow/output/RETEST_RESULT.md` | archived | 6 | restricted | block_default | agent |
| 324 | `final_agent/REFERENCE/legacy-snapshot-2026-05/qa-flow/output/TEST_PLAN_ROLE_JOURNEY.md` | archived | 6 | restricted | block_default | agent |
| 325 | `final_agent/REFERENCE/legacy-snapshot-2026-05/qa-flow/output/TEST_RESULT_ROLE_JOURNEY.md` | archived | 6 | restricted | block_default | agent |
| 326 | `final_agent/REFERENCE/legacy-snapshot-2026-05/qa-flow/PROTOCOL.md` | archived | 6 | internal | block_default | agent |
| 327 | `final_agent/REFERENCE/legacy-snapshot-2026-05/qa-flow/READ_ORDER.md` | archived | 6 | internal | block_default | agent |
| 328 | `final_agent/REFERENCE/legacy-snapshot-2026-05/qa-flow/README.md` | archived | 6 | internal | block_default | agent |
| 329 | `final_agent/REFERENCE/legacy-snapshot-2026-05/qa-flow/RULES.md` | archived | 6 | internal | block_default | agent |
| 330 | `final_agent/REFERENCE/legacy-snapshot-2026-05/qa-flow/state/HANDOFF.md` | archived | 6 | restricted | block_default | agent |
| 331 | `final_agent/REFERENCE/legacy-snapshot-2026-05/qa-flow/state/JOURNAL.md` | archived | 6 | restricted | block_default | agent |
| 332 | `final_agent/REFERENCE/legacy-snapshot-2026-05/qa-flow/templates/BUG_REPORT_TEMPLATE.md` | archived | 6 | restricted | block_default | agent |
| 333 | `final_agent/REFERENCE/legacy-snapshot-2026-05/qa-flow/templates/FLOW_TEST_TEMPLATE.md` | archived | 6 | internal | block_default | agent |
| 334 | `final_agent/REFERENCE/legacy-snapshot-2026-05/qa-flow/templates/ROLE_JOURNEY_TEMPLATE.md` | archived | 6 | internal | block_default | agent |
| 335 | `final_agent/REFERENCE/legacy-snapshot-2026-05/redesign/PLATFORM_EXPERIENCE_REDESIGN.md` | archived | 6 | restricted | block_default | agent |
| 336 | `final_agent/REFERENCE/legacy-snapshot-2026-05/redesign/REDESIGN_ARCHITECTURE_DECISIONS.md` | archived | 6 | restricted | block_default | agent |
| 337 | `final_agent/REFERENCE/legacy-snapshot-2026-05/redesign/REDESIGN_TASK_QUEUE.md` | archived | 6 | restricted | block_default | agent |
| 338 | `final_agent/REFERENCE/legacy-snapshot-2026-05/ROLE_SWITCH_RULES.md` | archived | 6 | restricted | block_default | agent |
| 339 | `final_agent/REFERENCE/obsolete-tasks/T002a-user-filter-topbar-branch-switch/CONTEXT.md` | archived | 6 | restricted | block_default | agent |
| 340 | `final_agent/REFERENCE/obsolete-tasks/T002a-user-filter-topbar-branch-switch/impl.md` | archived | 6 | internal | block_default | agent |
| 341 | `final_agent/REFERENCE/obsolete-tasks/T002a-user-filter-topbar-branch-switch/plan.md` | archived | 6 | internal | block_default | agent |
| 342 | `final_agent/REFERENCE/obsolete-tasks/T002a-user-filter-topbar-branch-switch/qa.md` | archived | 6 | internal | block_default | agent |
| 343 | `final_agent/REFERENCE/obsolete-tasks/T002a-user-filter-topbar-branch-switch/spec.md` | archived | 6 | restricted | block_default | agent |
| 344 | `final_agent/REFERENCE/outputs/planner-generic/BUG_GATE_CANDIDATES.md` | active | 6 | restricted | allow_task_specific | agent |
| 345 | `final_agent/REFERENCE/outputs/planner-generic/EXECUTION_PLAN.md` | active | 6 | restricted | allow_task_specific | agent |
| 346 | `final_agent/REFERENCE/outputs/planner-generic/QA_PLAN_REQUEST.md` | active | 6 | restricted | allow_task_specific | agent |
| 347 | `final_agent/REFERENCE/outputs/planner-generic/ROADMAP.md` | future | 6 | internal | allow_task_specific | agent |
| 348 | `final_agent/REFERENCE/outputs/planner-generic/TASK_BREAKDOWN.md` | active | 6 | restricted | allow_task_specific | agent |
| 349 | `final_agent/REFERENCE/outputs/programmer-generic/FIX_VERIFICATION_REPORT.md` | active | 3 | restricted | allow_task_specific | agent |
| 350 | `final_agent/REFERENCE/outputs/programmer-generic/IMPLEMENTATION_REPORT.md` | active | 6 | restricted | allow_task_specific | agent |
| 351 | `final_agent/REFERENCE/outputs/programmer-generic/PATCH_SUMMARY.md` | active | 6 | restricted | allow_task_specific | agent |
| 352 | `final_agent/REFERENCE/outputs/programmer-generic/SELF_REVIEW.md` | active | 6 | internal | allow_task_specific | agent |
| 353 | `final_agent/REFERENCE/outputs/qa-generic/BUG_REPORT.md` | active | 6 | restricted | allow_task_specific | agent |
| 354 | `final_agent/REFERENCE/outputs/qa-generic/RETEST_RESULT.md` | active | 6 | restricted | allow_task_specific | agent |
| 355 | `final_agent/REFERENCE/outputs/qa-generic/TEST_PLAN_ROLE_JOURNEY.md` | active | 6 | restricted | allow_task_specific | agent |
| 356 | `final_agent/REFERENCE/outputs/qa-generic/TEST_RESULT_ROLE_JOURNEY.md` | active | 6 | restricted | allow_task_specific | agent |
| 357 | `final_agent/REFERENCE/outputs/sprint-10/P10_EXECUTION_PLAN.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 358 | `final_agent/REFERENCE/outputs/sprint-10/P10_ROADMAP.md` | future | 6 | restricted | allow_task_specific | agent |
| 359 | `final_agent/REFERENCE/outputs/sprint-10/P10_TASK_BREAKDOWN.md` | active | 6 | restricted | allow_task_specific | agent |
| 360 | `final_agent/REFERENCE/outputs/sprint-11/P11_EXECUTION_PLAN.md` | active | 6 | restricted | allow_task_specific | agent |
| 361 | `final_agent/REFERENCE/outputs/sprint-11/P11_ROADMAP.md` | future | 6 | restricted | allow_task_specific | agent |
| 362 | `final_agent/REFERENCE/outputs/sprint-11/P11_TASK_BREAKDOWN.md` | active | 6 | restricted | allow_task_specific | agent |
| 363 | `final_agent/REFERENCE/outputs/sprint-12/P12_EXECUTION_PLAN.md` | active | 6 | restricted | allow_task_specific | agent |
| 364 | `final_agent/REFERENCE/outputs/sprint-12/P12_ROADMAP.md` | future | 6 | restricted | allow_task_specific | agent |
| 365 | `final_agent/REFERENCE/outputs/sprint-12/P12_TASK_BREAKDOWN.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 366 | `final_agent/REFERENCE/outputs/sprint-13/P13_EXECUTION_PLAN.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 367 | `final_agent/REFERENCE/outputs/sprint-13/P13_ROADMAP.md` | future | 6 | restricted | allow_task_specific | agent |
| 368 | `final_agent/REFERENCE/outputs/sprint-13/P13_TASK_BREAKDOWN.md` | active | 6 | restricted | allow_task_specific | agent |
| 369 | `final_agent/REFERENCE/outputs/sprint-13/qa-P13_TEST_PLAN.md` | active | 6 | restricted | allow_task_specific | agent |
| 370 | `final_agent/REFERENCE/outputs/sprint-13/qa-P13_TEST_RESULT.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 371 | `final_agent/REFERENCE/outputs/sprint-16/qa-P16_TEST_RESULT.md` | active | 6 | restricted | allow_task_specific | agent |
| 372 | `final_agent/REFERENCE/outputs/sprint-2/P2_EXECUTION_PLAN.md` | active | 6 | restricted | allow_task_specific | agent |
| 373 | `final_agent/REFERENCE/outputs/sprint-2/P2_ROADMAP.md` | future | 6 | restricted | allow_task_specific | agent |
| 374 | `final_agent/REFERENCE/outputs/sprint-2/P2_TASK_BREAKDOWN.md` | active | 6 | restricted | allow_task_specific | agent |
| 375 | `final_agent/REFERENCE/outputs/sprint-3/P3_EXECUTION_PLAN.md` | active | 6 | restricted | allow_task_specific | agent |
| 376 | `final_agent/REFERENCE/outputs/sprint-3/P3_ROADMAP.md` | future | 6 | internal | allow_task_specific | agent |
| 377 | `final_agent/REFERENCE/outputs/sprint-3/P3_TASK_BREAKDOWN.md` | active | 6 | restricted | allow_task_specific | agent |
| 378 | `final_agent/REFERENCE/outputs/sprint-4/P4_EXECUTION_PLAN.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 379 | `final_agent/REFERENCE/outputs/sprint-5/P5_EXECUTION_PLAN.md` | active | 6 | restricted | allow_task_specific | agent |
| 380 | `final_agent/REFERENCE/outputs/sprint-5/P5_ROADMAP.md` | future | 6 | restricted | allow_task_specific | agent |
| 381 | `final_agent/REFERENCE/outputs/sprint-5/P5_TASK_BREAKDOWN.md` | active | 6 | restricted | allow_task_specific | agent |
| 382 | `final_agent/REFERENCE/outputs/sprint-5/qa-P5_TEST_RESULT.md` | active | 6 | restricted | allow_task_specific | agent |
| 383 | `final_agent/REFERENCE/post-mortem-T001.md` | active | 6 | restricted | allow_task_specific | operations,agent |
| 384 | `final_agent/REFERENCE/redesign-paused/PLATFORM_EXPERIENCE_REDESIGN.md` | future | 6 | restricted | allow_task_specific | agent |
| 385 | `final_agent/REFERENCE/redesign-paused/REDESIGN_ARCHITECTURE_DECISIONS.md` | future | 6 | restricted | allow_task_specific | agent |
| 386 | `final_agent/REFERENCE/redesign-paused/REDESIGN_TASK_QUEUE.md` | future | 6 | restricted | allow_task_specific | agent |
| 387 | `final_agent/RESUME.md` | active | 6 | internal | allow_task_specific | agent |
| 388 | `final_agent/runtime/BUG_TRIAGE.md` | active | 6 | restricted | allow_task_specific | agent |
| 389 | `final_agent/runtime/CRITICAL.md` | active | 6 | restricted | allow_task_specific | agent |
| 390 | `final_agent/runtime/HEARTBEAT.md` | active | 6 | internal | allow_task_specific | agent |
| 391 | `final_agent/runtime/IDLE_POOL.md` | active | 6 | internal | allow_task_specific | agent |
| 392 | `final_agent/runtime/LOCKS.md` | active | 6 | internal | allow_task_specific | agent |
| 393 | `final_agent/runtime/MERGE_QUEUE.md` | active | 6 | internal | allow_task_specific | agent |
| 394 | `final_agent/runtime/NEXT_ACTIONS.md` | active | 6 | restricted | allow_task_specific | agent |
| 395 | `final_agent/runtime/PM_DASHBOARD.md` | active | 6 | internal | allow_task_specific | agent |
| 396 | `final_agent/runtime/PM_DECISION_GATE_SPRINT2.md` | active | 6 | restricted | allow_task_specific | agent |
| 397 | `final_agent/runtime/REVIEW_AGENT2_2026-05-25.md` | active | 6 | restricted | allow_task_specific | agent |
| 398 | `final_agent/runtime/RISKS.md` | active | 6 | internal | allow_task_specific | agent |
| 399 | `final_agent/runtime/SIGNALS.md` | active | 6 | restricted | allow_task_specific | agent |
| 400 | `final_agent/SMOKE_MATRIX_BY_ACCOUNT_AND_ROLE.md` | active | 6 | restricted | allow_task_specific | agent |
| 401 | `final_agent/SMOKE_MATRIX_PHASE2_PHASE3.md` | active | 6 | restricted | allow_task_specific | agent |
| 402 | `final_agent/START_HERE_PM_SMOKE.md` | active | 6 | restricted | allow_task_specific | agent |
| 403 | `final_agent/tasks/_template/CONTEXT.md` | active | 6 | restricted | allow_task_specific | agent |
| 404 | `final_agent/tasks/_template/impl.md` | active | 6 | internal | allow_task_specific | agent |
| 405 | `final_agent/tasks/_template/plan.md` | active | 6 | internal | allow_task_specific | agent |
| 406 | `final_agent/tasks/_template/qa.md` | active | 6 | internal | allow_task_specific | agent |
| 407 | `final_agent/tasks/_template/spec.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 408 | `final_agent/tasks/A2-MVP-03-pos-refund-ui/CONTEXT.md` | active | 6 | sensitive_topic | allow_task_specific | operations,agent |
| 409 | `final_agent/tasks/A2-MVP-03-pos-refund-ui/impl.md` | active | 6 | sensitive_topic | allow_task_specific | operations,agent |
| 410 | `final_agent/tasks/A2-MVP-03-pos-refund-ui/qa.md` | active | 6 | sensitive_topic | allow_task_specific | operations,agent |
| 411 | `final_agent/tasks/A2-MVP-03-pos-refund-ui/spec.md` | active | 6 | sensitive_topic | allow_task_specific | operations,agent |
| 412 | `final_agent/tasks/R-A2-PLATFORM-RBAC-DATA-RECOVERY/ACTIVE_SCOPE_AFTER_T0141_SPLIT.md` | active | 6 | restricted | allow_task_specific | auth,security,agent |
| 413 | `final_agent/tasks/R-A2-PLATFORM-RBAC-DATA-RECOVERY/impl.md` | active | 6 | restricted | allow_task_specific | auth,security,agent |
| 414 | `final_agent/tasks/R-A2-PLATFORM-RBAC-DATA-RECOVERY/spec.md` | active | 6 | sensitive_topic | allow_task_specific | auth,security,agent |
| 415 | `final_agent/tasks/R-A3-SMOKE-UI-RECOVERY/ACTIVE_SCOPE_AFTER_T0141_SPLIT.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 416 | `final_agent/tasks/R-A3-SMOKE-UI-RECOVERY/BACKEND_SMOKE_MATRIX.md` | active | 6 | restricted | allow_task_specific | agent |
| 417 | `final_agent/tasks/R-A3-SMOKE-UI-RECOVERY/FINAL_REPORT.md` | active | 6 | restricted | allow_task_specific | agent |
| 418 | `final_agent/tasks/R-A3-SMOKE-UI-RECOVERY/impl.md` | active | 6 | restricted | allow_task_specific | agent |
| 419 | `final_agent/tasks/R-A3-SMOKE-UI-RECOVERY/SMOKE_RESULTS.md` | active | 6 | restricted | allow_task_specific | agent |
| 420 | `final_agent/tasks/R-A3-SMOKE-UI-RECOVERY/spec.md` | active | 6 | restricted | allow_task_specific | agent |
| 421 | `final_agent/tasks/R-AGENT1-RECOVERY-CONTROL/SMOKE_MATRIX_SUPPORT_MODE.md` | active | 6 | restricted | allow_task_specific | agent |
| 422 | `final_agent/tasks/R-AGENT1-RECOVERY-CONTROL/spec.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 423 | `final_agent/tasks/R-AGENT1-RECOVERY-CONTROL/T038_T048_COLLISION_MAP.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 424 | `final_agent/tasks/T-CL-04-plan-redesign-vertical/impl.md` | active | 6 | internal | allow_task_specific | agent |
| 425 | `final_agent/tasks/T-CL-04-plan-redesign-vertical/spec.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 426 | `final_agent/tasks/T-CL-05-entitlement-migration/impl.md` | active | 6 | internal | allow_task_specific | agent |
| 427 | `final_agent/tasks/T-CL-05-entitlement-migration/spec.md` | active | 6 | internal | allow_task_specific | agent |
| 428 | `final_agent/tasks/T-CL-06-upgrade-downgrade-guard/impl.md` | active | 6 | internal | allow_task_specific | agent |
| 429 | `final_agent/tasks/T-CL-06-upgrade-downgrade-guard/spec.md` | active | 6 | internal | allow_task_specific | agent |
| 430 | `final_agent/tasks/T-IMM-02-branch-settings-override/impl.md` | active | 6 | internal | allow_task_specific | agent |
| 431 | `final_agent/tasks/T-IMM-02-branch-settings-override/spec.md` | active | 6 | internal | allow_task_specific | agent |
| 432 | `final_agent/tasks/T-IMM-03-laundry-weight-snapshot/qa.md` | active | 6 | internal | allow_task_specific | operations,agent |
| 433 | `final_agent/tasks/T-IMM-03-laundry-weight-snapshot/spec.md` | active | 6 | internal | allow_task_specific | operations,agent |
| 434 | `final_agent/tasks/T-IMM-04-petty-cash/impl.md` | active | 6 | sensitive_topic | allow_task_specific | agent |
| 435 | `final_agent/tasks/T-IMM-04-petty-cash/spec.md` | active | 6 | restricted | allow_task_specific | agent |
| 436 | `final_agent/tasks/T-OWNER-PACKAGES/BRAINSTORMING_AND_APPROVED_MAP.md` | active | 6 | restricted | allow_task_specific | agent |
| 437 | `final_agent/tasks/T-OWNER-PACKAGES/SPLIT_IMPLEMENTATION_TASKS.md` | context_only | 6 | sensitive_topic | allow_task_specific | agent |
| 438 | `final_agent/tasks/T-P2-01-tenant-lifecycle/impl.md` | future | 6 | sensitive_topic | allow_task_specific | auth,security,agent |
| 439 | `final_agent/tasks/T-P2-01-tenant-lifecycle/qa.md` | future | 6 | internal | allow_task_specific | auth,security,agent |
| 440 | `final_agent/tasks/T-P2-01-tenant-lifecycle/spec.md` | future | 6 | restricted | allow_task_specific | auth,security,agent |
| 441 | `final_agent/tasks/T-P2-02-tenant-domain-approval/impl.md` | future | 6 | internal | allow_task_specific | auth,security,agent |
| 442 | `final_agent/tasks/T-P2-02-tenant-domain-approval/spec.md` | future | 6 | internal | allow_task_specific | auth,security,agent |
| 443 | `final_agent/tasks/T-P2-03-trial-management-ui/spec.md` | future | 6 | sensitive_topic | allow_task_specific | agent |
| 444 | `final_agent/tasks/T-P2-03-trial-management/impl.md` | future | 6 | restricted | allow_task_specific | agent |
| 445 | `final_agent/tasks/T-P2-03-trial-management/spec.md` | future | 6 | internal | allow_task_specific | agent |
| 446 | `final_agent/tasks/T-P2-04-downgrade-flow/impl.md` | future | 6 | internal | allow_task_specific | agent |
| 447 | `final_agent/tasks/T-P2-04-downgrade-flow/spec.md` | future | 6 | internal | allow_task_specific | agent |
| 448 | `final_agent/tasks/T-P2-05-onboarding-wizard/impl.md` | future | 6 | restricted | allow_task_specific | agent |
| 449 | `final_agent/tasks/T-P2-05-onboarding-wizard/spec.md` | future | 6 | restricted | allow_task_specific | agent |
| 450 | `final_agent/tasks/T-P2-06-support-ticket/impl.md` | future | 6 | sensitive_topic | allow_task_specific | agent |
| 451 | `final_agent/tasks/T-P2-06-support-ticket/qa.md` | future | 6 | sensitive_topic | allow_task_specific | agent |
| 452 | `final_agent/tasks/T-P2-06-support-ticket/spec.md` | future | 6 | internal | allow_task_specific | agent |
| 453 | `final_agent/tasks/T-P2-07-2fa-totp/impl.md` | future | 6 | restricted | allow_task_specific | agent |
| 454 | `final_agent/tasks/T-P2-07-2fa-totp/qa.md` | future | 6 | restricted | allow_task_specific | agent |
| 455 | `final_agent/tasks/T-P2-07-2fa-totp/spec.md` | future | 6 | restricted | allow_task_specific | agent |
| 456 | `final_agent/tasks/T-P2-08-owner-billing-view/spec.md` | future | 6 | restricted | allow_task_specific | payment,financial,agent |
| 457 | `final_agent/tasks/T-P2-08-owner-billing/impl.md` | future | 6 | restricted | allow_task_specific | payment,financial,agent |
| 458 | `final_agent/tasks/T-P2-08-owner-billing/spec.md` | future | 6 | sensitive_topic | allow_task_specific | payment,financial,agent |
| 459 | `final_agent/tasks/T-P2-09-notification-log/impl.md` | future | 6 | sensitive_topic | allow_task_specific | notification,agent |
| 460 | `final_agent/tasks/T-P2-09-notification-log/spec.md` | future | 6 | sensitive_topic | allow_task_specific | notification,agent |
| 461 | `final_agent/tasks/T-P2-10-impersonation-log/impl.md` | future | 6 | internal | allow_task_specific | agent |
| 462 | `final_agent/tasks/T-P2-10-impersonation-log/spec.md` | future | 6 | internal | allow_task_specific | agent |
| 463 | `final_agent/tasks/T-P2-11-multi-tenant-picker/spec.md` | future | 6 | restricted | allow_task_specific | auth,security,agent |
| 464 | `final_agent/tasks/T-P2-11-owner-picker/impl.md` | future | 6 | sensitive_topic | allow_task_specific | agent |
| 465 | `final_agent/tasks/T-P2-12-plan-comparison/impl.md` | future | 6 | internal | allow_task_specific | agent |
| 466 | `final_agent/tasks/T-P2-12-plan-comparison/spec.md` | future | 6 | internal | allow_task_specific | agent |
| 467 | `final_agent/tasks/T-P2-13-manual-payment-approval/impl.md` | future | 6 | sensitive_topic | allow_task_specific | payment,financial,agent |
| 468 | `final_agent/tasks/T-P2-13-manual-payment-approval/spec.md` | future | 6 | sensitive_topic | allow_task_specific | payment,financial,agent |
| 469 | `final_agent/tasks/T-P2-14-banner-targeting/impl.md` | future | 6 | internal | allow_task_specific | agent |
| 470 | `final_agent/tasks/T-P2-14-banner-targeting/spec.md` | future | 6 | internal | allow_task_specific | agent |
| 471 | `final_agent/tasks/T-P2-15-login-anomaly/impl.md` | future | 6 | sensitive_topic | allow_task_specific | agent |
| 472 | `final_agent/tasks/T-P2-15-login-anomaly/spec.md` | future | 6 | sensitive_topic | allow_task_specific | agent |
| 473 | `final_agent/tasks/T-P2-16-invoice-detail/impl.md` | future | 6 | sensitive_topic | allow_task_specific | agent |
| 474 | `final_agent/tasks/T-P2-16-invoice-detail/spec.md` | future | 6 | sensitive_topic | allow_task_specific | agent |
| 475 | `final_agent/tasks/T-P2-17-tenant-activity-log/impl.md` | future | 6 | internal | allow_task_specific | auth,security,agent |
| 476 | `final_agent/tasks/T-P2-17-tenant-activity-log/spec.md` | future | 6 | internal | allow_task_specific | auth,security,agent |
| 477 | `final_agent/tasks/T-P2-18-settings-history/impl.md` | future | 6 | internal | allow_task_specific | agent |
| 478 | `final_agent/tasks/T-P2-18-settings-history/spec.md` | future | 6 | internal | allow_task_specific | agent |
| 479 | `final_agent/tasks/T-P2-19-tenant-health-monitor/impl.md` | future | 6 | internal | allow_task_specific | auth,security,agent |
| 480 | `final_agent/tasks/T-P2-19-tenant-health-monitor/spec.md` | future | 6 | internal | allow_task_specific | auth,security,agent |
| 481 | `final_agent/tasks/T-P2-20-audit-log-export/impl.md` | future | 6 | internal | allow_task_specific | agent |
| 482 | `final_agent/tasks/T-P2-20-audit-log-export/spec.md` | future | 6 | internal | allow_task_specific | agent |
| 483 | `final_agent/tasks/T-P2-21-platform-settings-ui/impl.md` | future | 6 | internal | allow_task_specific | agent |
| 484 | `final_agent/tasks/T-P2-21-platform-settings-ui/spec.md` | future | 6 | internal | allow_task_specific | agent |
| 485 | `final_agent/tasks/T-P2-22-activity-filter/impl.md` | future | 6 | internal | allow_task_specific | agent |
| 486 | `final_agent/tasks/T-P2-22-activity-filter/spec.md` | future | 6 | internal | allow_task_specific | agent |
| 487 | `final_agent/tasks/T-P2-23-banner-schedule/impl.md` | future | 6 | internal | allow_task_specific | agent |
| 488 | `final_agent/tasks/T-P2-23-banner-schedule/spec.md` | future | 6 | internal | allow_task_specific | agent |
| 489 | `final_agent/tasks/T-P2-24-profile-page/impl.md` | future | 6 | restricted | allow_task_specific | agent |
| 490 | `final_agent/tasks/T-P2-24-profile-page/spec.md` | future | 6 | restricted | allow_task_specific | agent |
| 491 | `final_agent/tasks/T-P2-25-addon-purchase/impl.md` | future | 6 | internal | allow_task_specific | agent |
| 492 | `final_agent/tasks/T-P2-25-addon-purchase/spec.md` | future | 6 | internal | allow_task_specific | agent |
| 493 | `final_agent/tasks/T-P2-26-branch-limit-banner/impl.md` | future | 6 | internal | allow_task_specific | agent |
| 494 | `final_agent/tasks/T-P2-26-branch-limit-banner/spec.md` | future | 6 | internal | allow_task_specific | agent |
| 495 | `final_agent/tasks/T-P2-27-user-limit-banner/impl.md` | future | 6 | internal | allow_task_specific | agent |
| 496 | `final_agent/tasks/T-P2-27-user-limit-banner/spec.md` | future | 6 | internal | allow_task_specific | agent |
| 497 | `final_agent/tasks/T-P2-28-export-data-wizard/impl.md` | future | 6 | internal | allow_task_specific | agent |
| 498 | `final_agent/tasks/T-P2-28-export-data-wizard/spec.md` | future | 6 | restricted | allow_task_specific | agent |
| 499 | `final_agent/tasks/T-P2-29-api-key/impl.md` | future | 6 | restricted | allow_task_specific | agent |
| 500 | `final_agent/tasks/T-P2-29-api-key/spec.md` | future | 6 | restricted | allow_task_specific | agent |

## Verdict

```txt
Batch 500 classification works with manual boot allowlist. Most files are task-specific. Raw 1k RAG remains blocked.
```