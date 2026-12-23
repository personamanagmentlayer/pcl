/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — A project module becomes a handler, or is refused at load (ADR-026 D4)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Every defect of an implementation module must surface when it is **loaded**,
 * not at its first invocation: a handler that discovered at the first call that
 * there was no default export would hand a model a capability refusal for what
 * is a defect in the author's file. So each refusal below is asserted on the
 * promise `loadEsmCapability` returns — no handler exists to call.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { join } from 'node:path';

import {
  CapabilityImplementationError,
  loadEsmCapability,
} from '../../src/capabilities';
import { makeProject, removeTemporaryDirectories } from './project-fixture';

afterEach(removeTemporaryDirectories);

const CONTEXT = { persona: 'SEC' } as const;

async function loadRefusal(
  name: string,
  file: string
): Promise<CapabilityImplementationError> {
  try {
    await loadEsmCapability(name, file);
  } catch (error) {
    expect(error).toBeInstanceOf(CapabilityImplementationError);
    return error as CapabilityImplementationError;
  }
  throw new Error('expected the load itself to be refused');
}

describe('a default-exported function is the handler', () => {
  it.each([
    [
      '.mjs',
      'export default async function (args, ctx) { return { echoed: args.target, persona: ctx.persona }; }',
    ],
    [
      '.js',
      'export default async (args, ctx) => ({ echoed: args.target, persona: ctx.persona });',
    ],
    [
      '.ts',
      'export default async (args: Record<string, unknown>, ctx: { persona: string }) => ({ echoed: args.target, persona: ctx.persona });',
    ],
  ])(
    'loads analyze%s and invokes it with (args, context)',
    async (suffix, source) => {
      const project = makeProject();
      // `.js` is ESM only under a `"type": "module"` package scope.
      project.write('package.json', JSON.stringify({ type: 'module' }));
      const file = project.write(`analyze${suffix}`, source);

      const handler = await loadEsmCapability('analyze', file);

      await expect(handler({ target: 'x' }, CONTEXT)).resolves.toEqual({
        echoed: 'x',
        persona: 'SEC',
      });
    }
  );

  it('turns a synchronous throw into a rejection, never an escape', async () => {
    const project = makeProject();
    const file = project.write(
      'analyze.mjs',
      'export default function () { throw new Error("boom"); }'
    );

    const handler = await loadEsmCapability('analyze', file);
    let threwSynchronously = false;
    let pending: Promise<unknown> | undefined;
    try {
      pending = handler({}, CONTEXT);
    } catch {
      threwSynchronously = true;
    }

    expect(threwSynchronously).toBe(false);
    await expect(pending).rejects.toThrow('boom');
  });

  it('awaits a handler written without async that returns a plain value', async () => {
    const project = makeProject();
    const file = project.write(
      'analyze.mjs',
      'export default function () { return { plain: true }; }'
    );

    const handler = await loadEsmCapability('analyze', file);
    const pending = handler({}, CONTEXT);

    expect(pending).toBeInstanceOf(Promise);
    await expect(pending).resolves.toEqual({ plain: true });
  });
});

describe('a module that is not a handler is refused at load', () => {
  it('refuses a module with no default export, naming the file', async () => {
    const project = makeProject();
    const file = project.write(
      'analyze.mjs',
      'export const analyze = () => 1;'
    );

    const error = await loadRefusal('analyze', file);

    expect(error.reason).toBe('no-default-export');
    expect(error.capability).toBe('analyze');
    expect(error.file).toBe(file);
    expect(error.message).toBe(
      `"analyze": ${file} has no default export. An implementation module exports its handler as ` +
        '`export default async function (args, { persona, signal }) { … }`'
    );
  });

  it.each([
    ['export default 42;', 'a number'],
    ['export default "run me";', 'a string'],
    ['export default { run() {} };', 'an object'],
    ['export default true;', 'a boolean'],
    ['export default [];', 'an array'],
    ['export default null;', 'null'],
  ])('refuses %s as a non-function default export', async (source, shown) => {
    const project = makeProject();
    const file = project.write('analyze.mjs', source);

    const error = await loadRefusal('analyze', file);

    expect(error.reason).toBe('default-export-not-a-function');
    expect(error.file).toBe(file);
    expect(error.message).toBe(
      `"analyze": the default export of ${file} is ${shown}, not a function. ` +
        "A capability's implementation is called with (args, { persona, signal })"
    );
  });

  it('refuses a module that cannot be imported, naming the file and the cause', async () => {
    const project = makeProject();
    const file = project.write('analyze.mjs', 'export default async (;');

    const error = await loadRefusal('analyze', file);

    expect(error.reason).toBe('not-a-module');
    expect(error.file).toBe(file);
    expect(
      error.message.startsWith(`"analyze": ${file} could not be imported — `)
    ).toBe(true);
    expect(error.cause).toBeDefined();
  });

  it('refuses a module whose top level throws, at load', async () => {
    const project = makeProject();
    const file = project.write(
      'analyze.mjs',
      'throw new Error("top-level failure"); export default async () => 1;'
    );

    const error = await loadRefusal('analyze', file);

    expect(error.reason).toBe('not-a-module');
    expect(error.message).toContain('top-level failure');
  });

  it('refuses a file that does not exist', async () => {
    const project = makeProject();
    const file = join(project.dir, 'absent.mjs');

    const error = await loadRefusal('absent', file);

    expect(error.reason).toBe('not-a-module');
    expect(error.file).toBe(file);
  });
});
