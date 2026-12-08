import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

/**
 * Source boundary: obsolete product-specific conversational runtime is gone.
 * Do not rebuild telegram.ts / pm-persona / quiet-assistant.
 */
const ROOT = process.cwd();

const DELETED_PATHS = [
  'architecture/src/telegram.ts',
  'architecture/src/lib/context/context-pack.ts',
  'architecture/src/lib/context/__tests__/compose-context.test.ts',
  'architecture/src/lib/context/__tests__/context-pack.test.ts',
  'architecture/src/lib/core/provider-limits.ts',
  'architecture/src/lib/conversation/conversation.ts',
  'architecture/src/lib/conversation/handoff.ts',
  'architecture/src/lib/conversation/small-talk.ts',
  'architecture/src/lib/conversation/__tests__/conversation.test.ts',
  'architecture/src/lib/conversation/__tests__/handoff.test.ts',
  'architecture/src/lib/conversation/pm-persona.ts',
  'architecture/src/lib/conversation/quiet-assistant.ts',
  'config/telegram-controller.json',
];

// architecture/src/cli/omni-experiment-run.ts was a production caller here until
// the Omni experiment runtime was deleted; a file that no longer exists cannot
// import the conversational runtime. Its absence is enforced by
// legacy-experiment-runtime-removed.test.ts, so this list only names files that still exist.
const PRODUCTION_FILES = [
  'architecture/src/lib/core/runtime-config.ts',
  'architecture/src/lib/conversation/workspace-state.ts',
  'architecture/src/server.ts',
  'architecture/src/lib/server/http-app.ts',
  'architecture/src/lib/server/route-handlers.ts',
];

const BANNED_PRODUCTION = [
  'pm-persona',
  'quiet-assistant',
  'buildPmPersona',
  'quietMatchFor',
  'pmPersonaContextBlock',
  'pmPersona',
  'telegramEnvSchema',
  'parseTelegramEnv',
  'TelegramEnv',
  'TELEGRAM_DRY_RUN',
  'TELEGRAM_ALLOWED_CHAT_ID',
  'NOUS_TELEGRAM_DRY_RUN',
  "'telegram'",
  'from Telegram',
];

function read(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8');
}

test('legacy conversational runtime files and telegram controller config are gone', () => {
  for (const rel of DELETED_PATHS) {
    assert.equal(existsSync(join(ROOT, rel)), false, `${rel} must not exist`);
  }
});

test('package.json has no assistant scripts or grammy dependency', () => {
  const pkg = JSON.parse(read('package.json')) as {
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
  };
  for (const name of ['assistant', 'assistant:watch', 'assistant:dry', 'assistant:dry:watch']) {
    assert.equal(pkg.scripts?.[name], undefined, `package.json scripts.${name} must be removed`);
  }
  assert.equal(pkg.dependencies?.grammy, undefined, 'package.json must not depend on grammy');
  assert.equal(pkg.dependencies?.['fuse.js'], undefined, 'package.json must not depend on test-only fuzzy chat matching');
});

test('production callers do not import deleted conversational runtime', () => {
  for (const rel of PRODUCTION_FILES) {
    const src = read(rel);
    for (const token of BANNED_PRODUCTION) {
      assert.ok(!src.includes(token), `${rel} must not mention "${token}"`);
    }
  }
});
