#!/usr/bin/env npx tsx
import 'dotenv/config';
import { migrateLegacyAuditLedger } from '../lib/reporting/control-room.js';
import { DEFAULTS } from '../lib/core/runtime-config.js';

const hermesRoot = process.env.HERMES_ROOT || process.cwd();
const fallbackProject = process.argv.find((arg) => arg.startsWith('--fallback-project='))?.slice('--fallback-project='.length)
  || process.env.HERMES_PROJECT_SLUG
  || DEFAULTS.PROJECT_SLUG;

const result = migrateLegacyAuditLedger(hermesRoot, fallbackProject);
console.log(JSON.stringify({ status: 'AUDIT_LEDGER_MIGRATED', fallbackProject, ...result }, null, 2));
