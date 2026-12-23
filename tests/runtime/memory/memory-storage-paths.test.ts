/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — A persona id is a name, not a path
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Long-term memory keeps one file per persona, named after the persona id. The
 * id comes from a PCL declaration or from a host call, so it is outside input.
 *
 * Measured with a probe on 2026-10-10, against the module this one replaced:
 * `store({ personaId: '../../pwned', … })` wrote the memory file two
 * directories above the configured path, and `clearPersona('../victim')`
 * deleted a file outside it without a word.
 *
 * Under ADR-020 D8 the file is written by `DiskMemoryPersistence`, which
 * checks the id as a single name before any file call and confines the
 * directory to the project by real path. These cases drive it through
 * `MemoryStorage`, the way the runtime does, and assert the escape against the
 * filesystem — not only against the refusal message.
 *
 * Two further rules are pinned here because they are about names too: a module
 * persona (`pack::Name`) gets a file every filesystem accepts, and on a
 * case-insensitive filesystem `Analyst` and `analyst` — one file — never read,
 * overwrite or erase each other's memory.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DiskMemoryPersistence } from '../../../src/runtime/memory/disk-persistence';
import { MemoryStorage } from '../../../src/runtime/memory/memory-storage';

const KEY = Buffer.alloc(32, 3);

/** Ids that must never reach the filesystem. */
const escaping = [
  '../../pwned',
  '../pwned',
  '..',
  '.',
  'nested/pwned',
  'nested\\pwned',
  '',
  'a..b',
  '/absolute',
  'C:\\pwned',
  'ok ../../pwned',
  'nul\u0000byte',
  'line\nbreak',
  '1starts-with-digit',
  'x'.repeat(201),
];

describe('MemoryStorage persona ids, on disk', () => {
  let root: string;
  let directory: string;

  function open(): MemoryStorage {
    return new MemoryStorage(
      {},
      new DiskMemoryPersistence({ directory, root, key: KEY, plaintext: false })
    );
  }

  function memory(personaId: string) {
    return {
      personaId,
      content: 'something worth keeping',
      type: 'fact' as const,
      metadata: {},
      importance: 1,
      tags: [],
    };
  }

  beforeEach(() => {
    // The store is pointed at a directory *inside* the root, so anything
    // written above it is still inside a directory this test owns and can be
    // seen.
    root = mkdtempSync(join(tmpdir(), 'pcl-memory-paths-'));
    directory = join(root, 'deeper', 'memories');
    mkdirSync(directory, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it.each(escaping)(
    'refuses to store a memory under the id %j',
    (personaId) => {
      const storage = open();

      expect(() => storage.store(memory(personaId))).toThrow(
        'is not a persona name a memory file can be named after'
      );

      // Nothing was written anywhere beneath the root — not in the directory,
      // and not in the two above it that `../..` would reach.
      expect(readdirSync(directory)).toEqual([]);
      expect(readdirSync(join(root, 'deeper'))).toEqual(['memories']);
      expect(readdirSync(root)).toEqual(['deeper']);
    }
  );

  it('refuses to read the memories of a traversing id rather than answer empty', () => {
    // An empty answer would let the next write under that id be the escape.
    writeFileSync(join(root, 'deeper', 'victim.memory.json'), '[]');

    expect(() => open().retrieve({ personaId: '../victim' })).toThrow(
      'is not a persona name'
    );
  });

  it('refuses to clear the memories of a traversing id, and deletes nothing', () => {
    const victim = join(root, 'deeper', 'victim.memory.json');
    writeFileSync(victim, 'not yours to delete');

    expect(() => open().clearPersona('../victim')).toThrow(
      'is not a persona name'
    );

    expect(existsSync(victim)).toBe(true);
  });

  it('stores and reloads an ordinary persona id in another instance', () => {
    const stored = open().store(memory('researcher'));

    expect(readdirSync(directory)).toEqual(['researcher.memory.json']);
    const recalled = open().retrieve({ personaId: 'researcher' });
    // As stored, with the access this retrieve counted and stamped.
    expect(recalled).toEqual([
      { ...stored, accessCount: 1, lastAccessed: expect.any(Number) },
    ]);
  });

  it.each([
    'researcher',
    'Senior-Analyst',
    'analyst_2',
    'scope.name',
    'with#hash',
    'x'.repeat(200),
  ])('accepts the ordinary id %j', (personaId) => {
    const storage = open();

    expect(() => storage.store(memory(personaId))).not.toThrow();
    expect(open().retrieve({ personaId })).toHaveLength(1);
    expect(() => storage.clearPersona(personaId)).not.toThrow();
    expect(readdirSync(directory)).toEqual([]);
  });

  it('names a module persona’s file with no colon in it', () => {
    open().store(memory('pack::Reviewer'));

    expect(readdirSync(directory)).toEqual(['pack~~Reviewer.memory.json']);
    expect(open().retrieve({ personaId: 'pack::Reviewer' })).toHaveLength(1);
  });

  it('removes the file it wrote on clearPersona, and nothing comes back', () => {
    const storage = open();
    storage.store(memory('researcher'));

    storage.clearPersona('researcher');

    expect(readdirSync(directory)).toEqual([]);
    expect(open().retrieve({ personaId: 'researcher' })).toEqual([]);
  });

  it('removes every persisted file on clearAll, keeping the directory', () => {
    const storage = open();
    storage.store(memory('one'));
    storage.store(memory('two'));
    expect(readdirSync(directory)).toHaveLength(2);

    storage.clearAll();

    expect(readdirSync(directory)).toEqual([]);
  });

  it('erases a persona loaded from disk this process never wrote to', () => {
    open().store(memory('earlier'));
    const storage = open();
    storage.retrieve({ personaId: 'earlier' });

    storage.clearAll();

    expect(readdirSync(directory)).toEqual([]);
  });

  it('ignores files that are not memory files', () => {
    writeFileSync(join(directory, 'notes.txt'), 'not a memory file');

    expect(open().retrieve({ personaId: 'notes' })).toEqual([]);
    expect(readdirSync(directory)).toEqual(['notes.txt']);
  });

  describe('names that differ only by case', () => {
    // Meaningful where the filesystem folds case (Windows, macOS); elsewhere
    // the two names are two files and every assertion still holds.
    it('never overwrites, reads or erases the other persona’s memory', () => {
      open().store(memory('Analyst'));
      const folded = existsSync(join(directory, 'analyst.memory.json'));

      if (folded) {
        expect(() => open().store(memory('analyst'))).toThrow(
          "would be another persona's on this filesystem"
        );
      } else {
        open().store(memory('analyst'));
      }
      open().clearPersona('analyst');

      expect(readdirSync(directory)).toEqual(['Analyst.memory.json']);
      expect(open().retrieve({ personaId: 'Analyst' })).toHaveLength(1);
    });
  });
});
