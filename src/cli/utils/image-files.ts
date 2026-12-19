/**
 * `pcl run --image <file>` (ADR-064): image files read into the runtime's one
 * image shape (ADR-063 D1).
 *
 * The media type is read from the file's signature, never from its name: a
 * `.png` holding a JPEG is sent as what it is. A file is sized before it is
 * read, so an oversized one is refused without loading it; everything else —
 * the header, the dimensions — is the runtime's validator's to check.
 */

import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  IMAGE_LIMITS,
  type ImageInput,
  type ImageMediaType,
} from '../../runtime/providers/images.js';

/** Why an image file cannot be sent: a sentence naming the file and the rule. */
export class ImageFileError extends Error {
  override readonly name = 'ImageFileError';
}

/** The media type a file's first bytes say it is, or null. */
export function sniffImageType(bytes: Uint8Array): ImageMediaType | null {
  const starts = (signature: readonly number[], at = 0): boolean =>
    bytes.length >= at + signature.length &&
    signature.every((byte, index) => bytes[at + index] === byte);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png';
  }
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  // RIFF....WEBP
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) {
    return 'image/webp';
  }
  return null;
}

/** Reads `files`, in order, as images; throws {@link ImageFileError}. */
export function readImageFiles(
  files: readonly string[],
  cwd: string
): readonly ImageInput[] {
  if (files.length > IMAGE_LIMITS.maxImages) {
    throw new ImageFileError(
      `--image is given ${files.length} times; at most ${IMAGE_LIMITS.maxImages} images go with one run`
    );
  }
  return files.map((file) => {
    const path = resolve(cwd, file);
    let size: number;
    try {
      const stats = statSync(path);
      if (!stats.isFile()) throw new Error('not a file');
      size = stats.size;
    } catch {
      throw new ImageFileError(`--image ${file}: file not found`);
    }
    if (size > IMAGE_LIMITS.maxBytes) {
      throw new ImageFileError(
        `--image ${file}: ${size} bytes; an image is at most ${IMAGE_LIMITS.maxBytes} bytes`
      );
    }
    const bytes = readFileSync(path);
    const mediaType = sniffImageType(bytes);
    if (mediaType === null) {
      throw new ImageFileError(
        `--image ${file}: not a PNG, JPEG or WebP image (read from its first bytes, not its name)`
      );
    }
    return { mediaType, data: bytes.toString('base64') };
  });
}
