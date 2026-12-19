/**
 * The encrypted envelope of a JSON-file registry (ADR-058).
 *
 * Format 2, the one written:
 *
 * ```
 * "PCLENC" | 0x02 | log2(N) | r | p | scrypt salt (16) | record salt (16) | IV (12) | tag (16) | ciphertext
 * ```
 *
 * The passphrase is stretched by scrypt over a random salt kept for the
 * file's lifetime (the stretched key is cached per salt, so a write does not
 * pay scrypt again), then each written record derives its own AES-256-GCM key
 * by HKDF-SHA-256 over a fresh random record salt, with a fresh random 96-bit
 * IV. The whole header is authenticated as additional data, so the cost
 * parameters cannot be lowered without the tag failing.
 *
 * Format 1, read only: `IV (16) | tag (16) | ciphertext`, key
 * `scrypt(passphrase, 'salt')` — a constant salt and an IV cut from a UUID,
 * which is why it is no longer written. A format 1 file is rewritten in
 * format 2 by the first connect that can decrypt it.
 *
 * @module @pcl/registry/backends/json-encryption
 */

import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  scryptSync,
} from 'node:crypto';

const MAGIC = Buffer.from('PCLENC', 'ascii');
const FORMAT = 2;
const SCRYPT_SALT_BYTES = 16;
const RECORD_SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES =
  MAGIC.length + 4 + SCRYPT_SALT_BYTES + RECORD_SALT_BYTES + IV_BYTES;
const HKDF_INFO = Buffer.from('pcl-registry-json/2', 'ascii');

/** scrypt N = 2^17, r = 8, p = 1: OWASP's minimum for scrypt (2025). */
const LOG_N = 17;
const R = 8;
const P = 1;

/** Room for 128·N·r bytes at the largest N this reader accepts. */
function maxmemFor(logN: number, r: number): number {
  return 128 * 2 ** logN * r * 2;
}

/** The cost range a file may declare: below 2^14 is refused as too weak. */
const MIN_LOG_N = 14;
const MAX_LOG_N = 20;

export type EncryptionFormat = 1 | 2;

export class RegistryCipher {
  private readonly stretched = new Map<string, Buffer>();
  private fileSalt: Buffer | null = null;

  constructor(private readonly passphrase: string) {}

  /** The format a stored buffer is in. */
  static formatOf(data: Buffer): EncryptionFormat {
    return data.length >= MAGIC.length &&
      data.subarray(0, MAGIC.length).equals(MAGIC)
      ? 2
      : 1;
  }

  encrypt(plaintext: Buffer): Buffer {
    const scryptSalt = (this.fileSalt ??= randomBytes(SCRYPT_SALT_BYTES));
    const recordSalt = randomBytes(RECORD_SALT_BYTES);
    const iv = randomBytes(IV_BYTES);
    const header = Buffer.concat([
      MAGIC,
      Buffer.from([FORMAT, LOG_N, R, P]),
      scryptSalt,
      recordSalt,
      iv,
    ]);
    const key = this.recordKey(scryptSalt, LOG_N, R, P, recordSalt);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(header);
    const ciphertext = Buffer.concat([
      cipher.update(plaintext),
      cipher.final(),
    ]);
    return Buffer.concat([header, cipher.getAuthTag(), ciphertext]);
  }

  /** Throws a message-only error on a wrong key or a tampered file. */
  decrypt(data: Buffer): Buffer {
    return RegistryCipher.formatOf(data) === 2
      ? this.decryptV2(data)
      : this.decryptV1(data);
  }

  private decryptV2(data: Buffer): Buffer {
    if (data.length < HEADER_BYTES + TAG_BYTES) {
      throw new Error('the encrypted registry file is truncated');
    }
    const header = data.subarray(0, HEADER_BYTES);
    let offset = MAGIC.length;
    const format = header[offset++];
    const logN = header[offset++];
    const r = header[offset++];
    const p = header[offset++];
    if (format !== FORMAT) {
      throw new Error(`unknown encrypted registry format ${format}`);
    }
    if (logN < MIN_LOG_N || logN > MAX_LOG_N || r < 1 || r > 32 || p !== 1) {
      throw new Error(
        'the encrypted registry file declares unsupported key-derivation parameters'
      );
    }
    const scryptSalt = header.subarray(offset, (offset += SCRYPT_SALT_BYTES));
    const recordSalt = header.subarray(offset, (offset += RECORD_SALT_BYTES));
    const iv = header.subarray(offset, offset + IV_BYTES);
    const tag = data.subarray(HEADER_BYTES, HEADER_BYTES + TAG_BYTES);
    const ciphertext = data.subarray(HEADER_BYTES + TAG_BYTES);

    const key = this.recordKey(scryptSalt, logN, r, p, recordSalt);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    const plaintext = authenticated(() =>
      Buffer.concat([decipher.update(ciphertext), decipher.final()])
    );
    this.fileSalt = Buffer.from(scryptSalt);
    return plaintext;
  }

  private decryptV1(data: Buffer): Buffer {
    if (data.length < 32) {
      throw new Error('the encrypted registry file is truncated');
    }
    const key = scryptSync(this.passphrase, 'salt', 32);
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 16));
    decipher.setAuthTag(data.subarray(16, 32));
    return authenticated(() =>
      Buffer.concat([decipher.update(data.subarray(32)), decipher.final()])
    );
  }

  private recordKey(
    scryptSalt: Buffer,
    logN: number,
    r: number,
    p: number,
    recordSalt: Buffer
  ): Buffer {
    const cacheKey = `${logN}:${r}:${p}:${scryptSalt.toString('hex')}`;
    let master = this.stretched.get(cacheKey);
    if (master === undefined) {
      master = scryptSync(this.passphrase, scryptSalt, 32, {
        N: 2 ** logN,
        r,
        p,
        maxmem: maxmemFor(logN, r),
      });
      if (this.stretched.size >= 4) this.stretched.clear();
      this.stretched.set(cacheKey, master);
    }
    return Buffer.from(hkdfSync('sha256', master, recordSalt, HKDF_INFO, 32));
  }
}

function authenticated(decrypt: () => Buffer): Buffer {
  try {
    return decrypt();
  } catch {
    throw new Error(
      'cannot decrypt the registry file: wrong encryption key, or the file was modified'
    );
  }
}
