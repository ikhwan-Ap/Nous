# T-016 Batch 200 Metadata Trial

## Status

```txt
BATCH_200_COMPLETED_METADATA_ONLY
```

## Scope

```txt
No raw RAG indexing.
No Postgre import.
No app code change.
Metadata classification only.
```

## Summary

Total files classified: 200

| Metric | Count |
|---|---:|
| allow_default | 3 |
| allow_task_specific | 196 |
| block_default | 1 |
| restricted | 148 |
| sensitive_topic | 40 |
| internal | 12 |
| active | 195 |
| archived | 1 |
| future | 2 |
| stale | 0 |
| context_only | 2 |

## Category Counts

```json
{
  "reference": 42,
  "tracker": 9,
  "decision": 51,
  "runbook": 1,
  "audit": 30,
  "explanation": 67
}
```

## Safety Category Counts

```json
{
  "secret_keywords": 84,
  "customer_or_personal_data": 105,
  "production_sensitive": 131,
  "payment_sensitive": 164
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
| 6 | `md_mapping/AUTHORITY_ORDER.md` | active | 3 | restricted | allow_task_specific | auth,security,mapping |
| 7 | `md_mapping/BUG_STATUS_UPDATE.md` | active | 3 | restricted | allow_task_specific | mapping |
| 8 | `md_mapping/CONFLICT_MATRIX.md` | active | 3 | restricted | allow_task_specific | mapping |
| 9 | `md_mapping/CROSS_REFERENCE.md` | active | 3 | restricted | allow_task_specific | mapping |
| 10 | `md_mapping/DECISION_LOG_ADR.md` | active | 3 | restricted | allow_task_specific | mapping |
| 11 | `md_mapping/DIATAXIS.md` | active | 3 | restricted | allow_task_specific | mapping |
| 12 | `md_mapping/HERMES_CONTEXT.md` | active | 3 | restricted | allow_task_specific | mapping |
| 13 | `md_mapping/INDEX.md` | active | 3 | sensitive_topic | allow_task_specific | mapping |
| 14 | `md_mapping/INTEGRATION.md` | active | 3 | restricted | allow_task_specific | mapping |
| 15 | `md_mapping/MODULE_DEPENDENCY.md` | active | 3 | restricted | allow_task_specific | mapping |
| 16 | `md_mapping/PHASE_0_VERIFICATION.md` | active | 3 | restricted | allow_task_specific | mapping |
| 17 | `md_mapping/REMINDER.md` | active | 3 | restricted | allow_task_specific | mapping |
| 18 | `md_mapping/RETRIEVAL_ALLOWLIST.md` | active | 3 | sensitive_topic | allow_task_specific | mapping |
| 19 | `md_mapping/RETRIEVAL_GOVERNANCE.md` | active | 3 | restricted | allow_task_specific | mapping |
| 20 | `md_mapping/RUNBOOK.md` | active | 3 | restricted | allow_task_specific | mapping |
| 21 | `md_mapping/SUMMARY.md` | active | 3 | restricted | allow_task_specific | mapping |
| 22 | `md_mapping/TIMELINE.md` | active | 3 | restricted | allow_task_specific | mapping |
| 23 | `md_mapping/UNDOCUMENTED_MODULES.md` | active | 3 | restricted | allow_task_specific | mapping |
| 24 | `md_mapping/UNMAPPED.md` | active | 3 | internal | allow_default | mapping |
| 25 | `md_mapping/VERIFICATION.md` | active | 3 | restricted | allow_task_specific | mapping |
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
| 168 | `final_agent/project/state/ENTITLEMENT_RULES.md` | active | 2 | internal | allow_default | agent |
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
| 179 | `final_agent/project/state/README.md` | active | 2 | internal | allow_default | agent |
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

## Verdict

```txt
Batch 200 classification works. Most files are task-specific; only low-risk high-authority references should be default. Raw 1k RAG remains blocked.
```