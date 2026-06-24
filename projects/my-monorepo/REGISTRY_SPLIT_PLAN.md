# Registry Split Plan — my-monorepo

## Status

```txt
REGISTRY_SPLIT_PLAN_DRAFT_METADATA_ONLY
```

## Purpose

Memecah hasil T-016 batch 1000 metadata classification menjadi registry yang lebih aman untuk review manusia dan retrieval terbatas.

## Source Inputs

| Source | Role |
|---|---|
| `my-monorepo/md_mapping/MD_REGISTRY.yaml` | current actual registry / source schema |
| `projects/my-monorepo/T016_BATCH_1000_METADATA_TRIAL.md` | 1000-file metadata classification evidence |
| `projects/my-monorepo/T016_BATCH_500_SPOT_CHECK.md` | classifier refinement evidence |
| `my-monorepo/md_mapping/RETRIEVAL_ALLOWLIST.md` | manual boot allowlist |
| `my-monorepo/md_mapping/RETRIEVAL_GOVERNANCE.md` | retrieval rules |

## Batch 1000 Summary

```txt
Total files classified: 1000
allow_default: 7
allow_task_specific: 835
block_default: 158
restricted: 633
sensitive_topic: 181
internal: 186
active: 556
archived: 157
future: 153
context_only: 134
```

## Split Structure

```txt
registry_split/
  registry.index.yaml
  domains/
    governance.yaml
    stock.yaml
    rbac-security.yaml
    payment-financial.yaml
    agent-framework.yaml
    operations.yaml
    notification.yaml
  levels/
    boot-default.yaml
    task-specific.yaml
    block-default.yaml
    context-only.yaml
  sensitivity/
    restricted.yaml
    sensitive-topic.yaml
    internal.yaml
```

## Split Rules

```txt
1. Manual boot allowlist remains exactly 7 files.
2. High-risk domains are never default.
3. Restricted/sensitive_topic files are task-specific unless explicitly in boot allowlist.
4. Archived files are block_default.
5. Legacy agent docs are context_only/task_specific.
6. Registry split is metadata-only; it does not approve RAG.
```

## High-Risk Domains First

| Domain | Reason | Initial Policy |
|---|---|---|
| stock | Product.stock vs StockBalance staged migration | task_specific_only |
| rbac/security | permission, tenant isolation, auth | task_specific_only |
| payment/financial | billing, invoice, PKP, gateway | task_specific_only |

## Next Gate

```txt
After split files exist, validate 3 domain registry files:
1. stock.yaml
2. rbac-security.yaml
3. payment-financial.yaml

Then run Raw-to-Clean validation for each domain.
```

## Hard Blocks

```txt
- no raw RAG
- no Postgre raw import
- no canonical promotion
- no stock cutover
- no autonomous execution
```
