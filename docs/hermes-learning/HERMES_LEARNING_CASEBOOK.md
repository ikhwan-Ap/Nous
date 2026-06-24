# Hermes Learning Casebook

Goal: make Hermes learn from real runtime failures instead of repeatedly making the same mistakes.

## Case Format

Each case must contain:

- case id
- user input
- bad behavior
- expected behavior
- extracted rule
- regression test idea
- source/evidence requirement
- status: open/fixed/verified

---

## H-14 RETRIEVAL_SYNTHESIS_FAILURE

### Case ID

H-14 RETRIEVAL_SYNTHESIS_FAILURE

### Status

open

### User Input

```txt
Betul yang saya maksud 3 modul RBAC yang tersedia rolenya apa saja berikan saya detailnya
```

### Bad Behavior

```txt
- Hermes dumped raw retrieval snippets/path fragments instead of synthesizing a human answer.
- Raw retrieval snippet leaked to user.
- Answer did not answer the main question.
- Hermes did not synthesize from evidence.
- Source/path/draft metadata became the main answer content.
- Follow-up user clarification was not used well as continuation context.
- Hermes risked inventing or hardcoding modules/roles.
```

### Expected Behavior

Hermes must answer with a concise, human, structured response based on available evidence.

Required behavior:

```txt
- Do not show raw snippets directly to user unless user explicitly asks for raw evidence.
- If user asks “apa saja”, “detailnya”, or “role yang tersedia”, synthesize a structured answer from evidence.
- Resolve role/module/scope only from authoritative project sources.
- If evidence is insufficient, answer NEEDS_EVIDENCE and say which file/source must be checked.
- Put source list at the bottom as a compact source/trust/confidence footer, not as the main answer.
- Do not hardcode module names, role names, tenant assumptions, branch assumptions, or permission mapping.
- Do not use LLM to guess project data that is not present in evidence.
- Do not ask user to “ketik detail” if the user already asked for detail.
- Do not expose raw metadata such as processed_reference_candidate, draft marker, path fragment, or truncated snippet.
```

Expected output properties:

```txt
- Ringkas dan manusiawi.
- Menjawab pertanyaan user.
- Terstruktur berdasarkan evidence yang tersedia.
- Menandai bagian yang belum cukup evidence.
- Menampilkan source/trust/confidence di footer.
- Tidak menampilkan raw metadata seperti processed_reference_candidate, draft marker, path fragment, atau snippet terpotong.
```

### Extracted Rule

Retrieval result is not the final answer. Hermes must synthesize evidence into a structured response. Raw snippets are only shown when user explicitly asks for raw evidence.

No hardcode rule:

```txt
Hermes must not hardcode module names, role names, tenant/branch assumptions, or permission mapping. It must resolve from authority sources or mark NEEDS_EVIDENCE.
```

### Regression Test Idea

Input:

```txt
Betul yang saya maksud 3 modul RBAC yang tersedia rolenya apa saja berikan saya detailnya
```

Expected assertions:

```txt
- no raw snippet dump
- no “ketik detail”
- no hardcoded module/role
- structured synthesized answer
- NEEDS_EVIDENCE if authoritative sources are insufficient
- source footer present
- no processed_reference_candidate
- no draft marker
- no path fragment as main answer
- no truncated snippet as main answer
```

### Source/Evidence Requirement

Hermes must use authority sources before answering project-specific module/role/RBAC detail questions.

Minimum evidence requirement:

```txt
- Current RBAC permission matrix or authoritative role/permission source.
- Module/source mapping that explicitly defines the requested modules.
- Role/source mapping that explicitly defines available roles per module.
- If one of the above is missing, answer NEEDS_EVIDENCE.
```

Footer requirement:

```txt
Sources:
- <file> (trust=<trust>, confidence=<score or percent>)
```

Raw evidence requirement:

```txt
Raw snippets may only be shown when user explicitly asks for raw evidence/source dump.
```

---

## H-15 HARD_CODED_RESPONSE_GATES_BYPASS_LLM

### Status
open

### Bad Behavior
- `isSmallTalk()`, `isTopicIntro()`, and `isAmbiguous()` gates return hardcoded templates without calling search or LLM.
- User gets a canned answer instead of a real synthesized answer.

### Expected Behavior
- Small talk: use LLM for a natural greeting, not a hardcoded template.
- Topic intro: do not block the question; run search + LLM normally.
- Ambiguous: do not return a scope-choice prompt as text; run search + LLM with a note that the user might want to clarify.

