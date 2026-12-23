// Minimal image headers, built byte by byte so each test names the dimensions
// it expects. They are what PCL reads (signature and size), not decodable
// pictures: no test here reaches a real vendor.

const u32be = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const u16be = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n);
  return b;
};

export function pngBytes(width: number, height: number): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    u32be(13),
    Buffer.from('IHDR', 'latin1'),
    u32be(width),
    u32be(height),
    Buffer.from([8, 2, 0, 0, 0]),
    u32be(0),
  ]);
}

export function jpegBytes(width: number, height: number): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    // APP0 (JFIF), skipped by its length.
    Buffer.from([0xff, 0xe0]),
    u16be(16),
    Buffer.from('JFIF\0', 'latin1'),
    Buffer.from([1, 1, 0, 0, 1, 0, 1, 0, 0]),
    // SOF0: precision, height, width, components.
    Buffer.from([0xff, 0xc0]),
    u16be(17),
    Buffer.from([8]),
    u16be(height),
    u16be(width),
    Buffer.from([3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]),
    Buffer.from([0xff, 0xd9]),
  ]);
}

function riff(chunk: string, body: Buffer): Buffer {
  const payload = Buffer.concat([
    Buffer.from('WEBP', 'latin1'),
    Buffer.from(chunk, 'latin1'),
    body,
  ]);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(payload.length);
  return Buffer.concat([Buffer.from('RIFF', 'latin1'), size, payload]);
}

export function webpVp8xBytes(width: number, height: number): Buffer {
  const body = Buffer.alloc(14);
  body.writeUInt32LE(10, 0);
  body.writeUIntLE(width - 1, 8, 3);
  body.writeUIntLE(height - 1, 11, 3);
  return riff('VP8X', body);
}

export function webpVp8lBytes(width: number, height: number): Buffer {
  const body = Buffer.alloc(14);
  body.writeUInt32LE(5, 0);
  body[4] = 0x2f;
  body.writeUInt32LE(((width - 1) | ((height - 1) << 14)) >>> 0, 5);
  return riff('VP8L', body);
}

export function webpVp8Bytes(width: number, height: number): Buffer {
  const body = Buffer.alloc(14);
  body.writeUInt32LE(10, 0);
  body[7] = 0x9d;
  body[8] = 0x01;
  body[9] = 0x2a;
  body.writeUInt16LE(width, 10);
  body.writeUInt16LE(height, 12);
  return riff('VP8 ', body);
}

export const png = (width = 2, height = 3) => ({
  mediaType: 'image/png' as const,
  data: pngBytes(width, height).toString('base64'),
});

export const jpeg = (width = 4, height = 5) => ({
  mediaType: 'image/jpeg' as const,
  data: jpegBytes(width, height).toString('base64'),
});

export const webp = (width = 6, height = 7) => ({
  mediaType: 'image/webp' as const,
  data: webpVp8xBytes(width, height).toString('base64'),
});
