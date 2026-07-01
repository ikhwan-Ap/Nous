---
name: testing-strategy
description: Guide for writing effective tests — what to test, test structure, naming, mocking strategy. Use when executor needs to add tests or reviewer checks test quality.
applyTo:
  - hermes
  - smartpos
  - typescript
  - laravel
risk: low
---

# Testing Strategy Skill

## When to Use
- Adding tests for new feature
- Reviewing test coverage
- Deciding what to test vs skip
- Fixing flaky tests

## What to Test (Priority Order)

| Priority | What | Why |
|----------|------|-----|
| 1 | Business logic (pure functions) | Highest ROI, no mocking needed |
| 2 | Critical paths (auth, payment, data mutation) | Risk reduction |
| 3 | Edge cases (null, empty, boundary values) | Bug prevention |
| 4 | Integration (API endpoints, DB queries) | Contract verification |
| 5 | Error paths (what happens when X fails) | Reliability |

## What NOT to Test

- ❌ Framework internals (Laravel/Express routing works)
- ❌ Getters/setters with no logic
- ❌ Third-party library behavior
- ❌ Private methods directly (test via public interface)
- ❌ Implementation details (test behavior, not HOW)

## Test Structure (AAA)

```typescript
describe('detectSignal', () => {
  it('returns SIGNAL_LIGHT for simple questions', () => {
    // Arrange
    const input = { question: 'apa itu hermes?', inputSize: 20 };
    
    // Act
    const result = detectSignal(input);
    
    // Assert
    expect(result.tier).toBe('SIGNAL_LIGHT');
    expect(result.handler).toBe('nous_direct');
  });
});
```

## Naming Convention

```
describe('[Module/Function/Class]')
  it('[should/returns/throws] [expected behavior] [when/given condition]')

Examples:
  it('returns SIGNAL_HEAVY when input exceeds 10000 chars')
  it('throws error when database URL is invalid')
  it('should not allow duplicate registration')
```

## Test File Location

```
Colocated (preferred for unit):
  lib/signal-detector.ts
  lib/__tests__/signal-detector.test.ts

Separate (for integration/e2e):
  tests/integration/api-graphify.test.ts
  tests/e2e/telegram-flow.test.ts
```

## Mocking Strategy

```
Rule: Mock at boundaries, not internals.

✅ Mock:
- External APIs (LLM calls, payment gateway)
- Database (for unit tests only)
- File system (when testing logic, not I/O)
- Time (Date.now, setTimeout)

❌ Don't mock:
- The thing you're testing
- Pure utility functions
- Types/interfaces
```

```typescript
// ✅ Good: mock external boundary
const mockLlm = { call: vi.fn().mockResolvedValue({ content: 'test' }) };
const result = await orchestrate({ ...deps, llm: mockLlm });

// ❌ Bad: mocking internal helper
vi.mock('./search.js'); // now you're testing nothing
```

## Laravel Testing

```php
// Feature test (integration)
public function test_order_creation_requires_auth()
{
    $response = $this->postJson('/api/orders', ['item_id' => 1]);
    $response->assertStatus(401);
}

public function test_order_created_with_valid_data()
{
    $user = User::factory()->create();
    $response = $this->actingAs($user)
        ->postJson('/api/orders', ['item_id' => 1, 'qty' => 2]);
    $response->assertStatus(201);
    $this->assertDatabaseHas('orders', ['user_id' => $user->id]);
}

// Unit test (pure logic)
public function test_discount_calculation()
{
    $service = new DiscountService();
    $result = $service->calculate(amount: 100000, code: 'PROMO10');
    $this->assertEquals(90000, $result->final);
}
```

## Minimum Test Coverage Rules

| Domain | Minimum |
|--------|---------|
| Payment/Billing | Every path tested |
| Auth/RBAC | Every role + edge case |
| Data mutation (create/update/delete) | Happy + error path |
| Pure business logic | All branches |
| Utility functions | Input/output pairs |
| UI components | Render + key interactions |

## Flaky Test Fixes

| Symptom | Likely Cause | Fix |
|---------|-------------|-----|
| Passes alone, fails in suite | Shared state | Isolate (fresh DB/mock per test) |
| Random timeout | Async race | Add proper await, increase timeout |
| Works locally, fails CI | Env difference | Pin versions, mock external |
| Passes then fails next run | Time-dependent | Mock Date.now() |
