import fs from 'node:fs/promises';
import path from 'node:path';
import { ValidationError, sha256 } from '@distral/shared';

export const MAX_INLINE_PAYLOAD_BYTES = 64 * 1024;

const BLOB_REF_RE = /^[a-f0-9]{2}\/[a-f0-9]{64}\.json$/;

/**
 * Content-addressed immutable blob store for observation payloads that exceed
 * the inline SQLite threshold (`MAX_INLINE_PAYLOAD_BYTES`).
 *
 * Files live at `<dir>/<sha256[:2]>/<sha256>.json` and are never overwritten.
 */
export class EvidenceBlobStore {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = path.resolve(dir);
  }

  private absPath(blobRef: string): string {
    if (!BLOB_REF_RE.test(blobRef)) {
      throw new ValidationError(`Invalid evidence blob reference: "${blobRef}".`, {
        blob_ref: blobRef,
      });
    }
    const abs = path.resolve(this.dir, blobRef);
    if (!abs.startsWith(`${this.dir}${path.sep}`)) {
      throw new ValidationError(`Evidence blob reference escapes blob directory: "${blobRef}".`, {
        blob_ref: blobRef,
      });
    }
    return abs;
  }

  async writeCanonicalJson(
    canonicalJson: string,
  ): Promise<{ blobRef: string; contentSha256: string; byteLength: number }> {
    const contentSha256 = sha256(canonicalJson);
    const blobRef = `${contentSha256.slice(0, 2)}/${contentSha256}.json`;
    const byteLength = Buffer.byteLength(canonicalJson, 'utf8');
    const abs = this.absPath(blobRef);

    await fs.mkdir(path.dirname(abs), { recursive: true });
    try {
      await fs.writeFile(abs, canonicalJson, { encoding: 'utf8', flag: 'wx' });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      // Verify existing immutable blob matches expected hash.
      const existing = await fs.readFile(abs, 'utf8');
      if (sha256(existing) !== contentSha256) {
        throw new ValidationError(
          `Existing evidence blob "${blobRef}" failed SHA-256 integrity verification.`,
          { blob_ref: blobRef, expected_sha256: contentSha256 },
        );
      }
    }

    return { blobRef, contentSha256, byteLength };
  }

  async readAndVerify(
    blobRef: string,
    expectedSha256: string,
  ): Promise<{ raw: string; integrityVerified: boolean }> {
    const abs = this.absPath(blobRef);
    const raw = await fs.readFile(abs, 'utf8');
    const actualSha256 = sha256(raw);
    return {
      raw,
      integrityVerified: actualSha256 === expectedSha256,
    };
  }
}
