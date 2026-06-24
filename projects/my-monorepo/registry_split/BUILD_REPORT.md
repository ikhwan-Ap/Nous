# Registry Build Report

Generated: 2026-06-07T16:48:37.377Z
Mode: WRITE
Source: D:\App\laragon\www\JS-Project\hermes\projects\my-monorepo\T016_BATCH_1000_METADATA_TRIAL.md
Project: my-monorepo
Total rows: 1000

## Buckets by retrieval level
- allow_default: 7
- allow_task_specific: 835
- block_default: 158
- context_only: 0

## Buckets by sensitivity
- restricted: 633
- sensitive_topic: 181
- internal: 186

## Output files
- D:\App\laragon\www\JS-Project\hermes\projects\my-monorepo\registry_split\levels\allow-default.entries.yaml (entries=7)
- D:\App\laragon\www\JS-Project\hermes\projects\my-monorepo\registry_split\levels\allow-task-specific.entries.yaml (entries=835)
- D:\App\laragon\www\JS-Project\hermes\projects\my-monorepo\registry_split\levels\block-default.entries.yaml (entries=158)
- D:\App\laragon\www\JS-Project\hermes\projects\my-monorepo\registry_split\sensitivity\restricted.entries.yaml (entries=633)
- D:\App\laragon\www\JS-Project\hermes\projects\my-monorepo\registry_split\sensitivity\sensitive-topic.entries.yaml (entries=181)
- D:\App\laragon\www\JS-Project\hermes\projects\my-monorepo\registry_split\sensitivity\internal.entries.yaml (entries=186)

## Guardrails enforced
- raw_rag_allowed: false in every emitted file
- append-only behavior (existing per-path domain entries left untouched)
- no SmartPOS source modified
