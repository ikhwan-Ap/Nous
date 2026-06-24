const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "../../..");
const bmadDir = path.join(root, "framework/compat/bmad");
const reportPath = path.join(bmadDir, "bmad_verification_report.json");

const requiredFiles = [
  "BMAD_COMPAT_DECISION.md",
  "BMAD_ROLE_MAPPING.md",
  "BMAD_HANDOFF_MINIMAL.md",
  "BMAD_REVIEW_GATE_ADAPTER.md",
  "BMAD_SMOKE_TEST.md",
];

function read(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath, "utf8");
}

function verdict(passed, notes = []) {
  return { passed, status: passed ? "PASS" : "FAIL", notes };
}

const checks = [];

for (const file of requiredFiles) {
  const content = read(path.join(bmadDir, file));
  checks.push({
    id: `FILE-${file}`,
    name: `${file} exists and readable`,
    ...verdict(content !== null, [`size=${content ? content.length : 0}`]),
  });
}

const decision = read(path.join(bmadDir, "BMAD_COMPAT_DECISION.md"));
if (decision) {
  checks.push({
    id: "RULE-hermes-wins",
    name: "Hermes governance wins declared",
    ...verdict(decision.includes("Hermes governance always wins over BMAD"), []),
  });
  checks.push({
    id: "RULE-no-raw-rag",
    name: "Raw RAG explicitly blocked",
    ...verdict(decision.includes("Do not open raw RAG"), []),
  });
  checks.push({
    id: "RULE-no-autonomous-action",
    name: "Autonomous action explicitly blocked",
    ...verdict(decision.includes("Do not enable autonomous action"), []),
  });
  checks.push({
    id: "RULE-sandbox-status",
    name: "Status declared as DRAFT/SANDBOX",
    ...verdict(decision.includes("DRAFT / SANDBOX"), []),
  });
}

const roleMap = read(path.join(bmadDir, "BMAD_ROLE_MAPPING.md"));
if (roleMap) {
  checks.push({
    id: "ROLE-agent1-defined",
    name: "Agent-1 role defined",
    ...verdict(roleMap.includes("Agent-1") && roleMap.includes("Architect / Planner / Thinking"), []),
  });
  checks.push({
    id: "ROLE-agent2-defined",
    name: "Agent-2 role defined",
    ...verdict(roleMap.includes("Agent-2") && roleMap.includes("Executor / Programmer"), []),
  });
  checks.push({
    id: "ROLE-agent3-defined",
    name: "Agent-3 role defined",
    ...verdict(roleMap.includes("Agent-3") && roleMap.includes("QA / Reviewer / Auditor"), []),
  });
  checks.push({
    id: "ROLE-pm-defined",
    name: "PM/User final approval defined",
    ...verdict(roleMap.includes("PM/User") && roleMap.includes("Final Approval"), []),
  });
}

const handoff = read(path.join(bmadDir, "BMAD_HANDOFF_MINIMAL.md"));
if (handoff) {
  checks.push({
    id: "HANDOFF-a1-to-a2",
    name: "Agent-1 to Agent-2 handoff template exists",
    ...verdict(handoff.includes("Agent-1 → Agent-2 Handoff"), []),
  });
  checks.push({
    id: "HANDOFF-a2-to-a3",
    name: "Agent-2 to Agent-3 handoff template exists",
    ...verdict(handoff.includes("Agent-2 → Agent-3 Handoff"), []),
  });
  checks.push({
    id: "HANDOFF-evidence-required",
    name: "Evidence requirements table exists",
    ...verdict(handoff.includes("Required Evidence Per Handoff"), []),
  });
  checks.push({
    id: "HANDOFF-stop-conditions",
    name: "Stop conditions defined",
    ...verdict(handoff.includes("Stop Conditions (Universal)"), []),
  });
}

const review = read(path.join(bmadDir, "BMAD_REVIEW_GATE_ADAPTER.md"));
if (review) {
  checks.push({
    id: "REVIEW-verdict-values",
    name: "Review verdict values defined (PASS/PASS_WITH_FOLLOW_UPS/BLOCKED/FAIL)",
    ...verdict(
      review.includes("PASS") &&
      review.includes("PASS_WITH_FOLLOW_UPS") &&
      review.includes("BLOCKED") &&
      review.includes("FAIL"),
      []
    ),
  });
  checks.push({
    id: "REVIEW-agent3-no-approve",
    name: "Agent-3 cannot approve final action",
    ...verdict(review.includes("Do not approve final action directly"), []),
  });
  checks.push({
    id: "REVIEW-high-risk-pm",
    name: "High-risk areas require PM approval",
    ...verdict(review.includes("High-Risk Areas Requiring PM Approval"), []),
  });
}

const smoke = read(path.join(bmadDir, "BMAD_SMOKE_TEST.md"));
if (smoke) {
  checks.push({
    id: "SMOKESCENARIO-defined",
    name: "Smoke test scenario defined",
    ...verdict(smoke.includes("Scenario:"), []),
  });
}

const failed = checks.filter((c) => !c.passed);
const report = {
  status: failed.length === 0 ? "BMAD_COMPAT_VERIFICATION_PASS" : "BMAD_COMPAT_VERIFICATION_FAIL",
  mode: "read_only_verification",
  summary: { total: checks.length, passed: checks.length - failed.length, failed: failed.length },
  checks,
  conclusion: failed.length === 0
    ? "BMAD compat layer structure and governance constraints verified. Ready as sandbox only."
    : "Some BMAD compat layer checks failed. Review before use.",
};

fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
if (failed.length > 0) process.exitCode = 1;
