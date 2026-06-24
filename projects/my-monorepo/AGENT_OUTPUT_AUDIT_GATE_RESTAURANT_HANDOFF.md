# Agent Output Audit Gate — Restaurant Handoff

## Scope

Read-only audit terhadap `hermes-mapping/source/docs/handoff_restaurant_revisi.md` untuk menilai klaim agent berdasarkan kode aktual SmartPOS di `my-monorepo`.

## Mode

```txt
PHASE_3A_ACTUAL_BRAIN_EVIDENCE_QUALITY_SANDBOX
read_only=true
raw_rag=blocked
autonomous_action=blocked
smartpos_code_change=none
```

## Gate Purpose

Menjawab apakah output agent sudah cukup presisi sebelum PM/agent melanjutkan testing atau perbaikan.

```txt
1. Klaim handoff ada di kode?
2. Backend contract sesuai dengan frontend contract?
3. UI benar-benar render behavior yang diklaim?
4. Klaim mana yang perlu test manual, typecheck, atau follow-up?
5. Apakah ada overclaim dari handoff?
```

## Evidence Sources

| Source | Role |
|---|---|
| `hermes-mapping/source/docs/handoff_restaurant_revisi.md` | Agent handoff claim source |
| `my-monorepo/apps/backend/src/modules/pos/posFacade.snapshot.js` | Snapshot helper evidence |
| `my-monorepo/apps/backend/src/modules/pos/posFacade.validators.js` | POS item snapshot injection evidence |
| `my-monorepo/apps/backend/src/modules/kds/order.service.js` | Restaurant order snapshot injection evidence |
| `my-monorepo/apps/backend/src/modules/pos/posFacade.serviceOrder.js` | Laundry/service order snapshot evidence |
| `my-monorepo/apps/backend/src/modules/pos/pos.service.js` | Transaction retroactive enrichment evidence |
| `my-monorepo/apps/backend/src/modules/tableSession/tableSession.service.js` | Table session retroactive enrichment evidence |
| `my-monorepo/apps/backend/src/modules/cashierSession/*` | Takeover session backend evidence |
| `my-monorepo/apps/admin/src/modules/pos/itemSnapshot.ts` | Frontend snapshot helper evidence |
| `my-monorepo/apps/admin/src/modules/pos/*` | Receipt/history/restaurant cashier UI evidence |
| `my-monorepo/apps/admin/src/modules/tables/*` | Table session UI/type evidence |
| `my-monorepo/apps/admin/src/modules/kitchen/*` | KDS UI/type evidence |
| `my-monorepo/apps/admin/src/app/(dashboard)/pos/refunds/page.tsx` | Refund UI evidence |
| `my-monorepo/apps/admin/src/modules/inventory/InventoryProductsTab.tsx` | Inventory tab evidence |

## Claim Audit Matrix

