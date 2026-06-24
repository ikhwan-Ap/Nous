const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "../../..");
const workspace = path.resolve(root, "..");
const registryPath = path.join(root, "projects/my-monorepo/DEFERRED_SMOKE_AND_AUTONOMOUS_TEST_REGISTRY.md");
const patternPath = path.join(root, "PHASE_3A_AUDIT_GATE_PATTERN.md");
const moduleGatePath = path.join(workspace, "my-monorepo/apps/admin/src/components/shared/ModuleSessionGate.tsx");
const cashierApiPath = path.join(workspace, "my-monorepo/apps/admin/src/modules/cashier-sessions/cashierSessions.api.ts");
const reportPath = path.join(root, "projects/my-monorepo/phase3a_autonomous_test_loop_report.json");

const mode = process.argv.includes("--run-read-only") ? "run-read-only" : "dry-run";

function read(filePath) {
  if (!fs.existsSync(filePath)) throw new Error(`Missing file: ${filePath}`);
  return fs.readFileSync(filePath, "utf8");
}

function parseRegistry(markdown) {
  return markdown
    .split(/\r?\n/)
    .filter((line) => line.startsWith("| SMK-"))
    .map((line) => {
      const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
      return {
        id: cells[0],
        sourceTask: cells[1],
        check: cells[2],
        type: cells[3],
        status: cells[4],
        risk: cells[5],
        trigger: cells[6],
        evidenceTarget: cells[7],
        stopCondition: cells[8],
      };
    });
}

function requireIncludes(name, content, expected) {
  const missing = expected.filter((text) => !content.includes(text));
  return { name, passed: missing.length === 0, missing };
}

function runCodeReadChecks() {
  const moduleGate = read(moduleGatePath);
  const cashierApi = read(cashierApiPath);
  return [
    requireIncludes("ModuleSessionGate proxy open evidence", moduleGate, ["proxyOpeningCash", "openMutation"]),
    requireIncludes("Cashier takeover API type evidence", cashierApi, ["takeover", "openingCash", "shiftId"]),
  ];
}

function main() {
  const registry = read(registryPath);
  const pattern = read(patternPath);
  const items = parseRegistry(registry);
  const pending = items.filter((item) => item.status === "pending");
  const deferred = items.filter((item) => item.status === "deferred");
  const passed = items.filter((item) => item.status === "passed");
  const baseChecks = [
    requireIncludes("Audit pattern boundary", pattern, ["read_only=true", "autonomous_action=blocked", "Stop on failure/ambiguity"]),
    requireIncludes("Registry loop boundary", registry, ["autonomous_test_loop=allowed_read_only", "Jangan auto-fix", "raw RAG indexing/import"]),
  ];
  const codeReadChecks = mode === "run-read-only" ? runCodeReadChecks() : [];
  const checks = [...baseChecks, ...codeReadChecks];
  const failed = checks.filter((check) => !check.passed);
  const report = {
    status: failed.length === 0 ? "PHASE3A_AUTONOMOUS_TEST_LOOP_PASS" : "PHASE3A_AUTONOMOUS_TEST_LOOP_FAIL",
    mode,
    registry: {
      total: items.length,
      passed: passed.length,
      pending: pending.map((item) => item.id),
      deferred: deferred.map((item) => item.id),
    },
    checks,
    next: mode === "dry-run" ? "Run with --run-read-only to execute code-read checks only." : "Keep deferred visual smoke blocked until frontend/admin runtime approval.",
  };
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  if (failed.length > 0) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