### Extracted Rule
Hardcoded response gates must be follow-up-aware and confidence-gated, not eagerly triggered. The default path is search + LLM.

### Regression Test Idea
Input: "oke bahas stock"
Expected: real answer about stock, not "Mau fokus ke apa?"

---

## H-16 GENERAL_TECH_NO_EVIDENCE

### Status
open

### Bad Behavior
- `general_tech` and `off_topic` questions skip search entirely.
- LLM is called with an empty context, leading to hallucination.

### Expected Behavior
- General tech questions should still search Hermes governance docs and templates.
- If no evidence is found, fall back to LLM with a clear "no internal data" disclaimer.

### Extracted Rule
Never skip search for any question type. The general path must attempt a limited evidence search before calling LLM.

### Regression Test Idea
Input: "apa itu dependency injection?"
Expected: searches governance docs; if none found, LLM answers with "Sumber: LLM (pengetahuan umum)" label.

---

## H-17 SEARCH_SCORING_TERM_FREQUENCY_DOMINATES

### Status
open

### Bad Behavior
- `searchSources()` scores by counting term matches (linear).
- A business flow brief with 1 match outranks a governance doc with 100 relevant matches because of `priority * 10` bonus.

### Expected Behavior
- Scoring should use density-based or TF-IDF-like normalization.
- A short, precise doc with 3 matches should outrank a long, noisy doc with 100 matches.

### Extracted Rule
Relevance must dominate over source priority. Priority bonus should be reduced from ×10 to ×1 or ×2.

### Regression Test Idea
Input: "bagaimana flow pembayaran?"
Expected: `payment-financial-clean-summary.md` outranks `stock-inventory.md` even if stock brief has more total matches.

---

## H-18 RAG_SYSTEM_PROMPT_OVERLY_RIGID

### Status
open

### Bad Behavior
- RAG role system prompt forces "3-5 bullet pendek, label WAJIB: Kondisi:/Bukti:/Risiko:/Blocker:/Next:".
- User gets an unnatural, forced-format answer instead of a natural explanation.

### Expected Behavior
- Format should be a soft default, not a hard requirement.
- LLM should choose the best format (bullet, paragraph, table) based on the question.

### Extracted Rule
System prompts should guide, not constrain. Remove mandatory labels and bullet counts.

### Regression Test Idea
Input: "jelaskan flow pembayaran"
Expected: natural paragraph or bullet explanation, not a rigid Kondisi/Bukti/Risiko template.

---

## H-19 EVIDENCE_METADATA_LEAKED_TO_LLM

### Status
open

### Bad Behavior
- `buildContext()` sends `### path (trust=x, score=y)` headers to the LLM.
- LLM reasoning is polluted by raw metadata.

### Expected Behavior
- Context sent to LLM should be clean evidence only.
- Metadata (path, trust, score) should be kept server-side and used for ranking only.

### Extracted Rule
Strip all metadata headers from LLM-facing context. Use clean `Sumber: [nama file]` format.

### Regression Test Idea
Inspect context sent to LLM for any question.
Expected: no `###` headers, no `trust=`, no `score=`.

---

## H-20 INDONESIAN_STEMMING_PRIMITIVE

### Status
open

### Bad Behavior
- `termVariants()` only strips 7 suffixes (`-nya`, `-kan`, `-ing`, `-ed`, `-an`, `-er`, `-s`).
- No prefix handling for Indonesian (`me-`, `mem-`, `men-`, `ber-`, `di-`, `pe-`).
- "pembayaran" does not match "bayar"; "menghapus" does not match "hapus".

### Expected Behavior
- Add conservative Indonesian prefix stripping.
- Maintain a synonym dictionary for common domain terms.

### Extracted Rule
Indonesian search must handle both prefixes and suffixes, or use a synonym mapping.

### Regression Test Idea
Input: "pembayaran"
Expected: matches documents containing "bayar", "payment", "billing".

---

## H-21 ITERATION_PENALTY_DISCOURAGES_RETRY

### Status
fixed

### Bad Behavior
- `critic.ts` subtracts `iterations * 5` from confidence.
- Second iteration loses 5%, third loses 10%.
- This discourages retrying, which is the opposite of the intended behavior.

### Expected Behavior
- Remove iteration penalty.
- Only penalize if the answer does not improve between iterations.

### Extracted Rule
Retrying should not be penalized. Penalize lack of improvement, not the act of retrying.

### Regression Test Idea
Input: any question requiring 2+ iterations.
Expected: confidence should not drop just because iteration count increased.

---

## H-22 MEMORY_FUZZY_MATCH_TOO_LOOSE