| ID | Handoff Claim | Evidence | Verdict | Notes |
|---|---|---|---|---|
| C1 | Inventory tab dipisah per tipe: Semua/Barang/Menu/Paket/Add-on/Jasa/Bahan Baku | `InventoryProductsTab.tsx:57`, `InventoryProductsTab.tsx:60`, `InventoryProductsTab.tsx:97` | correct_by_code_read | `itemView` mengirim `itemType`, material pakai `onlyMaterial`/`excludeMaterial`. |
| C2 | Takeover validator menerima `openingCash` dan `shiftId` | `cashierSession.validator.js:48` | correct_by_code_read | Field ada dan optional/nullable. |
| C3 | Takeover backend wajib opening cash bila actor tidak punya assignment shift sesi | `cashierSession.service.js:315`, `cashierSession.service.js:347` | correct_by_code_read | Error code `TAKEOVER_REQUIRES_OPENING_CASH` ada. |
| C4 | Takeover backend pakai defaultOpeningCash bila actor punya assignment | `cashierSession.service.js:323`, `cashierSession.service.js:338` | correct_by_code_read | `resolvedOpeningCash` pakai assignment default jika body kosong. |
| C5 | Frontend API type takeover punya `openingCash` dan `shiftId` | `cashierSessions.api.ts:29` | correct_by_code_read | Type sesuai handoff. |
| C6 | UI proxy/takeover di `ModuleSessionGate.tsx` mengirim `proxyOpeningCash` | `ModuleSessionGate.tsx:433`, `ModuleSessionGate.tsx:577`, `ModuleSessionGate.tsx:585` | partially_correct_label_drift | Kode yang ada adalah proxy open session via `openMutation`, bukan emergency takeover API. Handoff menyebut UI proxy/takeover; perlu label dipisah agar tidak overclaim. |
| C7 | Snapshot helper baru tersedia | `posFacade.snapshot.js:1`, `posFacade.snapshot.js:23`, `posFacade.snapshot.js:44` | correct_by_code_read | `buildBundleChildren`, `buildTransactionItemSnapshot`, `buildOrderItemSnapshot` ada. |
| C8 | POS create inject bundle children ke transaction item snapshot | `posFacade.validators.js:129`, `posFacade.validators.js:271`, `posFacade.validators.js:279` | correct_by_code_read | Bundle components diquery dan snapshot children dibangun. |
| C9 | KDS/order create inject snapshot children | `order.service.js:107`, `order.service.js:175`, `order.service.js:184` | correct_by_code_read | Snapshot source `kds-order`. |
| C10 | Service order finalize inject snapshot | `posFacade.serviceOrder.js:425` | correct_by_code_read_with_limit | Snapshot dibuat untuk laundry service line, tanpa bundle children karena service anchor product. Handoff wording “inject snapshot” benar; “termasuk children” tidak relevan untuk laundry anchor. |
| C11 | Transaction list/get enrich retroaktif children | `pos.service.js:17`, `pos.service.js:127`, `pos.service.js:138` | correct_by_code_read | Enrichment untuk bundle/package missing children ada. |
| C12 | Table session list/get enrich retroaktif children | `tableSession.service.js:58`, `tableSession.service.js:70`, `tableSession.service.js:511` | correct_by_code_read | Enrichment order item snapshot ada. |
| C13 | Frontend transaction type snapshot diperluas children/kind/itemType/productType/source | `api.types.ts:413` | correct_by_code_read | Type ada di `TransactionItem.snapshot`. |
| C14 | Table order item type punya snapshot children | `tableSession.api.ts:18` | correct_by_code_read | Type minimal children ada. |
| C15 | KDS helper type punya snapshot children | `kitchen/helpers.ts:10` | correct_by_code_read | Type minimal children ada. |
| C16 | Shared helper `getSnapshotLabel/getSnapshotChildren` tersedia | `itemSnapshot.ts:24`, `itemSnapshot.ts:28` | correct_by_code_read | Helper safe fallback ada. |
| C17 | Receipt dialog render children | `ReceiptDialog.tsx:79`, `ReceiptDialog.tsx:96` | correct_by_code_read | Children tampil indented dashed border. |
| C18 | Transaction history render children | `TransactionsList.tsx:338`, `TransactionsList.tsx:354` | correct_by_code_read | Children tampil di detail item. |
| C19 | Refund page render children | `page.tsx:225`, `page.tsx:239` | correct_by_code_read | Children tampil untuk item refund. |
| C20 | Table layout panel render children | `TableLayoutView.tsx:896`, `TableLayoutView.tsx:912` | correct_by_code_read | Children tampil pada pesanan meja. |
| C21 | Restaurant cashier render package children | `RestaurantCashierView.tsx:344`, `RestaurantCashierView.tsx:504`, `RestaurantCashierView.tsx:573` | correct_by_code_read | Render ada untuk product card, cart, sent order, summary. |
| C22 | KDS order card render children | `OrderCard.tsx:58` | correct_by_code_read | Children tampil di KDS card. |

## Detected Gaps / Follow-up Checks

