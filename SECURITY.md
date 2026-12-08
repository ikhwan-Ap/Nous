# Security Policy

## Reporting a Vulnerability

Please report suspected security vulnerabilities **privately** using GitHub Security Advisories:

- **Report URL:** <https://github.com/ikhwan-Ap/Nous/security/advisories/new>

Do **not** open a public GitHub issue, discussion, or pull request for an undisclosed vulnerability.

When submitting a report, please include:

- The affected component or file path(s) and commit SHA / version.
- Step-by-step reproduction instructions or a minimal proof of concept.
- The security impact and which trust boundary is crossed.
- Any suggested mitigation, if you have one.

Nous is a small, early-stage open-source project. We aim to acknowledge reports within 7 days and coordinate a fix and disclosure timeline with you before publishing details.

## Supported Versions

Nous is pre-1.0 (`v0.1`, run from source). Security fixes land on `main` only; older commits and feature branches are not backported.

| Version / Branch | Supported |
|---|---|
| `main` (`v0.1`) | Yes |
| Older commits / tags | No |

## Architecture and Trust Boundaries

Understanding what Nous isolates — and what it explicitly does **not** isolate — helps distinguish true vulnerabilities from expected local-tool behavior.

### 1. Local HTTP Backend (`127.0.0.1` + Bearer Token)

- The TypeScript server (`architecture/src/server.ts`) binds to `127.0.0.1` by default (`NOUS_V2_BIND`, port `4500`). It is designed as a single-user local service, not an internet-facing server.
- Every `/api/*` endpoint except `GET /api/health` is default-deny and requires a bearer token (`NOUS_V2_API_TOKEN`, minimum 32 characters).
- CORS is restricted to explicit local origins, rate limits are bounded per client, and workspace/directory reads enforce symlink-resolved containment.
- Managed local PostgreSQL (`scripts/nous-desktop.ts`) binds strictly to `127.0.0.1` with a loopback-only `pg_hba.conf` that rejects remote TCP connections.

### 2. Tauri Desktop Shell (CSP + Capabilities)

- `src-tauri/tauri.conf.json` enforces a strict Content Security Policy (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost`), `withGlobalTauri: false`, and `freezePrototype: true`.
- `src-tauri/capabilities/operator.json` restricts IPC to the local `operator` webview (`local: true`) and an explicit allowlist of Nous host/ACP commands. Arbitrary shell execution and remote web content are not granted to the webview.
- Rust IPC handlers verify the operator window label and reject untrusted origins.

### 3. ACP Child Processes (Not Kernel-Sandboxed)

- Local coding harnesses (`cursor-agent`, `agy`, `claude-code` via `claude-agent-acp`, and held `grok-build`) are spawned as child processes **running with the local user's OS privileges**.
- **ACP child processes are NOT kernel-sandboxed** (no container, seccomp/Landlock jail, AppArmor profile, or OS filesystem sandbox is applied by Nous). Treat any harness you run as having the same filesystem and network access as your user account.
- Before spawning a child process, Nous strips unrelated provider API key environment variables so one harness does not inherit another provider's secret. Declared credentials are stored in the OS credential store (or read from a non-empty environment override), never in plaintext keyfiles or database rows.

### 4. ACP Permission Prompts Depend on the Harness Asking

- The Tauri/Rust ACP client (`src-tauri/src/acp/permissions.rs`) evaluates ACP `session/request_permission` requests: non-sensitive paths inside the active workspace auto-allow when `workspaceAutoAllow` is enabled, paths outside the workspace are denied, and in-workspace sensitive files (such as `.env*`, `.git/hooks/*`, `.git/config`, `.npmrc`, `*.pem`, `*.key`, and SSH keys) plus pathless commands prompt the operator interactively (60 s timeout, failing closed to `cancelled`).
- **Protocol boundary:** this policy can only gate operations for which the harness actually sends an ACP `session/request_permission` request. If an underlying CLI performs a native tool action (such as reading or writing a file inside the workspace) without requesting permission over ACP, Nous cannot intercept it at the protocol layer.

### 5. Durable State and Secrets

- PostgreSQL (`nous_events`), memory checkpoints, and tracked Git files are designed to store bounded metadata, relative paths, enums, and cryptographic digests — never raw prompts, transcripts, stdout/stderr, source code bodies, or credentials.

## Scope

### In Scope

- Authentication, authorization, or CORS bypasses on the local `/api/*` server.
- Path traversal, symlink escape, or command/flag injection in backend routes, MCP contracts, or Rust host helpers (`git_inspector`, workspace readers, spawn argument validation).
- Tauri CSP, capability, or operator-window IPC boundary bypasses.
- Cross-harness credential leakage, plaintext secret persistence, or secret leakage into `nous_events`, logs, UI responses, or handoff payloads.
- High-severity vulnerabilities in shipped runtime dependencies.

### Out of Scope

- Vulnerabilities inside third-party agent CLIs, adapters, or model providers (`cursor-agent`, `agy`, `claude-agent-acp`, `grok`, or upstream LLM APIs) — please report those directly to the respective vendor.
- Native file or command operations executed directly by a harness CLI without sending an ACP `session/request_permission` request (see Trust Boundary #3 and #4 above).
- Attacks that already require arbitrary local code execution as the same OS user.
- Exposure resulting from deliberately rebinding the local server to a public network interface without external transport security.
