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
const reportPath = path.join(root, "projects/my-monorepo/phase3b_business_control_surface_audit_report.json");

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

function ids(rows) {
  return rows.map((row) => row.id).sort();
}

function allRowsMatch(rows, field, expected) {
  return rows.every((row) => row[field] === expected);
}

function verdict(passed, notes = []) {
  return { passed, status: passed ? "PASS" : "FAIL", notes };
}

async function loadSeedMatrix() {
  const tenants = await prisma.tenant.findMany({
    where: { slug: { in: ["warung-nasi-bakar-mbak-yuni", "toko-berkah-jaya", "laundry-express-bersih", "toko-basic-test"] } },
    include: { branches: { where: { isActive: true }, orderBy: { code: "asc" } } },
    orderBy: { slug: "asc" },
  });
  const users = await prisma.user.findMany({
    where: { username: { in: ["yuni.owner", "budi.owner", "dual.owner", "dewi.kasir", "basic.owner", "budi.owner.laundry"] } },
    include: { roles: { include: { role: true } }, scopeAssignments: true },
    orderBy: { username: "asc" },
  });
  const bySlug = Object.fromEntries(tenants.map((tenant) => [tenant.slug, tenant]));
  const byUser = Object.fromEntries(users.map((user) => [user.username, user]));
  return { tenants, users, bySlug, byUser };
}

