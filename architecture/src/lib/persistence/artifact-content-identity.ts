import { createHash } from 'crypto';

export const ARTIFACT_DIGEST_ALGORITHM = 'sha256' as const;
export const ARTIFACT_DIGEST_ALGORITHM_VERSION = '1' as const;

export type ArtifactContentDigest = {
  digest: string;
  sizeBytes: number;
};

export type ArtifactContentIdentity = ArtifactContentDigest & {
  id: string;
  projectId: string;
  algorithm: typeof ARTIFACT_DIGEST_ALGORITHM;
  algorithmVersion: typeof ARTIFACT_DIGEST_ALGORITHM_VERSION;
};

export function hashArtifactBytes(bytes: Buffer): ArtifactContentDigest {
  if (!Buffer.isBuffer(bytes)) throw new TypeError('bytes must be a Buffer');
  return {
    digest: createHash('sha256').update(bytes).digest('hex'),
    sizeBytes: bytes.byteLength,
  };
}

export function artifactContentIdentityFromDigest(
  projectId: string,
  digest: string,
  sizeBytes: number,
): ArtifactContentIdentity {
  const part = (value: string): string => `${value.length}:${value}`;
  const key = [
    part(projectId),
    part(ARTIFACT_DIGEST_ALGORITHM),
    part(ARTIFACT_DIGEST_ALGORITHM_VERSION),
    part(digest),
    part(String(sizeBytes)),
  ].join('|');
  return {
    id: `cnt_${createHash('sha256').update(key).digest('hex').slice(0, 32)}`,
    projectId,
    algorithm: ARTIFACT_DIGEST_ALGORITHM,
    algorithmVersion: ARTIFACT_DIGEST_ALGORITHM_VERSION,
    digest,
    sizeBytes,
  };
}

export function artifactContentIdentity(projectId: string, bytes: Buffer): ArtifactContentIdentity {
  const hashed = hashArtifactBytes(bytes);
  return artifactContentIdentityFromDigest(projectId, hashed.digest, hashed.sizeBytes);
}

export function verifyArtifactContent(bytes: Buffer, expected: ArtifactContentDigest): boolean {
  if (!Buffer.isBuffer(bytes)) return false;
  if (!/^[0-9a-f]{64}$/.test(expected.digest)) return false;
  if (!Number.isSafeInteger(expected.sizeBytes) || expected.sizeBytes < 0) return false;
  const actual = hashArtifactBytes(bytes);
  return actual.digest === expected.digest && actual.sizeBytes === expected.sizeBytes;
}
