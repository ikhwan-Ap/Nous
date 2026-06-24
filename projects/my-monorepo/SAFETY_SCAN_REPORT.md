# Safety Scan Report — my-monorepo

## Scan Scope

```txt
Root: D:/App/laragon/www/JS-Project/my-monorepo
Filter: .md/.MD only
Mode: read-only
Secret values exposed: no
```

## Method

PowerShell scanned markdown content for sensitive keyword categories and reported only counts/file paths, not matched secret values.

## Result Summary

| Category | Files Matched | Severity | Meaning |
|---|---:|---|---|
| secret_keywords | 260 | high | May mention token/password/secret/API key concepts |
| private_key_blocks | 0 | low | No private key block marker found in MD |
| customer_or_personal_data | 43 | high | May mention customer/personal data concepts |
| production_sensitive | 136 | high | May mention production/deploy/credential concepts |
| payment_sensitive | 113 | high | May mention payment gateway/payment-sensitive concepts |

## Important Interpretation

This is a keyword safety scan, not proof that real secrets exist.

Many matches may be documentation concepts, examples, tasks, or security discussions. However, the corpus is **not safe for raw RAG yet** because sensitive topics are present across many files.

## Safety Verdict

```txt
SAFETY_SCAN_PARTIAL_PASS_WITH_RESTRICTIONS
```

Meaning:

```txt
No private key block marker found, but many files reference sensitive concepts. Raw RAG/indexing should remain blocked until files are classified and filtered.
```

## RAG Permission

```txt
RAG_STATUS=BLOCKED
```

Reason:

```txt
Sensitive category matches exist. Need metadata filter and exclude/review rules first.
```

## Required Before RAG

```txt
1. Exclude archived/legacy/reference snapshots by default.
2. Exclude files matched by secret_keywords unless reviewed.
3. Exclude production_sensitive docs from default retrieval.
4. Exclude payment_sensitive docs unless task explicitly needs payment context.
5. Add per-file metadata: trust_level, lifecycle, sensitivity, retrieval_allowed.
6. Do not store raw matched snippets as public context.
```

## Suggested Sensitivity Metadata

```txt
sensitivity:
  public
  internal
  sensitive_topic
  restricted_review_required
retrieval_allowed:
  true
  false
  task_specific_only
```

## Safe Current Usage

Allowed:

```txt
- use md_mapping summaries
- use HERMES_CONTEXT loading strategy
- use ACTIVE.md as candidate active docs
- create authority order
- create conflict review
```

Not allowed:

```txt
- embed/index all raw MD
- expose matched secret-like snippets
- use sensitive docs as default context
- push to Postgre/RAG as canonical without filter
```
