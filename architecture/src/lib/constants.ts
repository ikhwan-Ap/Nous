export const TOPIC_CONFLICTS: Record<string, string[]> = {
  stock: ['C-013'],
  payment: ['C-001', 'C-002'],
  rbac: ['C-014'],
  pos: ['C-013'],
  laundry: ['C-010'],
  restaurant: ['C-007'],
  multi_tenant: ['C-012'],
  sidebar: ['C-014'],
  owner_package: [],
  notification: [],
};

export const ALLOWED_TOPICS = new Set(Object.keys(TOPIC_CONFLICTS));

export const TOPIC_ALIASES: Record<string, string> = {
  stok: 'stock',
  inventory: 'stock',
  permission: 'rbac',
  role: 'rbac',
  tenant: 'multi_tenant',
  multi: 'multi_tenant',
  package: 'owner_package',
};

export const TOPIC_NEXT_ACTIONS: Record<string, string> = {
  stock: 'Buat atau review divergence report sebelum stock cutover.',
  payment: 'Gunakan plan/audit read-only; implementation payment/tax/gateway tetap PM-gated.',
  rbac: 'Audit permission matrix read-only sebelum ubah role/permission.',
  pos: 'Audit session/payment/stock behavior read-only sebelum change.',
  laundry: 'Update stale docs; jangan ubah code otomatis.',
  restaurant: 'Keep KDS/order/payment changes planning-only unless PM approves.',
  multi_tenant: 'Gunakan tenant/branch isolation locked; perubahan butuh PM.',
  sidebar: 'Treat sidebar as UX only; backend guard remains authority.',
  owner_package: 'Keep entitlement tenant-scoped unless PM approves package flow.',
  notification: 'Use read-only matrix/audit; runtime send behavior is PM-gated.',
};

export const TOPIC_PATTERNS: Record<string, RegExp> = {
  stock: /stock|inventory|PHASE_0_VERIFICATION|CONFLICT_MATRIX|AUTHORITY_ORDER|RETRIEVAL/i,
  payment: /payment|financial|billing|BUG_STATUS|CONFLICT_MATRIX|AUTHORITY_ORDER|RETRIEVAL/i,
  rbac: /rbac|permission|role|VERIFICATION|CONFLICT_MATRIX|AUTHORITY_ORDER|RETRIEVAL/i,
  pos: /pos|cashier|stock|payment|CONFLICT_MATRIX|AUTHORITY_ORDER|RETRIEVAL/i,
  laundry: /laundry|CONFLICT_MATRIX|AUTHORITY_ORDER|RETRIEVAL|BUG_STATUS/i,
  restaurant: /restaurant|table|kds|CONFLICT_MATRIX|AUTHORITY_ORDER|RETRIEVAL|BUG_STATUS/i,
  multi_tenant: /tenant|branch|session|CONFLICT_MATRIX|AUTHORITY_ORDER|RETRIEVAL|VERIFICATION/i,
  sidebar: /sidebar|module|permission|CONFLICT_MATRIX|AUTHORITY_ORDER|RETRIEVAL|VERIFICATION/i,
  owner_package: /owner|package|entitlement|plan|AUTHORITY_ORDER|RETRIEVAL|VERIFICATION/i,
  notification: /notification|telegram|whatsapp|channel|AUTHORITY_ORDER|RETRIEVAL|VERIFICATION/i,
};
