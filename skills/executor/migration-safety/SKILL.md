---
name: migration-safety
description: Checklist for database migrations — schema changes, data migrations, rollback plans. Use when executor creates or reviews migrations for Laravel/Prisma/raw SQL.
applyTo:
  - smartpos
  - laravel
  - typescript
risk: high
---

# Migration Safety Skill

## When to Use
- Creating new migration
- Reviewing migration PR
- Planning schema change
- Data migration (backfill, transform)
- Before deploy that includes migrations

## Pre-Migration Checklist

- [ ] Migration is reversible (`down()` works)
- [ ] No data loss in `down()` (or documented as irreversible)
- [ ] Column additions are nullable OR have default
- [ ] No table lock on large tables (use batches)
- [ ] Foreign keys: referenced table exists, index on FK column
- [ ] Index additions: won't lock production table for minutes
- [ ] Tested on copy of production data (or staging)

## Safe Patterns

### Adding Column

```php
// ✅ SAFE: nullable, no lock
Schema::table('orders', function (Blueprint $table) {
    $table->string('discount_code')->nullable()->after('total');
});

// ❌ UNSAFE: non-nullable without default on existing table
$table->string('discount_code'); // fails if rows exist
```

### Renaming Column

```php
// ✅ SAFE: 3-step deploy
// Deploy 1: add new column
$table->string('full_name')->nullable();

// Deploy 2: backfill + dual-write
// code writes to both old + new

// Deploy 3: drop old column (after verification)
$table->dropColumn('name');

// ❌ UNSAFE: rename in one step
$table->renameColumn('name', 'full_name'); // breaks running code
```

### Dropping Column/Table

```php
// ✅ SAFE: verify no code references first
// Step 1: Remove all code references
// Step 2: Deploy code without the column usage
// Step 3: Migration drops column in NEXT deploy

// ❌ UNSAFE: drop in same deploy as code change
$table->dropColumn('legacy_field'); // if old code still running = crash
```

### Adding Index

```sql
-- ✅ SAFE: concurrent (PostgreSQL)
CREATE INDEX CONCURRENTLY idx_orders_status ON orders(status);

-- ✅ SAFE: Laravel with raw for large tables
DB::statement('CREATE INDEX CONCURRENTLY ...');

-- ❌ UNSAFE: regular index on 10M+ row table
$table->index('status'); // locks table
```

### Data Migration (Backfill)

```php
// ✅ SAFE: batched
Order::query()
    ->whereNull('discount_code')
    ->chunkById(1000, function ($orders) {
        foreach ($orders as $order) {
            $order->update(['discount_code' => 'NONE']);
        }
    });

// ❌ UNSAFE: update all at once
Order::query()->update(['discount_code' => 'NONE']); // locks entire table
```

## Rollback Plan

Every migration must have:

```
1. down() method that reverses the change
2. If irreversible (data transform):
   - Document in migration comment
   - Backup command before running
   - PM approval required
3. Verification query to confirm success
4. Rollback time estimate
```

## Risk Levels

| Change | Risk | Requires |
|--------|------|----------|
| Add nullable column | 🟢 Low | Standard review |
| Add index (small table) | 🟢 Low | Standard review |
| Add index (large table) | 🟡 Medium | CONCURRENTLY + off-peak |
| Rename column | 🟡 Medium | 3-step deploy |
| Change column type | 🔴 High | PM approval + staging test |
| Drop column | 🔴 High | Verify zero references first |
| Drop table | 🔴 High | PM approval + backup |
| Data backfill (>100K rows) | 🔴 High | Batched + off-peak + PM approval |

## Escalate to PM When

- Any `DROP TABLE` or `DROP COLUMN`
- Changing column type (int→string, etc)
- Adding NOT NULL to existing column
- Modifying payment/billing schema
- Migration touches tenant isolation columns
- Data backfill on production > 100K rows
- Irreversible data transformation
