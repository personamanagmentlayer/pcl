// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Image input (ADR-063)
// ═══════════════════════════════════════════════════════════════════════════════
//
// A leaf module, like `request-helpers`: every provider imports it, and `./index`
// re-exports every provider, so it must not import `./index` at run time.
//
// One canonical shape for every vendor — inline bytes, base64, with a declared
// media type — validated once, here, before any provider sees it:
//
//   - **Inline bytes only, never a URL.** A URL's content can change between two
//     runs of the same file, so a request that names one is not reproducible,
//     and the vendor would fetch it from wherever it points. Two of the five
//     shipped vision vendors (Bedrock, Ollama) take no URL at all.
//   - **The media types every shipped vision vendor accepts** — PNG, JPEG,
//     WebP. GIF is not one of them for Gemini, so it is refused for all: the
//     same image must be acceptable to whichever member of a chain answers.
//   - **The bytes are what the type says.** The signature and the dimensions
//     are read from the header; an image whose header cannot be read is
//     refused, not sent for the vendor to reject after billing the text.

import { createHash } from 'node:crypto';
import {
  ImagesRefusedError,
  WorkflowConfigurationError,
} from '../workflow/errors';

/** The media types an image may declare — accepted by every vision provider shipped. */
export const IMAGE_MEDIA_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
] as const;

export type ImageMediaType = (typeof IMAGE_MEDIA_TYPES)[number];

/**
 * One image sent with a request: its bytes, base64-encoded (standard alphabet,
 * padded, no `data:` prefix), and the media type they are.
 */
export interface ImageInput {
  readonly mediaType: ImageMediaType;
  readonly data: string;
}

/**
 * PCL's own bounds on the images of one request. They are not any vendor's
 * limits: a vendor may refuse less (and say so with its own error).
 */
export const IMAGE_LIMITS = {
  /** Images in one request. */
  maxImages: 20,
  /** Decoded bytes of one image. */
  maxBytes: 5 * 1024 * 1024,
  /** Pixels on the longer edge of one image. */
  maxEdge: 8000,
} as const;

/**
 * The token estimate of one image is `ceil(width × height / 750)`, never less
 * than {@link IMAGE_TOKEN_FLOOR}. The per-pixel rate is Anthropic's published
 * one, the highest per pixel of the shipped vendors as known to us (not
 * verifiable from a host with no route to any provider); the floor covers the
 * per-image minimum other vendors charge for a small image. No vendor-side
 * downscaling is assumed, so a large photograph is over-estimated — the safe
 * direction for a budget, and the reason to downscale before sending. It is an
 * estimate of the same nature as `countTokens`' four characters per token.
 */
export const IMAGE_TOKEN_FLOOR = 258;
const PIXELS_PER_TOKEN = 750;

/** An image once validated: what it is, and what it is estimated to cost. */
export interface ValidatedImage {
  readonly mediaType: ImageMediaType;
  readonly width: number;
  readonly height: number;
  /** Decoded size in bytes. */
  readonly bytes: number;
  /** `sha256:<hex>` of the decoded bytes — an identifier, never the image. */
  readonly digest: string;
  /** The token estimate (see {@link IMAGE_TOKEN_FLOOR}). */
  readonly tokens: number;
}

// A single character class, no nested quantifier: linear on a multi-megabyte
// string. Padding and length are checked beside it.
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Validation is pure; an image object is validated once however often it is read. */
const validated = new WeakMap<object, ValidatedImage>();

/**
 * Every image of a request, validated, or a `WorkflowConfigurationError`
 * naming what is wrong — deterministic, so neither retried nor failed over.
 * The refusal names the image's position and the rule, never its bytes.
 */
export function validateImages(images: unknown): readonly ValidatedImage[] {
  if (images === undefined) return [];
  if (!Array.isArray(images)) {
    throw new WorkflowConfigurationError(
      'images must be an array of { mediaType, data }'
    );
  }
  if (images.length > IMAGE_LIMITS.maxImages) {
    throw new WorkflowConfigurationError(
      `A request carries ${images.length} images; at most ${IMAGE_LIMITS.maxImages} are accepted`
    );
  }
  return images.map((image, index) => validateImage(image, index));
}

