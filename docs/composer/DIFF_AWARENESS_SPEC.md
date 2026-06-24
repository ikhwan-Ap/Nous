# A5 — Diff Awareness Spec

**Artifact:** A5
**Status:** Spec (analysis-only). Runtime NOT_ENABLED.
**Purpose:** Hermes paham apa yang sedang berubah di repo (git status + git log read-only) untuk memperkaya context pack dan deteksi risiko.

---

## 1. Lingkup

```txt
Read-only: git status --porcelain, git diff --stat, git log --oneline.
Tidak menjalankan: commit, push, reset, checkout (dengan argumen file), clean.
```

## 2. Input/Output

Input: working tree path.
Output: `DiffState`:

```json
{
  "branch": "main",
  "ahead": 0,
  "behind": 0,
  "modified": [{ "path": "...", "status": "M|A|D|??", "diff_stat": "+x -y" }],
  "staged":   [{ "path": "...", "status": "M|A|D" }],
  "untracked":[ "..." ],
  "recent_commits": [{ "sha": "...", "subject": "...", "files": ["..."] }]
}
```

## 3. Pipeline

```txt
1. parse `git status --porcelain=v2 --branch`
2. parse `git diff --stat` untuk modified
3. parse `git log -10 --name-only --pretty=format:%H||%s` untuk recent commits
4. crossref dengan high-risk zones (A4)
   -> tag "risk_match: P-005|P-007|P-009|..."
5. sertakan ke context pack di `repo_context.recent_changes`
```

## 4. Risk Cross-check

| Path pattern | Tag |
|--------------|-----|
| `apps/backend/src/auth/`, `role.seed.js`, `permissions.json` | P-005 (RBAC) |
| `apps/backend/src/payment/`, `billing/`, `tax`, `fee` | P-007 |
| `apps/backend/src/stock/`, `inventory`, `StockBalance`, `Product.stock` | P-009 |
| `apps/backend/src/tenant/`, `branch`, `scopeAssignment` | P-004 |
| `notification/`, `whatsapp`, `telegram` | P-008 |
| `apps/backend/prisma/schema.prisma` | migration -> P-009/P-007 |
| `final_decision/**` | canonical authority -> require PM |

Hermes critic auto-flag kalau working tree menyentuh zona risiko tanpa PM gate aktif.

## 5. Penggunaan

```txt
- Context pack: kasih agent sinyal "file X baru berubah, coba cross-check"
- Critic gate: kalau klaim tentang file yang TIDAK ada di diff, tandai
- Anti-repeat: kalau commit terakhir membahas hal sama, tampilkan "sudah ada di sha N"
- Audit: log diff state per mission
```

## 6. Bukan tugas A5

```txt
- Bukan auto-merge, bukan rebase, bukan stash.
- Bukan eksekusi edit; A5 hanya read git state.
```

## 7. Acceptance

- Modified `role.seed.js` -> tagged P-005 -> critic warn jika query bukan RBAC.
- Modified `schema.prisma` + `src/payment/*` -> tagged P-007 + migration -> NEEDS_PM_APPROVAL.
- Working tree clean -> recent_commits tetap terisi untuk konteks 10 commit terakhir.
