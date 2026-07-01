---
name: security-execution
description: Security checklist for executor agents before writing code that touches auth, secrets, user input, DB queries, file system, or network. Use when implementing features in sensitive domains.
applyTo:
  - hermes
  - smartpos
  - typescript
  - laravel
  - nextjs
risk: medium
---

# Security Execution Skill

## When to Use
- Writing auth/login/session code
- Handling user input (forms, API params, file uploads)
- Writing DB queries (especially raw/dynamic)
- Accessing file system or executing commands
- Handling secrets/API keys/tokens
- Adding new endpoints/routes

## Pre-Execution Checklist

Before writing code in sensitive domains, verify:

- [ ] Input validated at trust boundary (not deep inside)
- [ ] No secret in source code (use env vars)
- [ ] SQL parameterized (no string concat)
- [ ] File paths validated (no traversal)
- [ ] Auth check on every protected route
- [ ] Rate limiting on public endpoints
- [ ] Error messages don't leak internals

## By Domain

### Authentication / Sessions

```typescript
// ✅ DO
const hash = await bcrypt.hash(password, 12);
const valid = await bcrypt.compare(input, stored);
session.regenerate(); // after login

// ❌ DON'T
if (password === storedPassword) // plaintext compare
req.session.userId = user.id; // without regenerate
jwt.sign(payload, 'hardcoded-secret'); // secret in code
```

### User Input

```typescript
// ✅ DO: validate at boundary
const parsed = schema.parse(req.body); // zod/yup/joi
const safe = sanitizeHtml(input); // if rendering HTML
const clean = path.basename(filename); // strip traversal

// ❌ DON'T
const data = req.body; // raw, unvalidated
const file = `uploads/${req.params.name}`; // path traversal
eval(userInput); // obvious but still happens
new Function(userCode); // same risk
```

### Database

```typescript
// ✅ DO: parameterized
await db.query('SELECT * FROM users WHERE id = $1', [userId]);
await User.findOne({ where: { id: userId } }); // ORM

// ❌ DON'T
await db.query(`SELECT * FROM users WHERE id = ${userId}`); // injection
await db.query(`SELECT * FROM ${tableName}`); // even table names
```

```php
// ✅ DO (Laravel)
User::where('email', $request->email)->first();
DB::select('SELECT * FROM users WHERE id = ?', [$id]);

// ❌ DON'T
DB::select("SELECT * FROM users WHERE id = $id"); // injection
```

### File System

```typescript
// ✅ DO
const resolved = path.resolve(uploadsDir, path.basename(filename));
if (!resolved.startsWith(uploadsDir)) throw new Error('traversal');

// ❌ DON'T
fs.readFile(`./uploads/${userInput}`); // ../../etc/passwd
fs.writeFile(userProvidedPath, data); // arbitrary write
```

### Command Execution

```typescript
// ✅ DO
execFile('git', ['status', '--porcelain'], { cwd: safeDir });
// execFile with array args = no shell injection

// ❌ DON'T
exec(`git log --author="${userName}"`); // shell injection
spawn(userCommand, { shell: true }); // arbitrary command
```

### Secrets

```typescript
// ✅ DO
const apiKey = process.env.API_KEY;
// .env in .gitignore
// secrets in CI/CD env vars

// ❌ DON'T
const apiKey = 'sk-1234567890'; // in source
// .env committed to git
// secrets in docker-compose.yml without .env reference
```

### HTTP Headers & CORS

```typescript
// ✅ DO
app.use(helmet()); // security headers
app.use(cors({ origin: allowedOrigins })); // explicit whitelist
res.setHeader('X-Content-Type-Options', 'nosniff');

// ❌ DON'T
app.use(cors({ origin: '*' })); // open to all
// missing CSP header on pages with user content
```

## Laravel Specific

```php
// ✅ Middleware auth on routes
Route::middleware(['auth:sanctum'])->group(function () { ... });

// ✅ Form requests for validation
class StoreOrderRequest extends FormRequest {
    public function rules() { return ['amount' => 'required|numeric|min:0']; }
}

// ✅ Policies for authorization
$this->authorize('update', $order);

// ✅ Mass assignment protection
protected $fillable = ['name', 'email']; // explicit whitelist

// ❌ DON'T
protected $guarded = []; // everything mass-assignable
```

## When to Escalate to PM

- Adding new auth provider
- Changing permission/RBAC structure
- Adding file upload to new endpoint
- Exposing new public API without rate limit
- Any change to payment/billing flow
- Adding admin-only endpoint

These require PM review via reconcile lane.
