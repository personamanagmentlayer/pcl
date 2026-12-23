/**
 * A durable write with and without Node's permission model, which disables
 * fsync (measured on Node 22, 24, 26): fsync when it is available, O_SYNC
 * under the permission model, and a refusal — never a silent non-durable
 * write — where this Node defines no O_SYNC (Windows before Node 26).
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

const watched = vi.hoisted(() => ({
  fsyncs: 0,
  flags: [] as number[],
  oSync: undefined as number | undefined | 'real',
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  // A copy, not a Proxy: the real object's properties are frozen.
  const constants: Record<string, unknown> = { ...actual.constants };
  Object.defineProperty(constants, 'O_SYNC', {
    get: () =>
      watched.oSync === 'real'
        ? (actual.constants as { O_SYNC?: number }).O_SYNC
        : watched.oSync,
    enumerable: true,
  });
  const wrapped = {
    ...actual,
    constants,
    fsyncSync: (fd: number) => {
      watched.fsyncs++;
      actual.fsyncSync(fd);
    },
    openSync: (path: string, flags: number, mode?: number) => {
      watched.flags.push(flags);
      return actual.openSync(path, flags, mode);
    },
  };
  return { ...wrapped, default: wrapped };
});

import { constants } from 'node:fs';
import {
  DurableWriteUnavailableError,
  writeDurably,
} from '../../src/utils/durable-write';

const dir = mkdtempSync(join(tmpdir(), 'pcl-durable-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const REAL_O_SYNC = 0x0800_0000;

const underPermission = (on: boolean): void => {
  if (on) {
    Object.defineProperty(process, 'permission', {
      value: { has: () => true },
      configurable: true,
    });
  } else {
    delete (process as { permission?: unknown }).permission;
  }
};

beforeEach(() => {
  watched.fsyncs = 0;
  watched.flags.length = 0;
  watched.oSync = 'real';
});
afterEach(() => underPermission(false));

describe('writeDurably', () => {
  it('appends then fsyncs when no permission model runs', () => {
    const file = join(dir, 'plain.log');
    writeDurably(file, 'a\n', { opening: 'append', durable: true });
    writeDurably(file, 'b\n', { opening: 'append', durable: true });
    expect(readFileSync(file, 'utf8')).toBe('a\nb\n');
    expect(watched.fsyncs).toBe(2);
  });

  it('writes through with O_SYNC under the permission model, and never calls fsync', () => {
    underPermission(true);
    watched.oSync = REAL_O_SYNC;
    const file = join(dir, 'through.log');
    writeDurably(file, 'a\n', { opening: 'append', durable: true });
    expect(readFileSync(file, 'utf8')).toBe('a\n');
    expect(watched.fsyncs).toBe(0);
    expect(watched.flags[0]! & REAL_O_SYNC).toBe(REAL_O_SYNC);
    expect(watched.flags[0]! & constants.O_APPEND).toBe(constants.O_APPEND);
  });

  it('refuses, before opening anything, where this Node has no O_SYNC under the permission model', () => {
    underPermission(true);
    watched.oSync = undefined;
    const file = join(dir, 'never.log');
    expect(() =>
      writeDurably(file, 'a\n', { opening: 'append', durable: true })
    ).toThrow(DurableWriteUnavailableError);
    expect(watched.flags).toEqual([]);
    expect(() => readFileSync(file)).toThrow();
  });

  it('writes without either when durability is switched off', () => {
    underPermission(true);
    watched.oSync = undefined;
    const file = join(dir, 'count.log');
    writeDurably(file, 'a\n', { opening: 'append', durable: false });
    expect(readFileSync(file, 'utf8')).toBe('a\n');
    expect(watched.fsyncs).toBe(0);
  });

  it('creates exclusively: an existing file is never overwritten', () => {
    const file = join(dir, 'once.tmp');
    writeDurably(file, Buffer.from('{}'), {
      opening: 'create-exclusive',
      durable: true,
    });
    expect(() =>
      writeDurably(file, Buffer.from('[]'), {
        opening: 'create-exclusive',
        durable: true,
      })
    ).toThrow(/EEXIST/);
    expect(readFileSync(file, 'utf8')).toBe('{}');
  });
});
