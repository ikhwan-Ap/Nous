const { createRequire } = require("module");
const fs = require("fs");
const path = require("path");

const backendDir = path.resolve(__dirname, "../../../../my-monorepo/apps/backend");
const root = path.resolve(__dirname, "../../..");
const requireFromBackend = createRequire(path.join(backendDir, "package.json"));
requireFromBackend("dotenv").config({ path: path.join(backendDir, ".env") });
const { PrismaClient } = requireFromBackend("./prisma/generated/index.js");
const prisma = new PrismaClient();

const API = process.env.HERMES_SMARTPOS_API_URL || "http://localhost:3001/api/v1";
const DEMO_PASSWORD = process.env.HERMES_SMARTPOS_DEMO_PASSWORD || "Demo@2026!";
const reportPath = path.join(root, "projects/my-monorepo/phase3c_business_control_surface_audit_report.json");

async function api(pathname, { method = "GET", token, body, headers = {} } = {}) {
  const response = await fetch(`${API}${pathname}`, {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await response.json().catch(() => null);
  return { ok: response.ok, status: response.status, json };
}

async function login(username) {
  const result = await api("/auth/login", { method: "POST", body: { username, password: DEMO_PASSWORD } });
  if (!result.ok) return { username, ok: false, status: result.status, error: result.json?.message || result.json };
  return { username, ok: true, token: result.json?.data?.accessToken };
}

function verdict(passed, notes = []) {
  return { passed, status: passed ? "PASS" : "FAIL", notes };
}

async function loadSeedMatrix() {
  const tenants = await prisma.tenant.findMany({
    where: { slug: { in: ["warung-nasi-bakar-mbak-yuni", "toko-berkah-jaya", "toko-basic-test"] } },
    select: { id: true, slug: true },
    orderBy: { slug: "asc" },
  });
  const users = await prisma.user.findMany({
    where: { username: { in: ["yuni.owner", "budi.owner", "basic.owner", "dewi.kasir"] } },
    select: { id: true, username: true, tenantId: true, branchId: true },
    orderBy: { username: "asc" },
  });
  return { tenants, users };
}

async function main() {
  const matrix = await loadSeedMatrix();
  const bySlug = Object.fromEntries(matrix.tenants.map((t) => [t.slug, t]));
  const byUser = Object.fromEntries(matrix.users.map((u) => [u.username, u]));

  const sessions = {};
  for (const username of ["yuni.owner", "budi.owner", "basic.owner", "dewi.kasir"]) {
    sessions[username] = await login(username);
  }

  const tests = [];
  const loginOk = Object.values(sessions).every((s) => s.ok);
  tests.push({ id: "LOGIN-3C", name: "All 3C test users login", ...verdict(loginOk, Object.values(sessions).map((s) => `${s.username}:${s.status || 200}`)) });

  for (const username of ["yuni.owner", "budi.owner", "basic.owner"]) {
    const session = sessions[username];
    if (!session?.ok) continue;
    const result = await api("/subscriptions/my-status", { token: session.token });
    const hasData = result.ok && result.json?.data !== undefined;
    const user = byUser[username];
    const subscription = user ? await prisma.subscription.findUnique({ where: { tenantId: user.tenantId }, include: { plan: true } }) : null;
    const hasRecord = subscription !== null;
    tests.push({
      id: `SUB-my-status-${username}`,
      name: `${username} can read own subscription status`,
      endpoint: "/api/v1/subscriptions/my-status",
      ...verdict(hasData, [`hasRecord=${hasRecord}`, `status=${result.json?.data?.status ?? "null"}`, `daysRemaining=${result.json?.data?.daysRemaining ?? "null"}`]),
    });
  }

  const basicTenant = bySlug["toko-basic-test"];
  if (basicTenant) {
    const userCount = await prisma.user.count({ where: { tenantId: basicTenant.id, deletedAt: null } });
    const subscription = await prisma.subscription.findUnique({
      where: { tenantId: basicTenant.id },
      include: { plan: true },
    });
    const maxUsers = subscription?.plan?.maxUsers ?? 2;
    tests.push({ id: "ENT-basic-user-quota", name: "basic tenant user quota matches plan limit", ...verdict(userCount <= maxUsers, [`current=${userCount}`, `max=${maxUsers}`]) });
  }

  const yuniSession = sessions["yuni.owner"];
  const dewiSession = sessions["dewi.kasir"];

  if (yuniSession?.ok) {
    const result = await api("/notification-logs?limit=5", { token: yuniSession.token });
    tests.push({ id: "NOTIF-owner-read-logs", name: "owner cannot read platform notification logs (403 expected)", endpoint: "/api/v1/notification-logs", ...verdict(result.status === 403, [`status=${result.status}`]) });
  }

  if (dewiSession?.ok) {
    const result = await api("/notification-logs?limit=5", { token: dewiSession.token });
    tests.push({ id: "NOTIF-cashier-log-isolation", name: "cashier cannot read platform notification logs (403 expected)", endpoint: "/api/v1/notification-logs", ...verdict(result.status === 403, [`status=${result.status}`]) });
  }

  if (yuniSession?.ok) {
    const planResult = await api("/plans", { token: yuniSession.token });
    const addOnResult = await api("/add-ons", { token: yuniSession.token });
    tests.push({ id: "PLAN-owner-cannot-read-platform-plans", name: "owner cannot read platform-level plans (403 expected)", endpoint: "/api/v1/plans", ...verdict(planResult.status === 403, [`status=${planResult.status}`]) });
    tests.push({ id: "ADDON-owner-cannot-read-platform-addons", name: "owner cannot read platform-level add-ons (403 expected)", endpoint: "/api/v1/add-ons", ...verdict(addOnResult.status === 403, [`status=${addOnResult.status}`]) });
  }

  const retailTenant = bySlug["toko-berkah-jaya"];
  if (retailTenant) {
    const branchCount = await prisma.branch.count({ where: { tenantId: retailTenant.id, isActive: true } });
    const sub = await prisma.subscription.findUnique({
      where: { tenantId: retailTenant.id },
      include: { plan: true },
    });
    const maxBranches = sub?.plan?.maxBranches ?? null;
    tests.push({
      id: "ENT-retail-branch-quota",
      name: "retail tenant branch count within plan limit (or unlimited)",
      ...verdict(maxBranches === null || branchCount <= maxBranches, [`branches=${branchCount}`, `max=${maxBranches ?? "unlimited"}`]),
    });
  }

  if (basicTenant) {
    const branchCount = await prisma.branch.count({ where: { tenantId: basicTenant.id, isActive: true } });
    const sub = await prisma.subscription.findUnique({
      where: { tenantId: basicTenant.id },
      include: { plan: true },
    });
    const maxBranches = sub?.plan?.maxBranches ?? 1;
    tests.push({
      id: "ENT-basic-branch-quota",
      name: "basic tenant branch count within plan limit",
      ...verdict(branchCount <= maxBranches, [`branches=${branchCount}`, `max=${maxBranches}`]),
    });
  }

  const failed = tests.filter((check) => !check.passed);
  const report = {
    status: failed.length === 0 ? "PHASE3C_BUSINESS_CONTROL_SURFACE_PASS" : "PHASE3C_BUSINESS_CONTROL_SURFACE_FAIL",
    mode: "runtime_api_sample_read_only",
    api: API,
    summary: { total: tests.length, passed: tests.length - failed.length, failed: failed.length },
    seedMatrix: {
      tenants: matrix.tenants.map((t) => ({ slug: t.slug })),
      users: matrix.users.map((u) => ({ username: u.username, tenantId: u.tenantId, branchId: u.branchId })),
    },
    checks: tests,
    mitigation: failed.length === 0
      ? "Use as baseline for notification/entitlement control surface; expand if notification template, plan tier, add-on, or quota logic changes."
      : "Inspect failed checks before promoting to Phase 4 policy.",
  };
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
  if (failed.length > 0) process.exitCode = 1;
}

main()
  .catch((error) => { console.error(error.stack || error.message); process.exitCode = 1; })
  .finally(async () => { await prisma.$disconnect(); });
