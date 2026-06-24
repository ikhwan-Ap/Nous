# SmartPOS Task Index (generated)

Generated: 2026-06-08T00:47:38.944Z
Hermes tasks: 101 | SmartPOS tasks: 136 | ID collisions: 3

## Status summary

| Layer | completed | in_progress | planned | cancelled | unknown |
|---|---:|---:|---:|---:|---:|
| Hermes | 86 | 0 | 12 | 1 | 2 |
| SmartPOS | 108 | 15 | 5 | 5 | 3 |

## SmartPOS active (in_progress + planned)

| ID | Status | Recommend | Source |
|---|---|---|---|
| R-A2-PLATFORM-RBAC-DATA-RECOVERY | in_progress | verify_with_code | final_agent/tasks/R-A2-PLATFORM-RBAC-DATA-RECOVERY |
| R-A3-SMOKE-UI-RECOVERY | in_progress | verify_with_code | final_agent/tasks/R-A3-SMOKE-UI-RECOVERY |
| T-P3-15-restaurant-complaint-flow | planned | wait_pm | final_agent/tasks/T-P3-15-restaurant-complaint-flow |
| T-P3-16-laundry-rewash-status | planned | wait_pm | final_agent/tasks/T-P3-16-laundry-rewash-status |
| T-P3-17-laundry-compensation | planned | wait_pm | final_agent/tasks/T-P3-17-laundry-compensation |
| T-P3-18-laundry-money-refund | planned | wait_pm | final_agent/tasks/T-P3-18-laundry-money-refund |
| T003-recipe-bundle-consumption-engine | in_progress | verify_with_code | final_agent/tasks/T003-recipe-bundle-consumption-engine |
| T004-simple-inventory-reporting | in_progress | verify_with_code | final_agent/tasks/T004-simple-inventory-reporting |
| T0141-platform-settings-scope-expansion-plan | in_progress | verify_with_code | final_agent/tasks/T0141-platform-settings-scope-expansion-plan |
| T0142-role-module-access-hierarchy-recovery | in_progress | verify_with_code | final_agent/tasks/T0142-role-module-access-hierarchy-recovery |
| T0145-permission-data-boundary-audit | in_progress | verify_with_code | final_agent/tasks/T0145-permission-data-boundary-audit |
| T022-branch-settings-resolver | in_progress | verify_with_code | final_agent/tasks/T022-branch-settings-resolver |
| T023-notification-runtime-stabilization-review-fixes | in_progress | verify_with_code | final_agent/tasks/T023-notification-runtime-stabilization-review-fixes |
| T025-tenant-card-scope-smoke | in_progress | verify_with_code | final_agent/tasks/T025-tenant-card-scope-smoke |
| T038-fix-2025sync-enum-dup | planned | wait_pm | final_agent/tasks/T038-fix-2025sync-enum-dup |
| T045-tenant-domain-addon-gate | in_progress | verify_with_code | final_agent/tasks/T045-tenant-domain-addon-gate |
| T046-plan-limit-validator | in_progress | verify_with_code | final_agent/tasks/T046-plan-limit-validator |
| T047-platform-bug-batch | in_progress | verify_with_code | final_agent/tasks/T047-platform-bug-batch |
| T048-platform-ui-redesign-batch | in_progress | verify_with_code | final_agent/tasks/T048-platform-ui-redesign-batch |
| T047 | in_progress | verify_with_code | tasks/T047 |

## SmartPOS dangling (no status.txt/spec)

- T-OWNER-PACKAGES (final_agent/tasks/T-OWNER-PACKAGES) → recommend: update_status
- T0149-subscription-plans-ui-consistency (final_agent/tasks/T0149-subscription-plans-ui-consistency) → recommend: update_status
- _template (final_agent/tasks/_template) → recommend: update_status

## ID collisions (DISAMBIGUATED — 2026-06-09 audit fix)

Hermes tasks now use `H-T-NNN` prefix. SmartPOS tasks use `SP-T-NNN` prefix.

| Old Collision | Hermes ID | SmartPOS ID | Resolution |
|---|---|---|---|
| T045 | H-T-045 (Telegram /source wire) | SP-T-045 (tenant-domain-addon-gate) | Namespace separated |
| T046 | H-T-046 (Postgre /source fallback) | SP-T-046 (plan-limit-validator) | Namespace separated |
| T047 | H-T-047 (pg driver source query) | SP-T-047 (platform-bug-batch) | Namespace separated |

## Posture

Hermes = asisten. Mapping/analisis read-only. Tidak ada eksekusi tanpa persetujuan PM.
Sumber kebenaran status: `final_agent/tasks/<dir>/status.txt`. TASK_LEDGER = task framework Hermes.
