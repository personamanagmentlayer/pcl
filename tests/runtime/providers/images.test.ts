// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Image input: what is accepted, what is refused (ADR-063)
// ═══════════════════════════════════════════════════════════════════════════════

import {
  IMAGE_LIMITS,
  IMAGE_TOKEN_FLOOR,
  imageTokens,
  refuseImages,
  validateImages,
} from '../../../src/runtime/providers/images';
import { WorkflowConfigurationError } from '../../../src/runtime/workflow/errors';
import {
  jpeg,
  png,
  pngBytes,
  webp,
  webpVp8Bytes,
  webpVp8lBytes,
} from './image-fixtures';

function refusal(images: unknown): WorkflowConfigurationError {
  try {
    validateImages(images);
  } catch (error) {
    expect(error).toBeInstanceOf(WorkflowConfigurationError);
    return error as WorkflowConfigurationError;
  }
  throw new Error('expected a refusal');
}

describe('validateImages reads what each format says it is', () => {
  it.each([
    ['png', png(640, 480), 640, 480],
    ['jpeg', jpeg(1024, 768), 1024, 768],
    ['webp VP8X', webp(300, 200), 300, 200],
    [
      'webp VP8L',
      {
        mediaType: 'image/webp',
        data: webpVp8lBytes(17, 33).toString('base64'),
      },
      17,
      33,
    ],
    [
      'webp VP8',
      {
        mediaType: 'image/webp',
        data: webpVp8Bytes(320, 240).toString('base64'),
      },
      320,
      240,
    ],
  ])('%s: its dimensions, size and digest', (_name, image, width, height) => {
    const [read] = validateImages([image]);
    expect(read!.width).toBe(width);
    expect(read!.height).toBe(height);
    expect(read!.bytes).toBe(
      Buffer.from((image as { data: string }).data, 'base64').length
    );
    expect(read!.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('nothing to validate without images', () => {
    expect(validateImages(undefined)).toEqual([]);
    expect(validateImages([])).toEqual([]);
  });

  it('the estimate is the pixel rate, never under the floor', () => {
    expect(imageTokens([png(2, 3)])).toBe(IMAGE_TOKEN_FLOOR);
    expect(imageTokens([png(1500, 1000)])).toBe(2000);
    expect(imageTokens([png(1500, 1000), jpeg(4, 5)])).toBe(
      2000 + IMAGE_TOKEN_FLOOR
    );
    expect(imageTokens(undefined)).toBe(0);
  });

  it('the same bytes give the same digest, other bytes another', () => {
    const [a] = validateImages([png(10, 10)]);
    const [b] = validateImages([png(10, 10)]);
    const [c] = validateImages([png(10, 11)]);
    expect(a!.digest).toBe(b!.digest);
    expect(a!.digest).not.toBe(c!.digest);
  });
});

describe('validateImages refuses, naming the rule and never the bytes', () => {
  it('a URL — inline bytes only', () => {
    const error = refusal([{ ...png(), url: 'https://example.test/cat.png' }]);
    expect(error.message).toContain('"url"');
    expect(error.message).toContain('never a URL');
    expect(error.message).not.toContain('example.test');
  });

  it('a media type outside png, jpeg and webp (gif included)', () => {
    expect(
      refusal([{ mediaType: 'image/gif', data: png().data }]).message
    ).toContain('image/png, image/jpeg, image/webp');
  });

  it('a data: URL in place of base64', () => {
    const error = refusal([
      { mediaType: 'image/png', data: `data:image/png;base64,${png().data}` },
    ]);
    expect(error.message).toContain('not padded standard base64');
  });

  it('base64 with line breaks or bad padding', () => {
    const data = png().data;
    expect(
      refusal([
        {
          mediaType: 'image/png',
          data: `${data.slice(0, 8)}\n${data.slice(8)}`,
        },
      ]).message
    ).toContain('base64');
    expect(
      refusal([{ mediaType: 'image/png', data: data.replace(/=+$/, '') + 'A' }])
        .message
    ).toContain('base64');
  });

  it('bytes that are not what the media type declares', () => {
    const error = refusal([{ mediaType: 'image/jpeg', data: png().data }]);
    expect(error.message).toContain('are not a image/jpeg');
  });

  it('a truncated header', () => {
    const data = pngBytes(5, 5).subarray(0, 20).toString('base64');
    expect(refusal([{ mediaType: 'image/png', data }]).message).toContain(
      'dimensions can be read'
    );
  });

  it('an empty image, a non-object, a non-array', () => {
    expect(refusal([{ mediaType: 'image/png', data: '' }]).message).toContain(
      'carries no data'
    );
    expect(refusal(['iVBOR']).message).toContain('is not an object');
    expect(refusal(png()).message).toContain('must be an array');
  });

  it('more images than the bound', () => {
    const many = Array.from({ length: IMAGE_LIMITS.maxImages + 1 }, () =>
      png()
    );
    expect(refusal(many).message).toContain(
      `at most ${IMAGE_LIMITS.maxImages}`
    );
  });

  it('an image larger than the byte bound, before decoding it', () => {
    const data = 'A'.repeat(Math.ceil(IMAGE_LIMITS.maxBytes / 3) * 4 + 4);
    expect(refusal([{ mediaType: 'image/png', data }]).message).toContain(
      'larger than'
    );
  });

  it('an edge longer than the bound, and a zero edge', () => {
    expect(refusal([png(IMAGE_LIMITS.maxEdge + 1, 10)]).message).toContain(
      'each edge'
    );
    expect(refusal([png(0, 10)]).message).toContain('each edge');
  });

  it('the position of the faulty image', () => {
    expect(
      refusal([png(), { mediaType: 'image/png', data: '' }]).message
    ).toMatch(/^Image 2 /);
  });
});

describe('refuseImages', () => {
  it('passes a request without images', () => {
    expect(() => refuseImages('x', {})).not.toThrow();
    expect(() => refuseImages('x', { images: [] })).not.toThrow();
  });

  it('refuses a request with images, naming the provider', () => {
    expect(() => refuseImages('deepseek', { images: [png()] })).toThrow(
      WorkflowConfigurationError
    );
    expect(() => refuseImages('deepseek', { images: [png()] })).toThrow(
      /"deepseek" declares no vision/
    );
  });
});
