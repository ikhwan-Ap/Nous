import { execFileSync } from 'child_process';

export type RepoSecurityFinding = {
  type: 'secret_pattern' | 'destructive_change' | 'scope_violation';
  detail: string;
  severity: 'block' | 'warn';
};

export type RepoSecurityReview = {
  ok: boolean;
  findings: RepoSecurityFinding[];
};

const SECRET_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/i,
  /\b(?:api[_-]?key|secret|token|password|passwd|pwd)\b\s*[:=]\s*['\"]?[^\s'\"]{12,}/i,
  /\b(?:ghp|gho|ghu|ghs|glpat|sk)-[A-Za-z0-9_-]{16,}\b/i,
];

function gitDiff(repoRoot: string): string {
  try {
    return execFileSync('git', ['diff', '--', '.'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 2_000_000 });
  } catch {
    return '';
  }
}

export function reviewPendingDiff(repoRoot: string, allowedFiles: string[] = []): RepoSecurityReview {
  const diff = gitDiff(repoRoot);
  const findings: RepoSecurityFinding[] = [];
  if (!diff.trim()) return { ok: true, findings };

  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(diff)) findings.push({ type: 'secret_pattern', detail: 'pending diff matches secret-like pattern', severity: 'block' });
  }

  if (/^diff --git a\/(.+?) b\/(.+)$/gm.test(diff) && allowedFiles.length) {
    const allowed = new Set(allowedFiles.map((f) => f.replace(/\\/g, '/')));
    for (const match of diff.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)) {
      const file = (match[2] || '').replace(/\\/g, '/');
      if (file && !allowed.has(file)) findings.push({ type: 'scope_violation', detail: `pending diff outside allowedFiles: ${file}`, severity: 'warn' });
    }
  }

  if (/^deleted file mode |^--- a\/.+\n\+\+\+ \/dev\/null/m.test(diff)) {
    findings.push({ type: 'destructive_change', detail: 'pending diff contains file deletion', severity: 'block' });
  }

  return { ok: !findings.some((f) => f.severity === 'block'), findings };
}
