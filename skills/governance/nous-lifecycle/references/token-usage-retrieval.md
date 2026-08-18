# Token Usage Retrieval Patterns

## Primary Source: `state.db` (authoritative)

The actual token usage is in the **SQLite state.db**:

```
~/AppData/Local/hermes/state.db
```

### Schema: `sessions` table columns relevant to usage:
- `input_tokens`, `output_tokens`, `reasoning_tokens`
- `cache_read_tokens`, `cache_write_tokens`
- `estimated_cost_usd`, `actual_cost_usd`
- `message_count`, `tool_call_count`, `model`, `source`

### Working Retrieval Script (Windows)

**IMPORTANT**: On this Windows host, `python` may not be in PATH. Use `uv run python`:
```bash
uv run python <script.py>
```

Or write the script to a temporary file and execute it:
```bash
uv run python "<temporary-directory>/token_usage.py"
```

**Complete working script** (2026-06-09 verified):
```python
import sqlite3, json, os

db = os.path.expanduser("~/AppData/Local/hermes/state.db")
conn = sqlite3.connect(db)
cur = conn.cursor()

cur.execute("SELECT id, source, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, estimated_cost_usd, actual_cost_usd, message_count, tool_call_count, title FROM sessions")
cols = [d[0] for d in cur.description]
rows = cur.fetchall()

print("=== Token Usage Per Session ===")
for row in rows:
    d = dict(zip(cols, row))
    inp = d["input_tokens"] or 0
    out = d["output_tokens"] or 0
    cr = d["cache_read_tokens"] or 0
    cw = d["cache_write_tokens"] or 0
    reason = d["reasoning_tokens"] or 0
    est = d["estimated_cost_usd"] or 0
    msgs = d["message_count"] or 0
    tools = d["tool_call_count"] or 0
    title = str(d["title"])[:80] if d["title"] else "N/A"
    print(f"Session: {d['id']}")
    print(f"  Source: {d['source']} | Model: {d['model']}")
    print(f"  Title: {title}")
    print(f"  Input: {inp:,} | Output: {out:,} | Reasoning: {reason:,}")
    print(f"  Cache Read: {cr:,} | Cache Write: {cw:,}")
    print(f"  Messages: {msgs} | Tool calls: {tools}")
    print(f"  Est Cost: ${est:.4f}")
    print()

# Totals
total_in = sum(row[cols.index("input_tokens")] or 0 for row in rows)
total_out = sum(row[cols.index("output_tokens")] or 0 for row in rows)
total_reason = sum(row[cols.index("reasoning_tokens")] or 0 for row in rows)
grand = total_in + total_out + total_reason
print(f"=== TOTAL: {grand:,} tokens (in={total_in:,}, out={total_out:,}, reason={total_reason:,}) ===")
```

### Current Session Token Usage
The current session's usage is NOT yet written to `state.db` until the session ends. To see it, query the most recent session entry.

## Secondary Sources (may not exist)
- `sessions.json` — session metadata but token counts often null/0
- `session-stats.json` — may not exist if tracking disabled

## Pitfalls
- `python` may not be in PATH on Windows → use `uv run python`
- `sqlite3` CLI may not be installed → use Python's built-in `sqlite3` module
- Current session tokens not visible in DB until session ends
- `execute_code` tool uses different Python path than terminal
