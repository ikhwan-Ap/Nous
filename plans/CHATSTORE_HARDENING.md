# ChatStore Hardening Plan

**Source**: Composer file_review R196 findings  
**Status**: DRAFT  
**PM Decision Required**: Yes (localStorage policy)

---

## Context

Review R196 found several issues in the chatStore.ts fixes:
- 2 HIGH severity (security/governance)
- 4 MEDIUM severity (data integrity, race conditions)
- 2 LOW severity (maintainability)

---

## Findings & Proposed Fixes

### 🔴 HIGH — Needs PM Decision

#### H1: localStorage persist without encryption/TTL/scoping
**Risk**: Chat history (potentially PII/secrets) accessible to same-origin scripts, persists across accounts on shared devices.

**Options**:
1. **Remove messages from persist** — only keep `sessionId`
2. **Use sessionStorage** — clears on tab close
3. **Scope storage key to userId** — `chat-storage-${userId}`
4. **Add TTL** — auto-clear after 24h
5. **Keep as-is** — accept risk for UX convenience

**Recommendation**: Option 1 or 3. Chat history is ephemeral; sessionId is what matters for continuity.

#### H2: sessionId not cleared on logout/account change
**Risk**: Different account can resume previous session.

**Fix**: Listen to auth state, call `newSession()` on logout or `activeProject` change.

---

### 🟡 MEDIUM — Fix Now

#### M1: merge doesn't validate Array.isArray
**Risk**: Corrupted localStorage crashes store load.

**Fix**:
```ts
const messages = Array.isArray(p?.messages) ? p.messages : current.messages;
```

#### M2: Error message shown verbatim
**Risk**: Server error may contain internal paths, tokens.

**Fix**:
```ts
content: 'Gagal mengirim pesan. Coba lagi.'
// Log actual error to console/monitoring
```

#### M3: Stale response after newSession (race condition)
**Risk**: Old response appears in new session.

**Fix**: Track request with sessionId or requestId, skip if stale.
```ts
const requestSessionId = get().sessionId;
// ... after fetch ...
if (get().sessionId !== requestSessionId) return; // stale
```

#### M4: merge spreads entire persisted state
**Risk**: Old/corrupt data overwrites runtime fields.

**Fix**: Allowlist only messages + sessionId in merge.

---

### 🟢 LOW — Nice to Have

#### L1: welcomeMessage shared reference
**Risk**: If mutated, affects all future resets.

**Fix**:
```ts
messages: [{ ...welcomeMessage }]
```

#### L2: clearMessages doesn't reset isTyping
**Risk**: Typing indicator stuck if called mid-request.

**Fix**:
```ts
clearMessages: () => set({ messages: [{ ...welcomeMessage }], isTyping: false })
```

---

## Implementation Order

1. **M1** — Array validation (prevents crash)
2. **M2** — Sanitize error (security)
3. **M3** — Race condition guard (correctness)
4. **M4** — Allowlist merge fields (defense in depth)
5. **L1 + L2** — Clone + isTyping reset (quick wins)
6. **H1 + H2** — After PM decision

---

## Estimated Effort

- M1-M4 + L1-L2: ~30 min
- H1-H2: ~15 min after PM decides

---

## Checklist

- [ ] PM decides on localStorage policy (H1)
- [ ] PM decides on session lifecycle (H2)
- [ ] Implement M1-M4
- [ ] Implement L1-L2
- [ ] Implement H1-H2 per PM decision
- [ ] Re-run composer review to verify
- [ ] Typecheck + build pass
