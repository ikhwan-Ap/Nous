import argparse
import json
import os
import sqlite3
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path


def load_local_env():
    env_path = Path(__file__).resolve().parents[1] / ".env"
    if not env_path.exists():
        return
    for raw in env_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


def parse_args():
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", default=str(Path.home() / "AppData" / "Local" / "hermes" / "state.db"))
    parser.add_argument("--base-url", default=os.getenv("HERMES_V2_BASE_URL", "http://127.0.0.1:8731"))
    parser.add_argument("--project-slug", default=os.getenv("HERMES_PROJECT_SLUG", "my-monorepo"))
    parser.add_argument("--limit", type=int, default=200)
    parser.add_argument("--skip", type=int, default=0)
    parser.add_argument("--delay", type=float, default=1.1)
    parser.add_argument("--since", default="")
    parser.add_argument("--commit", action="store_true")
    return parser.parse_args()


def iso_from_ts(value):
    try:
        return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(float(value)))
    except Exception:
        return ""


def load_turns(db_path, limit, since):
    con = sqlite3.connect(db_path)
    con.row_factory = sqlite3.Row
    params = []
    where = "WHERE m.active = 1 AND m.role IN ('user','assistant') AND COALESCE(m.content,'') <> ''"
    if since:
        try:
            ts = time.mktime(time.strptime(since, "%Y-%m-%d"))
        except Exception:
            ts = 0
        if ts:
            where += " AND m.timestamp >= ?"
            params.append(ts)
    rows = con.execute(
        f"""
        SELECT m.session_id, m.role, m.content, m.timestamp, s.source, s.model, s.title, s.cwd
        FROM messages m
        LEFT JOIN sessions s ON s.id = m.session_id
        {where}
        ORDER BY m.timestamp ASC, m.id ASC
        """,
        params,
    ).fetchall()
    turns = []
    pending = None
    for row in rows:
        if row["role"] == "user":
            content = str(row["content"] or "").strip()
            if content.startswith("[System note:") or content.startswith("[System Notice:"):
                continue
            pending = row
            continue
        if row["role"] == "assistant" and pending:
            question = str(pending["content"] or "").strip()
            answer = str(row["content"] or "").strip()
            if question and answer:
                turns.append({
                    "session_id": row["session_id"],
                    "question": question[:4000],
                    "answer": answer[:4000],
                    "timestamp": iso_from_ts(row["timestamp"]),
                    "source": row["source"] or "nous-state-db",
                    "model": row["model"],
                    "title": row["title"],
                    "cwd": row["cwd"],
                })
            pending = None
    return turns[-max(1, limit):]


def post_event(base_url, token, project_slug, turn):
    body = {
        "source": "nous-backfill",
        "eventType": "answer",
        "projectSlug": project_slug,
        "sessionToken": str(turn["session_id"]),
        "severity": "low",
        "summary": f"Nous backfill: {turn['question'][:220]}",
        "payload": {
            "question": turn["question"],
            "answer": turn["answer"],
            "timestamp": turn["timestamp"],
            "sessionId": turn["session_id"],
            "source": turn["source"],
            "model": turn["model"],
            "title": turn["title"],
            "cwd": turn["cwd"],
        },
    }
    req = urllib.request.Request(
        base_url.rstrip("/") + "/api/audit/events",
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        return int(getattr(resp, "status", 0) or 0)


def main():
    load_local_env()
    args = parse_args()
    db = Path(args.db)
    if not db.exists():
        print(f"state db not found: {db}", file=sys.stderr)
        return 2
    turns = load_turns(str(db), args.limit + max(0, args.skip), args.since)
    if args.skip:
        turns = turns[max(0, args.skip):]
    print(json.dumps({"turns_found": len(turns), "commit": args.commit, "db": str(db)}, ensure_ascii=False))
    if not args.commit:
        for turn in turns[-5:]:
            print(json.dumps({"session_id": turn["session_id"], "timestamp": turn["timestamp"], "question": turn["question"][:120]}, ensure_ascii=False))
        return 0
    token = (os.getenv("HERMES_V2_API_TOKEN") or "").strip()
    if not token:
        print("HERMES_V2_API_TOKEN missing", file=sys.stderr)
        return 2
    ok = 0
    failed = 0
    for turn in turns:
        try:
            status = post_event(args.base_url, token, args.project_slug, turn)
            if 200 <= status < 300:
                ok += 1
            else:
                failed += 1
            if args.delay > 0:
                time.sleep(args.delay)
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            failed += 1
            print(f"post failed: {exc}", file=sys.stderr)
    print(json.dumps({"posted": ok, "failed": failed}, ensure_ascii=False))
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
