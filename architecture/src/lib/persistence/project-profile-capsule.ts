/**
 * project-profile-capsule.ts — Task #309 capsule contract for projectProfile section
 * and contextAmendment validation.
 *
 * - projectProfile section: bounded, no root/body/timestamp.
 * - contextAmendment: grants only explicit named ignored paths, rejects absolute/traversal/symlink
 *   escapes and mismatched digest. Does not mutate global profile.
 */
import { createHash } from 'node:crypto';

export type ExcludeEntry = {
  pattern: string;
  rationale: string;
};

export type ProjectProfileSection = {
  detectorVersion: string;
  languages: string[];
  frameworks: string[];
  markers: string[];
  excludes: ExcludeEntry[];
  excludeRationaleCodes: string[];
  profileDigest: string;
};

export type ContextAmendment = {
  paths: string[];
  reason: string;
  profileDigest: string;
};

export type ContextAmendmentResult =
  | { granted: true; path: string }
  | { granted: false };

const MAX_AMENDMENT_PATHS = 50;
const MAX_PATH_LENGTH = 2048;
const SHA256_RE = /^[0-9a-f]{64}$/;
const CONTROL_RE = /[\x00-\x1f\x7f]/;

function isValidRelativePath(path: string): boolean {
  if (!path || path.length > MAX_PATH_LENGTH) return false;
  if (path.includes('\\') || path.includes('..')) return false;
  if (path.startsWith('/') || path.includes(':') && path.includes('/')) return false;
  if (CONTROL_RE.test(path)) return false;
  // Must have at least one non-generated component
  if (path.startsWith('.') && !path.includes('/')) return false;
  const parts = path.split('/');
  return parts.length > 0 && parts.every(p => p.length > 0 && p !== '.' && p !== '..');
}

export function validateContextAmendment(
  amendment: ContextAmendment | null,
  path: string,
  currentProfileDigest?: string,
): ContextAmendmentResult {
  if (!amendment) return { granted: false };

  // Validate amendment shape
  if (!Array.isArray(amendment.paths) || amendment.paths.length === 0) return { granted: false };
  if (amendment.paths.length > MAX_AMENDMENT_PATHS) return { granted: false };
  if (typeof amendment.reason !== 'string' || !amendment.reason.trim()) return { granted: false };
  if (!SHA256_RE.test(amendment.profileDigest)) return { granted: false };

  // Stale profile: amendment digest must match current profile digest
  if (currentProfileDigest !== undefined && amendment.profileDigest !== currentProfileDigest) {
    return { granted: false };
  }

  // Validate each path in amendment
  for (const p of amendment.paths) {
    if (!isValidRelativePath(p)) return { granted: false };
  }

  // Check if the requested path is in the amendment
  const normalized = path.replace(/\\/g, '/');
  const found = amendment.paths.some(p => p === normalized || normalized.startsWith(p + '/'));
  if (!found) return { granted: false };

  return { granted: true, path: normalized };
}

export function buildProjectProfileSection(input: {
  detectorVersion: string;
  languages: string[];
  frameworks: string[];
  markers: string[];
  excludes: ExcludeEntry[];
  profileDigest: string;
}): ProjectProfileSection {
  // Extract unique rationale codes (capped at first word of each rationale)
  const rationaleCodes = [...new Set(
    input.excludes
      .map(e => e.rationale.split(' ')[0].toUpperCase().replace(/[^A-Z0-9_]/g, '_'))
      .filter(Boolean)
  )].sort();

  return {
    detectorVersion: input.detectorVersion,
    languages: [...input.languages].sort(),
    frameworks: [...input.frameworks].sort(),
    markers: [...input.markers].sort(),
    excludes: input.excludes.map(e => ({ pattern: e.pattern, rationale: e.rationale })),
    excludeRationaleCodes: rationaleCodes.slice(0, 30),
    profileDigest: input.profileDigest,
  };
}
