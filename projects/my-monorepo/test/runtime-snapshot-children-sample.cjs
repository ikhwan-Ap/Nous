const { createRequire } = require("module");
const path = require("path");

const backendDir = path.resolve(__dirname, "../../../../my-monorepo/apps/backend");
const requireFromBackend = createRequire(path.join(backendDir, "package.json"));
requireFromBackend("dotenv").config({ path: path.join(backendDir, ".env") });
const { PrismaClient } = requireFromBackend("./prisma/generated/index.js");
const prisma = new PrismaClient();

const API = process.env.HERMES_SMARTPOS_API_URL || "http://localhost:3001/api/v1";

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
  if (!response.ok) {
    throw new Error(`${method} ${pathname} -> ${response.status}: ${JSON.stringify(json)}`);
  }
  return json;
}

async function main() {
  const login = await api("/auth/login", {
    method: "POST",
    body: { username: "dewi.kasir", password: "Demo@2026!" },
  });
  const token = login.data.accessToken;

  const tenant = await prisma.tenant.findUnique({ where: { slug: "warung-nasi-bakar-mbak-yuni" } });
  if (!tenant) throw new Error("Restaurant tenant not found");
  const branch = await prisma.branch.findFirst({ where: { tenantId: tenant.id, code: "WNBMY-01" } });
  if (!branch) throw new Error("Restaurant branch not found");
  const user = await prisma.user.findFirst({ where: { username: "dewi.kasir" } });
  if (!user) throw new Error("Restaurant cashier not found");

  const category = await prisma.productCategory.findFirst({ where: { branchId: branch.id, slug: "makanan" } });
  const nasi = await prisma.product.findFirst({ where: { branchId: branch.id, sku: "RST-MKN-005" } });
  const teh = await prisma.product.findFirst({ where: { branchId: branch.id, sku: "RST-MNM-001" } });
  if (!nasi || !teh) throw new Error("Required component products not found");

  const packageData = {
    tenantId: tenant.id,
    branchId: branch.id,
    categoryId: category?.id ?? null,
    sku: "HERMES-PKG-001",
    slug: "hermes-paket-runtime-audit",
    name: "Hermes Paket Runtime Audit",
    price: 30000,
    costPrice: 0,
    stock: 0,
    unit: "paket",
    isActive: true,
    trackStock: false,
    isStockTracked: false,
    isSellable: true,
    itemType: "package",
    productType: "bundle",
    posType: "restaurant",
    station: "kitchen",
  };

  let packageProduct = await prisma.product.findFirst({ where: { branchId: branch.id, sku: packageData.sku } });
  if (packageProduct) {
    packageProduct = await prisma.product.update({ where: { id: packageProduct.id }, data: packageData });
  } else {
    packageProduct = await prisma.product.create({ data: packageData });
  }

  await prisma.bundleComponent.deleteMany({ where: { bundleProductId: packageProduct.id } });
  await prisma.bundleComponent.createMany({
    data: [
      { tenantId: tenant.id, bundleProductId: packageProduct.id, componentProductId: nasi.id, qty: 1, sortOrder: 1 },
      { tenantId: tenant.id, bundleProductId: packageProduct.id, componentProductId: teh.id, qty: 1, sortOrder: 2 },
    ],
  });

  await prisma.tableSession.updateMany({
    where: { branchId: branch.id, tableCode: "HERMES1", status: { in: ["OPEN", "BILLED"] } },
    data: { status: "VOID", closedAt: new Date() },
  });
  await prisma.table.upsert({
    where: { branchId_code: { branchId: branch.id, code: "HERMES1" } },
    update: { status: "available", isActive: true },
    create: {
      tenantId: tenant.id,
      branchId: branch.id,
      code: "HERMES1",
      floor: "Hermes Runtime",
      capacity: 4,
      status: "available",
      isActive: true,
    },
  });

  const cashierSession = await prisma.cashierSession.create({
    data: {
      tenantId: tenant.id,
      branchId: branch.id,
      userId: user.id,
      module: "restaurant",
      status: "open",
      openingCash: 0,
      notes: "HERMES_RUNTIME_AUDIT",
    },
  });

  const opened = await api("/table-sessions/open", {
    method: "POST",
    token,
    body: {
      branchId: branch.id,
      tableCode: "HERMES1",
      floor: "Hermes Runtime",
      guestCount: 2,
      cashierSessionId: cashierSession.id,
      customerName: "Hermes Runtime Guest",
    },
  });

  const sessionId = opened.data.id;
  await api(`/table-sessions/${sessionId}/orders`, {
    method: "POST",
    token,
    body: {
      branchId: branch.id,
      items: [{ productId: packageProduct.id, name: packageProduct.name, qty: 1, unitPrice: Number(packageProduct.price), station: "kitchen" }],
    },
  });

  const fetched = await api(`/table-sessions/${sessionId}`, { token });
  const item = fetched.data.orders.flatMap((order) => order.items).find((row) => row.productId === packageProduct.id);
  if (!item) throw new Error("Package order item missing from API response");

  const sample = {
    status: (item.snapshot?.children?.length ?? 0) > 0 ? "RUNTIME_SNAPSHOT_CHILDREN_PASS" : "RUNTIME_SNAPSHOT_CHILDREN_FAIL",
    endpoint: `/api/v1/table-sessions/${sessionId}`,
    tableSessionId: sessionId,
    productId: packageProduct.id,
    itemName: item.name,
    childrenCount: item.snapshot?.children?.length ?? 0,
    snapshot: item.snapshot,
  };

  console.log(JSON.stringify(sample, null, 2));
  if (sample.status !== "RUNTIME_SNAPSHOT_CHILDREN_PASS") process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