async function main() {
  const matrix = await loadSeedMatrix();
  const requiredTenants = ["warung-nasi-bakar-mbak-yuni", "toko-berkah-jaya", "laundry-express-bersih", "toko-basic-test"];
  const requiredUsers = ["yuni.owner", "budi.owner", "dual.owner", "dewi.kasir", "basic.owner", "budi.owner.laundry"];
  const seedChecks = [
    verdict(requiredTenants.every((slug) => matrix.bySlug[slug]), [`tenants=${matrix.tenants.map((tenant) => tenant.slug).join(",")}`]),
    verdict(requiredUsers.every((username) => matrix.byUser[username]), [`users=${matrix.users.map((user) => user.username).join(",")}`]),
  ];

  const sessions = {};
  for (const username of requiredUsers) sessions[username] = await login(username);
  const loginChecks = Object.values(sessions).map((session) => verdict(session.ok, [`${session.username}: status=${session.status || 200}`]));

  const restaurant = matrix.bySlug["warung-nasi-bakar-mbak-yuni"];
  const retail = matrix.bySlug["toko-berkah-jaya"];
  const laundry = matrix.bySlug["laundry-express-bersih"];
  const basic = matrix.bySlug["toko-basic-test"];
  const restaurantBranch = restaurant?.branches?.[0];
  const retailBranches = retail?.branches || [];
  const laundryBranches = laundry?.branches || [];
  const basicBranch = basic?.branches?.[0];

  const tests = [];

  async function ownerTenantsCheck(username, expectedTenantSlugs) {
    const session = sessions[username];
    if (!session?.ok) {
      tests.push({ id: `OWN-${username}`, name: `${username} owner tenant portfolio`, ...verdict(false, ["login failed"]) });
      return;
    }
    const result = await api("/users/me/tenants", { token: session.token });
    const rows = result.json?.data || [];
    const actualSlugs = rows.map((row) => row.slug).sort();
    const expectedSlugs = [...expectedTenantSlugs].sort();
    tests.push({
      id: `OWN-${username}`,
      name: `${username} owner tenant portfolio`,
      endpoint: "/api/v1/users/me/tenants",
      ...verdict(result.ok && JSON.stringify(actualSlugs) === JSON.stringify(expectedSlugs), [`actualSlugs=${actualSlugs.join(",")}`, "branch detail is validated via /branches scope checks"]),
    });
  }

  await ownerTenantsCheck("yuni.owner", ["warung-nasi-bakar-mbak-yuni"]);
  await ownerTenantsCheck("budi.owner", ["toko-berkah-jaya"]);
  await ownerTenantsCheck("dual.owner", ["warung-nasi-bakar-mbak-yuni", "laundry-express-bersih"]);
  await ownerTenantsCheck("basic.owner", ["toko-basic-test"]);
  await ownerTenantsCheck("budi.owner.laundry", ["laundry-express-bersih"]);

  if (sessions["dewi.kasir"]?.ok) {
    const result = await api("/users/me/tenants", { token: sessions["dewi.kasir"].token });
    const rows = result.json?.data || [];
    tests.push({ id: "RBAC-cashier-no-owner-portfolio", name: "cashier cannot see owner tenant portfolio", endpoint: "/api/v1/users/me/tenants", ...verdict(result.ok && rows.length === 0, [`rows=${rows.length}`]) });
  } else {
    tests.push({ id: "RBAC-cashier-no-owner-portfolio", name: "cashier cannot see owner tenant portfolio", ...verdict(false, ["login failed"]) });
  }

  async function branchesCheck({ id, username, tenant, expectedBranchIds }) {
    const session = sessions[username];
    if (!session?.ok) {
      tests.push({ id, name: `${username} branch scope`, ...verdict(false, ["login failed"]) });
      return;
    }
    const result = await api("/branches?limit=50", { token: session.token, headers: tenant ? { "x-tenant-id": tenant.id } : {} });
    const rows = result.json?.data || [];
    tests.push({ id, name: `${username} branch scope`, endpoint: "/api/v1/branches", ...verdict(result.ok && JSON.stringify(ids(rows)) === JSON.stringify([...expectedBranchIds].sort()), [`actual=${ids(rows).join(",")}`, `expected=${[...expectedBranchIds].sort().join(",")}`]) });
  }

  await branchesCheck({ id: "BR-yuni-single-restaurant", username: "yuni.owner", tenant: null, expectedBranchIds: restaurantBranch ? [restaurantBranch.id] : [] });
  await branchesCheck({ id: "BR-budi-retail-multi-branch", username: "budi.owner", tenant: null, expectedBranchIds: retailBranches.map((branch) => branch.id) });
  await branchesCheck({ id: "BR-dual-home-restaurant", username: "dual.owner", tenant: null, expectedBranchIds: restaurantBranch ? [restaurantBranch.id] : [] });
  await branchesCheck({ id: "BR-dual-switch-laundry", username: "dual.owner", tenant: laundry, expectedBranchIds: laundryBranches.map((branch) => branch.id) });
  await branchesCheck({ id: "BR-basic-single-retail", username: "basic.owner", tenant: null, expectedBranchIds: basicBranch ? [basicBranch.id] : [] });
  await branchesCheck({ id: "BR-budi-laundry-multi-branch", username: "budi.owner.laundry", tenant: null, expectedBranchIds: laundryBranches.map((branch) => branch.id) });

  if (sessions["dewi.kasir"]?.ok && restaurantBranch) {
    await branchesCheck({ id: "BR-cashier-branch-limited", username: "dewi.kasir", tenant: null, expectedBranchIds: [restaurantBranch.id] });
  }

  if (sessions["dewi.kasir"]?.ok && laundryBranches[0]) {
    const result = await api("/table-sessions/open", {
      method: "POST",
      token: sessions["dewi.kasir"].token,
      body: { branchId: laundryBranches[0].id, tableCode: "HERMES_UNAUTHORIZED", floor: "Hermes", guestCount: 1 },
    });
    tests.push({ id: "RBAC-cashier-reject-cross-branch-write", name: "cashier cannot open table session outside branch scope", endpoint: "/api/v1/table-sessions/open", ...verdict(result.status === 403, [`status=${result.status}`, `message=${result.json?.message || result.json?.error || ""}`]) });
  }

  if (sessions["yuni.owner"]?.ok && restaurantBranch) {
    const result = await api(`/tables?branchId=${encodeURIComponent(restaurantBranch.id)}&limit=50`, { token: sessions["yuni.owner"].token });
    const rows = result.json?.data || [];
    tests.push({ id: "MOD-restaurant-tables-branch-context", name: "restaurant table/layout data follows selected branch", endpoint: "/api/v1/tables", ...verdict(result.ok && rows.length > 0 && allRowsMatch(rows, "branchId", restaurantBranch.id), [`rows=${rows.length}`, `branchId=${restaurantBranch.id}`]) });
  }

  const allChecks = [...seedChecks, ...loginChecks, ...tests];
  const failed = allChecks.filter((check) => !check.passed);
  const report = {
    status: failed.length === 0 ? "PHASE3B_BUSINESS_CONTROL_SURFACE_PASS" : "PHASE3B_BUSINESS_CONTROL_SURFACE_FAIL",
    mode: "runtime_api_sample_read_only_except_rejected_write_probe",
    api: API,
    summary: { total: allChecks.length, passed: allChecks.length - failed.length, failed: failed.length },
    seedMatrix: {
      tenants: matrix.tenants.map((tenant) => ({ slug: tenant.slug, businessType: tenant.businessType, branchCount: tenant.branches.length })),
      users: matrix.users.map((user) => ({ username: user.username, tenantId: user.tenantId, branchId: user.branchId, roles: user.roles.map((role) => role.role.slug), scopeAssignments: user.scopeAssignments.length })),
    },
    checks: allChecks,
    mitigation: failed.length === 0
      ? "Use this risk-based sample as Phase 3B baseline; expand only if future changes touch tenant/branch/RBAC control surfaces."
      : "Stop promotion; inspect failed control-surface checks before Phase 4 policy work.",
  };
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  if (failed.length > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