function validateImage(image: unknown, index: number): ValidatedImage {
  const where = `Image ${index + 1}`;
  if (image === null || typeof image !== 'object' || Array.isArray(image)) {
    throw new WorkflowConfigurationError(
      `${where} is not an object { mediaType, data }`
    );
  }
  const known = validated.get(image);
  if (known !== undefined) return known;

  const { mediaType, data } = image as Record<string, unknown>;
  const extra = Object.keys(image).filter(
    (key) => key !== 'mediaType' && key !== 'data'
  );
  if (extra.length > 0) {
    // A `url` among them is the likeliest: refused, never ignored.
    throw new WorkflowConfigurationError(
      `${where} carries undeclared field(s) ${extra.map((key) => `"${key}"`).join(', ')}: an image is { mediaType, data } — inline bytes, never a URL`
    );
  }
  if (
    typeof mediaType !== 'string' ||
    !(IMAGE_MEDIA_TYPES as readonly string[]).includes(mediaType)
  ) {
    throw new WorkflowConfigurationError(
      `${where} declares a media type that is not one of ${IMAGE_MEDIA_TYPES.join(', ')}`
    );
  }
  if (typeof data !== 'string' || data.length === 0) {
    throw new WorkflowConfigurationError(`${where} carries no data`);
  }
  // Bounded before anything decodes it: the length alone says the size.
  if (data.length > Math.ceil(IMAGE_LIMITS.maxBytes / 3) * 4) {
    throw new WorkflowConfigurationError(
      `${where} is larger than ${IMAGE_LIMITS.maxBytes} bytes, the most accepted`
    );
  }
  if (data.length % 4 !== 0 || !BASE64.test(data)) {
    throw new WorkflowConfigurationError(
      `${where} is not padded standard base64 (no "data:" prefix, no line breaks)`
    );
  }
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > IMAGE_LIMITS.maxBytes) {
    throw new WorkflowConfigurationError(
      `${where} is ${bytes.length} bytes; at most ${IMAGE_LIMITS.maxBytes} are accepted`
    );
  }

  const size = dimensionsOf(mediaType as ImageMediaType, bytes);
  if (size === null) {
    throw new WorkflowConfigurationError(
      `${where} is declared ${mediaType}, and its bytes are not a ${mediaType} whose dimensions can be read`
    );
  }
  const { width, height } = size;
  if (
    width < 1 ||
    height < 1 ||
    Math.max(width, height) > IMAGE_LIMITS.maxEdge
  ) {
    throw new WorkflowConfigurationError(
      `${where} is ${width}×${height} pixels; each edge must be between 1 and ${IMAGE_LIMITS.maxEdge}`
    );
  }

  const result: ValidatedImage = {
    mediaType: mediaType as ImageMediaType,
    width,
    height,
    bytes: bytes.length,
    digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    tokens: Math.max(
      IMAGE_TOKEN_FLOOR,
      Math.ceil((width * height) / PIXELS_PER_TOKEN)
    ),
  };
  validated.set(image, result);
  return result;
}

/** The estimated input tokens of a request's images (0 without any). */
export function imageTokens(images: readonly ImageInput[] | undefined): number {
  if (images === undefined || images.length === 0) return 0;
  return validateImages(images).reduce(
    (total, image) => total + image.tokens,
    0
  );
}

/**
 * Refuses a request carrying images on a provider that declares no vision.
 *
 * Called by every provider that cannot send an image, at the top of its
 * generate and stream paths: an image is never dropped in silence, which would
 * answer a question about a picture nobody showed the model.
 */
export function refuseImages(
  provider: string,
  request: { readonly images?: readonly ImageInput[] }
): void {
  if (request.images !== undefined && request.images.length > 0) {
    throw new ImagesRefusedError(imageRefusal(provider));
  }
}

/** The one wording of that refusal, for the runtime and the providers alike. */
export function imageRefusal(provider: string): string {
  return (
    `Provider "${provider}" declares no vision (capabilities.vision: false), and the request carries images. ` +
    'They are refused rather than dropped: the model would answer about a picture it never saw. ' +
    'Send them through a provider that declares vision.'
  );
}

/**
 * Reads width and height from an image header, or null when the bytes are not
 * a well-formed header of the declared type.
 */
function dimensionsOf(
  mediaType: ImageMediaType,
  bytes: Buffer
): { width: number; height: number } | null {
  switch (mediaType) {
    case 'image/png':
      return pngDimensions(bytes);
    case 'image/jpeg':
      return jpegDimensions(bytes);
    case 'image/webp':
      return webpDimensions(bytes);
  }
}

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

/** PNG: the signature, then IHDR first, width and height big-endian. */
function pngDimensions(bytes: Buffer) {
  if (bytes.length < 24) return null;
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (bytes.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/**
 * JPEG: SOI, then segments until a start-of-frame marker, whose payload holds
 * height then width. A scan that reaches the image data (SOS) or the end
 * without a frame header has no readable dimensions.
 */
function jpegDimensions(bytes: Buffer) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    let marker = bytes[offset + 1]!;
    // Fill bytes: any number of 0xFF before a marker.
    while (marker === 0xff && offset + 2 < bytes.length) {
      offset += 1;
      marker = bytes[offset + 1]!;
    }
    offset += 2;
    // Standalone markers carry no length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) return null;
    if (offset + 2 > bytes.length) return null;
    const length = bytes.readUInt16BE(offset);
    if (length < 2) return null;
    const isFrame =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (isFrame) {
      if (offset + 7 > bytes.length || length < 7) return null;
      return {
        height: bytes.readUInt16BE(offset + 3),
        width: bytes.readUInt16BE(offset + 5),
      };
    }
    offset += length;
  }
  return null;
}

/** WebP: a RIFF container whose first chunk is VP8, VP8L or VP8X. */
function webpDimensions(bytes: Buffer) {
  if (bytes.length < 30) return null;
  if (
    bytes.toString('latin1', 0, 4) !== 'RIFF' ||
    bytes.toString('latin1', 8, 12) !== 'WEBP'
  ) {
    return null;
  }
  const chunk = bytes.toString('latin1', 12, 16);
  if (chunk === 'VP8 ') {
    // Key frame start code, then 14-bit width and height, little-endian.
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a)
      return null;
    return {
      width: bytes.readUInt16LE(26) & 0x3fff,
      height: bytes.readUInt16LE(28) & 0x3fff,
    };
  }
  if (chunk === 'VP8L') {
    if (bytes[20] !== 0x2f) return null;
    const bits = bytes.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') {
    return {
      width: bytes.readUIntLE(24, 3) + 1,
      height: bytes.readUIntLE(27, 3) + 1,
    };
  }
  return null;
}