### Status
open

### Bad Behavior
- Fuzzy recall requires only 50% token overlap.
- "cek stock permissions" can match "cek payment permissions" if tokens overlap.

### Expected Behavior
- Raise threshold to 75% or 80%.
- Require domain/topic match in addition to token overlap.

### Extracted Rule
Fuzzy matching must be strict enough to avoid cross-topic false positives.

### Regression Test Idea
Input: "cek stock permissions"
Expected: does NOT recall memory for "cek payment permissions".

---

## H-23 KEYWORD_DOMAIN_MISCLASSIFICATION

### Status
open

### Bad Behavior
- `classifyProjectDomain()` uses keyword match only.
- "apa itu pos?" (general question) is classified as `project` mode because "pos" is a project keyword.

### Expected Behavior
- Add negative keywords for definitional/general intent ("apa itu", "pengertian", "definisi").
- Or use confidence threshold: if <70%, treat as general.

### Extracted Rule
Domain classification must distinguish between project-specific queries and general definitional questions about project terms.

### Regression Test Idea
Input: "apa itu pos?"
Expected: `general_tech` or `off_topic`, not `project`.

---

## H-24 ADVISOR_LOOP_DEAD_CODE_FOR_CHAT

### Status
open

### Bad Behavior
- `runAdvisorLoop()` (multi-stage pipeline) is only called from `/api/compose`.
- Regular chat (`/v1/chat/completions`, `/api/ask`) never uses the sophisticated multi-stage pipeline.

### Expected Behavior
- Wire `runAdvisorLoop()` or its stages into the main chat path for high-complexity questions.
- Use feature flag `HERMES_ADVISOR_IN_CHAT` (default false).

### Extracted Rule
The multi-stage pipeline must be available for chat, not just compose endpoint.

### Regression Test Idea
Input: "review arsitektur stock module dengan detail"
Expected: runs planner → reviewer → audit stages, not a single-pass LLM call.

---

## H-15 HARD_CODED_RESPONSE_GATES_BYPASS_LLM

### Status
open

### Bad Behavior
- `isSmallTalk()`, `isTopicIntro()`, and `isAmbiguous()` gates return hardcoded templates without calling search or LLM.
- User gets a canned answer instead of a real synthesized answer.

### Expected Behavior
- Small talk: use LLM for a natural greeting, not a hardcoded template.
- Topic intro: do not block the question; run search + LLM normally.
- Ambiguous: do not return a scope-choice prompt as text; run search + LLM with a note that the user might want to clarify.

### Extracted Rule
Hardcoded response gates must be follow-up-aware and confidence-gated, not eagerly triggered. The default path is search + LLM.

### Regression Test Idea
Input: "oke bahas stock"
Expected: real answer about stock, not "Mau fokus ke apa?"

---

## H-16 GENERAL_TECH_NO_EVIDENCE

### Status
open

### Bad Behavior
- `general_tech` and `off_topic` questions skip search entirely.
- LLM is called with an empty context, leading to hallucination.

### Expected Behavior
- General tech questions should still search Hermes governance docs and templates.
- If no evidence is found, fall back to LLM with a clear "no internal data" disclaimer.

### Extracted Rule
Never skip search for any question type. The general path must attempt a limited evidence search before calling LLM.

### Regression Test Idea
Input: "apa itu dependency injection?"
Expected: searches governance docs; if none found, LLM answers with "Sumber: LLM (pengetahuan umum)" label.

---

## H-17 SEARCH_SCORING_TERM_FREQUENCY_DOMINATES

### Status
open

### Bad Behavior
- `searchSources()` scores by counting term matches (linear).
- A business flow brief with 1 match outranks a governance doc with 100 relevant matches because of `priority * 10` bonus.

### Expected Behavior
- Scoring should use density-based or TF-IDF-like normalization.
- A short, precise doc with 3 matches should outrank a long, noisy doc with 100 matches.

### Extracted Rule
Relevance must dominate over source priority. Priority bonus should be reduced from ×10 to ×1 or ×2.

### Regression Test Idea
Input: "bagaimana flow pembayaran?"
Expected: `payment-financial-clean-summary.md` outranks `stock-inventory.md` even if stock brief has more total matches.

---

## H-18 RAG_SYSTEM_PROMPT_OVERLY_RIGID

### Status
open

### Bad Behavior
- RAG role system prompt forces "3-5 bullet pendek, label WAJIB: Kondisi:/Bukti:/Risiko:/Blocker:/Next:".
- User gets an unnatural, forced-format answer instead of a natural explanation.