| ID | Gap | Risk | Required Check |
|---|---|---|---|
| G1 | `ModuleSessionGate` handoff wording mencampur proxy open session dan emergency takeover API | medium | Pisahkan istilah: proxy open session memakai `/open`, emergency takeover memakai `/takeover`. Cari apakah UI emergency takeover API memang dipakai; saat audit read-only hanya hook/API ada. |
| G2 | Backend snapshot/enrichment terlihat benar, tapi belum dibuktikan lewat API response runtime | medium | Jalankan manual/API test: buat paket → order meja → fetch table session/transaction → cek `snapshot.children`. |
| G3 | UI render children ada, tapi belum dibuktikan visual dengan data real | medium | Jalankan smoke checklist handoff pada restaurant inventory, meja, kasir, receipt, history, refund, KDS. |
| G4 | Service order snapshot tidak membawa bundle children karena memakai hidden service anchor | low | Pastikan requirement laundry memang hanya snapshot label service line, bukan paket inventory bundle. |
| G5 | Inventory tab filter bergantung backend `useProducts` menerima `itemType`, `onlyMaterial`, `excludeMaterial` | medium | Audit endpoint/list product query bila ada bug filter tab. |

## Verification Results

| Check | Command / Source | Result | Status Label |
|---|---|---|---|
| Admin dependency install | `npm.cmd ci` in `my-monorepo/apps/admin` | completed; npm audit reports 3 vulnerabilities | setup_completed_with_audit_warnings |
| Backend dependency install | `npm.cmd ci` in `my-monorepo/apps/backend` | completed; npm audit reports 13 vulnerabilities | setup_completed_with_audit_warnings |
| Admin lint | `npm.cmd run lint` | failed: `next lint` interpreted `lint` as invalid project directory under current Next version | blocked_by_script_compat |
| Admin typecheck | `npm.cmd run type-check` | PASS, no TypeScript errors | verified_by_typecheck |
| Admin unit test | `npm.cmd run test` | PASS: 8 files, 81 tests | verified_by_test |
| Backend Prisma generate | `npm.cmd run db:generate` | PASS: Prisma client generated to `apps/backend/prisma/generated` | setup_completed |
| Backend test | `npm.cmd run test` after DB/seed ready | PASS: 15 files, 134 tests | verified_by_test |
| Backend runtime health | `GET http://localhost:3001/health` | PASS: `status=ok`, `environment=development`, Redis connected | verified_by_runtime_health |
| API response sample for `snapshot.children` | `node hermes/projects/my-monorepo/test/runtime-snapshot-children-sample.cjs` | PASS: `childrenCount=2`, source endpoint `/api/v1/table-sessions/:id`, sample saved to `runtime_snapshot_children_sample.json` | verified_by_runtime_sample |
| Screenshot/visual proof UI render children | deferred | my-monorepo frontend smoke deferred while project is effectively frozen; not a blocker for Hermes learning/evidence gate | deferred_by_project_freeze |
| Smoke checklist result per scenario | deferred | keep as scheduled reminder/future Playwright/manual smoke, not required for current Hermes focus | deferred_by_project_freeze |

## Runtime Verification Labels

```txt
verified_by_code_read=true
verified_by_typecheck=true
verified_by_test=true
verified_by_runtime=true_health_and_snapshot_sample_pass
verified_by_smoke=deferred_by_project_freeze
```

## Gate Verdict

```txt
AGENT_OUTPUT_AUDIT_GATE_VERDICT=PASS_WITH_FOLLOW_UPS
confidence=medium_high
```

Reason:

```txt
Mayoritas klaim handoff terbukti di kode aktual. Admin typecheck/test PASS, backend test PASS, backend health runtime PASS, dan API sample `snapshot.children` PASS. Belum bisa FULL PASS karena belum ada visual proof atau smoke checklist frontend runtime.
```

## Next Safe Action

```txt
1. Jalankan frontend/admin runtime.
2. Jalankan visual smoke dari handoff untuk 11 skenario.
3. Ambil screenshot/visual proof children di meja, kasir, receipt/history/refund/KDS.
4. Jika G1 dikonfirmasi sebagai UI gap, buat task frontend kecil untuk emergency takeover flow atau revisi handoff wording.
```

## Suggested Verification Commands

```txt
cd my-monorepo/apps/admin && npm run type-check
cd my-monorepo/apps/admin && npm run test
cd my-monorepo/apps/backend && npm run test
```

Do not run production migration, raw RAG, autonomous action, or stock cutover for this gate.