### Expected Behavior
- Format should be a soft default, not a hard requirement.
- LLM should choose the best format (bullet, paragraph, table) based on the question.

### Extracted Rule
System prompts should guide, not constrain. Remove mandatory labels and bullet counts.

### Regression Test Idea
Input: "jelaskan flow pembayaran"
Expected: natural paragraph or bullet explanation, not a rigid Kondisi/Bukti/Risiko template.

---

## H-19 EVIDENCE_METADATA_LEAKED_TO_LLM

### Status
open

### Bad Behavior
- `buildContext()` sends `### path (trust=x, score=y)` headers to the LLM.
- LLM reasoning is polluted by raw metadata.

### Expected Behavior
- Context sent to LLM should be clean evidence only.
- Metadata (path, trust, score) should be kept server-side and used for ranking only.

### Extracted Rule
Strip all metadata headers from LLM-facing context. Use clean `Sumber: [nama file]` format.

### Regression Test Idea
Inspect context sent to LLM for any question.
Expected: no `###` headers, no `trust=`, no `score=`.

---

## H-20 INDONESIAN_STEMMING_PRIMITIVE

### Status
open

### Bad Behavior
- `termVariants()` only strips 7 suffixes (`-nya`, `-kan`, `-ing`, `-ed`, `-an`, `-er`, `-s`).
- No prefix handling for Indonesian (`me-`, `mem-`, `men-`, `ber-`, `di-`, `pe-`).
- "pembayaran" does not match "bayar"; "menghapus" does not match "hapus".

### Expected Behavior
- Add conservative Indonesian prefix stripping.
- Maintain a synonym dictionary for common domain terms.

### Extracted Rule
Indonesian search must handle both prefixes and suffixes, or use a synonym mapping.

### Regression Test Idea
Input: "pembayaran"
Expected: matches documents containing "bayar", "payment", "billing".

---

## H-21 ITERATION_PENALTY_DISCOURAGES_RETRY

### Status
fixed

### Bad Behavior
- `critic.ts` subtracts `iterations * 5` from confidence.
- Second iteration loses 5%, third loses 10%.
- This discourages retrying, which is the opposite of the intended behavior.

### Expected Behavior
- Remove iteration penalty.
- Only penalize if the answer does not improve between iterations.

### Extracted Rule
Retrying should not be penalized. Penalize lack of improvement, not the act of retrying.

### Regression Test Idea
Input: any question requiring 2+ iterations.
Expected: confidence should not drop just because iteration count increased.

---

## H-22 MEMORY_FUZZY_MATCH_TOO_LOOSE

### Status
open

### Bad Behavior
- Fuzzy recall requires only 50% token overlap.
- "cek stock permissions" can match "cek payment permissions" if tokens overlap.

### Expected Behavior
- Raise threshold to 75% or 80%.
- Require domain/topic match in addition to token overlap.

### Extracted Rule
Fuzzy matching must be strict enough to avoid cross-topic false positives.

### Regression Test Idea
Input: "cek stock permissions"
Expected: does NOT recall memory for "cek payment permissions".

---

## H-23 KEYWORD_DOMAIN_MISCLASSIFICATION

### Status
open

### Bad Behavior
- `classifyProjectDomain()` uses keyword match only.
- "apa itu pos?" (general question) is classified as `project` mode because "pos" is a project keyword.

### Expected Behavior
- Add negative keywords for definitional/general intent ("apa itu", "pengertian", "definisi").
- Or use confidence threshold: if <70%, treat as general.

### Extracted Rule
Domain classification must distinguish between project-specific queries and general definitional questions about project terms.

### Regression Test Idea
Input: "apa itu pos?"
Expected: `general_tech` or `off_topic`, not `project`.

---

## H-24 ADVISOR_LOOP_DEAD_CODE_FOR_CHAT

### Status
open

### Bad Behavior
- `runAdvisorLoop()` (multi-stage pipeline) is only called from `/api/compose`.
- Regular chat (`/v1/chat/completions`, `/api/ask`) never uses the sophisticated multi-stage pipeline.

### Expected Behavior
- Wire `runAdvisorLoop()` or its stages into the main chat path for high-complexity questions.
- Use feature flag `HERMES_ADVISOR_IN_CHAT` (default false).

### Extracted Rule
The multi-stage pipeline must be available for chat, not just compose endpoint.

### Regression Test Idea
Input: "review arsitektur stock module dengan detail"
Expected: runs planner → reviewer → audit stages, not a single-pass LLM call.
