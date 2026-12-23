/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — One stdio protocol, bounded and classified (ADR-026 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The subprocess protocol is an execution surface, and the Security Analyst's
 * approval of ADR-026 rests on properties that live here: argv is an array run
 * without a shell, the environment is minimal and explicit, time and output
 * are bounded, every failure is classified rather than repaired, and stderr is
 * logged and never read as a result.
 *
 * Every process here is `process.execPath` running a script the test wrote —
 * no python, no go, nothing the host may not have. Each refusal is asserted by
 * its `reason` and by its exact message: five failure modes that all read
 * "capability failed" would be one failure mode to a caller.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  CapabilityImplementationError,
  createSubprocessCapability,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_SUBPROCESS_TIMEOUT_MS,
  readSubprocessDescriptor,
  type SubprocessDescriptor,
} from '../../src/capabilities';
import {
  makeProject,
  removeTemporaryDirectories,
  type Project,
} from './project-fixture';

afterEach(removeTemporaryDirectories);

interface StderrEvent {
  readonly capability: string;
  readonly persona: string;
  readonly text: string;
}

/** Reads the whole request from stdin, then runs `body` with it in scope. */
function script(body: string): string {
  return `
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  const request = JSON.parse(input);
  ${body}
});
`;
}

/** A capability running `node <file>` from the project's folder. */
function capability(
  project: Project,
  source: string,
  options: {
    readonly argv?: readonly string[];
    readonly timeoutMs?: number;
    readonly maxOutputBytes?: number;
    readonly env?: Readonly<Record<string, string>>;
  } = {}
) {
  project.write('impl.mjs', source);
  const stderr: StderrEvent[] = [];
  const descriptor: SubprocessDescriptor = {
    run: [process.execPath, 'impl.mjs', ...(options.argv ?? [])],
    timeoutMs: options.timeoutMs ?? 10_000,
    maxOutputBytes: options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
    env: options.env ?? {},
  };
  const handler = createSubprocessCapability('analyze', descriptor, {
    cwd: project.dir,
    onStderr: (event) => stderr.push(event),
  });
  return { handler, stderr };
}

async function failure(
  pending: Promise<unknown>
): Promise<CapabilityImplementationError> {
  try {
    await pending;
  } catch (error) {
    expect(error).toBeInstanceOf(CapabilityImplementationError);
    return error as CapabilityImplementationError;
  }
  throw new Error('expected the invocation to fail');
}

/** Polls `check` until it holds or `ms` elapse; returns whether it held. */
async function eventually(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return check();
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** A script that records its pid, then never answers. */
const HANG = `
import { writeFileSync } from 'node:fs';
writeFileSync('pid.txt', String(process.pid));
setInterval(() => {}, 1000);
`;

const CONTEXT = { persona: 'SEC' } as const;

describe('the request goes in on stdin, the result comes back on stdout', () => {
  it('sends { capability, arguments, persona } and resolves with "result"', async () => {
    const project = makeProject();
    const { handler, stderr } = capability(
      project,
      script(
        'process.stdout.write(JSON.stringify({ ok: true, result: { request, cwd: process.cwd() } }));'
      )
    );

    const result = (await handler({ target: 'x', depth: 2 }, CONTEXT)) as {
      request: unknown;
      cwd: string;
    };

    expect(result.request).toEqual({
      capability: 'analyze',
      arguments: { target: 'x', depth: 2 },
      persona: 'SEC',
    });
    // The working directory is the implementation folder (ADR-026 D6).
    expect(result.cwd.toLowerCase()).toBe(project.dir.toLowerCase());
    expect(stderr).toEqual([]);
  });

  it('passes an absent "result" through unrepaired, for validateShape to refuse', async () => {
    const project = makeProject();
    const { handler } = capability(
      project,
      script('process.stdout.write(JSON.stringify({ ok: true }));')
    );

    await expect(handler({}, CONTEXT)).resolves.toBeUndefined();
  });
});

describe('every failure is classified, and names the capability', () => {
  it('{ ok: false } is a reported-failure carrying the sanitized reason', async () => {
    const project = makeProject();
    const { handler } = capability(
      project,
      script(
        'process.stdout.write(JSON.stringify({ ok: false, error: "disk\\u0007 full" }));'
      )
    );

    const error = await failure(handler({}, CONTEXT));

    expect(error.reason).toBe('reported-failure');
    expect(error.capability).toBe('analyze');
    expect(error.message).toBe('"analyze" reported a failure: disk full');
  });

  it('{ ok: false } without a reason says so', async () => {
    const project = makeProject();
    const { handler } = capability(
      project,
      script('process.stdout.write(JSON.stringify({ ok: false }));')
    );

    const error = await failure(handler({}, CONTEXT));

    expect(error.reason).toBe('reported-failure');
    expect(error.message).toBe('"analyze" reported a failure: no reason given');
  });

  it('a non-zero exit fails even after a valid response, and carries no output', async () => {
    const project = makeProject();
    const { handler } = capability(
      project,
      script(
        'process.stdout.write(JSON.stringify({ ok: true, result: "SECRET-OUTPUT" })); process.exitCode = 3;'
      )
    );

    const error = await failure(handler({}, CONTEXT));

    expect(error.reason).toBe('exit-code');
    expect(error.message).toBe('"analyze" exited with code 3');
  });

  it.each([
    ['not json at all', 'wrote something other than JSON on stdout'],
    ['', 'exited successfully without writing a JSON response on stdout'],
    [
      '[1, 2]',
      'wrote JSON that is not a response object — expected { "ok": true, "result": … }',
    ],
    [
      '"ok"',
      'wrote JSON that is not a response object — expected { "ok": true, "result": … }',
    ],
    [
      '{"result": 1}',
      'wrote a response without a boolean "ok" — expected { "ok": true, "result": … } or { "ok": false, "error": "…" }',
    ],
    [
      '{"ok": "true", "result": 1}',
      'wrote a response without a boolean "ok" — expected { "ok": true, "result": … } or { "ok": false, "error": "…" }',
    ],
  ])('stdout %j is unparsable-output', async (stdout, detail) => {
    const project = makeProject();
    const { handler } = capability(
      project,
      script(`process.stdout.write(${JSON.stringify(stdout)});`)
    );

    const error = await failure(handler({}, CONTEXT));

    expect(error.reason).toBe('unparsable-output');
    expect(error.message).toBe(`"analyze" ${detail}`);
  });

  it('an executable that cannot be started is spawn-failed', async () => {
    const project = makeProject();
    const handler = createSubprocessCapability(
      'analyze',
      {
        run: ['pcl-no-such-executable-on-this-host'],
        timeoutMs: 5_000,
        maxOutputBytes: 1_024,
        env: {},
      },
      { cwd: project.dir, onStderr: () => undefined }
    );

    const error = await failure(handler({}, CONTEXT));

    expect(error.reason).toBe('spawn-failed');
    expect(
      error.message.startsWith(
        '"analyze" could not start pcl-no-such-executable-on-this-host — '
      )
    ).toBe(true);
  });
});

describe('the bounds kill the process and fail closed', () => {
  it('a process past its declared time bound is killed: timeout', async () => {
    const project = makeProject();
    // Long enough for node to start and record its pid on a loaded host,
    // short enough that the bound, not the script, ends the call.
    const { handler } = capability(project, HANG, { timeoutMs: 3_000 });
    const pidFile = join(project.dir, 'pid.txt');

    const started = Date.now();
    const pending = failure(handler({}, CONTEXT));
    expect(await eventually(() => existsSync(pidFile), 3_000)).toBe(true);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    expect(isAlive(pid)).toBe(true);
    const error = await pending;
    const elapsed = Date.now() - started;

    expect(error.reason).toBe('timeout');
    expect(error.message).toBe(
      '"analyze" exceeded its bound of 3000ms; its process was killed'
    );
    expect(elapsed).toBeGreaterThanOrEqual(3_000);
    expect(elapsed).toBeLessThan(6_000);
    expect(await eventually(() => !isAlive(pid), 5_000)).toBe(true);
  });

  it('a process writing past its output bound is killed: output-too-large', async () => {
    const project = makeProject();
    const { handler } = capability(
      project,
      `process.stdout.write('x'.repeat(100000)); setInterval(() => {}, 1000);`,
      { maxOutputBytes: 64 }
    );

    const error = await failure(handler({}, CONTEXT));

    expect(error.reason).toBe('output-too-large');
    expect(error.message).toBe(
      '"analyze" wrote more than its bound of 64 bytes on stdout; its process was killed'
    );
  });

  it('an aborted signal kills the process and rejects promptly: cancelled', async () => {
    const project = makeProject();
    const { handler } = capability(project, HANG, { timeoutMs: 60_000 });
    const controller = new AbortController();

    const pending = handler({}, { persona: 'SEC', signal: controller.signal });
    const pidFile = join(project.dir, 'pid.txt');
    expect(await eventually(() => existsSync(pidFile), 10_000)).toBe(true);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    expect(isAlive(pid)).toBe(true);

    const aborted = Date.now();
    controller.abort();
    const error = await failure(pending);

    expect(Date.now() - aborted).toBeLessThan(1_000);
    expect(error.reason).toBe('cancelled');
    expect(error.message).toBe(
      '"analyze" was cancelled by the caller; its process was killed'
    );
    expect(await eventually(() => !isAlive(pid), 5_000)).toBe(true);
  });

  it('an already-aborted signal starts no process at all', async () => {
    const project = makeProject();
    const { handler } = capability(
      project,
      `import { writeFileSync } from 'node:fs'; writeFileSync('started.txt', '1');`
    );
    const controller = new AbortController();
    controller.abort();

    const error = await failure(
      handler({}, { persona: 'SEC', signal: controller.signal })
    );

    expect(error.reason).toBe('cancelled');
    expect(error.message).toBe(
      '"analyze" was cancelled before its process was started'
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(existsSync(join(project.dir, 'started.txt'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'a process that ignores SIGTERM is SIGKILLed after the grace period',
    async () => {
      // POSIX only: on Windows `kill('SIGTERM')` is already TerminateProcess,
      // so there is no signal to ignore and no escalation to observe.
      const project = makeProject();
      const { handler } = capability(
        project,
        `import { writeFileSync } from 'node:fs';
process.on('SIGTERM', () => {});
writeFileSync('pid.txt', String(process.pid));
setInterval(() => {}, 1000);`,
        { timeoutMs: 500 }
      );
      const pidFile = join(project.dir, 'pid.txt');

      const pending = handler({}, CONTEXT);
      expect(await eventually(() => existsSync(pidFile), 10_000)).toBe(true);
      const pid = Number(readFileSync(pidFile, 'utf8'));
      const error = await failure(pending);

      expect(error.reason).toBe('timeout');
      // Still there right after SIGTERM, gone once the grace period lapsed.
      expect(isAlive(pid)).toBe(true);
      expect(await eventually(() => !isAlive(pid), 6_000)).toBe(true);
    },
    15_000
  );
});

describe('stderr is logged, never read as a result', () => {
  it('logs stderr through the callback and takes the result from stdout', async () => {
    const project = makeProject();
    const { handler, stderr } = capability(
      project,
      script(
        `process.stderr.write('warning: slow disk\\n'); process.stdout.write(JSON.stringify({ ok: true, result: { v: 1 } }));`
      )
    );

    await expect(handler({}, CONTEXT)).resolves.toEqual({ v: 1 });
    expect(stderr).toEqual([
      { capability: 'analyze', persona: 'SEC', text: 'warning: slow disk\n' },
    ]);
  });

  it('a response written on stderr is not a response', async () => {
    const project = makeProject();
    const { handler, stderr } = capability(
      project,
      script(
        `process.stderr.write(JSON.stringify({ ok: true, result: { forged: true } }));`
      )
    );

    const error = await failure(handler({}, CONTEXT));

    expect(error.reason).toBe('unparsable-output');
    expect(error.message).toBe(
      '"analyze" exited successfully without writing a JSON response on stdout'
    );
    expect(stderr.map((event) => event.text)).toEqual([
      '{"ok":true,"result":{"forged":true}}',
    ]);
  });

  it('a logger that throws does not turn a success into a failure', async () => {
    const project = makeProject();
    project.write(
      'impl.mjs',
      script(
        `process.stderr.write('noise'); process.stdout.write(JSON.stringify({ ok: true, result: 7 }));`
      )
    );
    const handler = createSubprocessCapability(
      'analyze',
      {
        run: [process.execPath, 'impl.mjs'],
        timeoutMs: 10_000,
        maxOutputBytes: 1_024,
        env: {},
      },
      {
        cwd: project.dir,
        onStderr: () => {
          throw new Error('broken logger');
        },
      }
    );

    await expect(handler({}, CONTEXT)).resolves.toBe(7);
  });
});

describe('no shell, and no inherited environment', () => {
  it('passes each argv element literally — shell metacharacters included', async () => {
    const project = makeProject();
    const hostile = [
      'a; echo pwned',
      'b && whoami',
      '$(id) `id` | cat > out.txt',
      '%PATH% & ver',
    ];
    const { handler } = capability(
      project,
      script(
        'process.stdout.write(JSON.stringify({ ok: true, result: process.argv.slice(2) }));'
      ),
      { argv: hostile }
    );

    await expect(handler({}, CONTEXT)).resolves.toEqual(hostile);
    expect(existsSync(join(project.dir, 'out.txt'))).toBe(false);
  });

  it('the child does not see the host environment, only the allowlist and its own env', async () => {
    const project = makeProject();
    process.env.PCL_TEST_SECRET = 'host-credential';
    try {
      const { handler } = capability(
        project,
        script(
          'process.stdout.write(JSON.stringify({ ok: true, result: { secret: process.env.PCL_TEST_SECRET ?? null, declared: process.env.DECLARED ?? null, keys: Object.keys(process.env) } }));'
        ),
        { env: { DECLARED: 'from-descriptor' } }
      );

      const result = (await handler({}, CONTEXT)) as {
        secret: string | null;
        declared: string | null;
        keys: string[];
      };

      expect(result.secret).toBeNull();
      expect(result.declared).toBe('from-descriptor');
      const allowed = new Set(
        [
          ...(process.platform === 'win32'
            ? [
                // PCL's allowlist.
                'PATH',
                'PATHEXT',
                'SystemRoot',
                'SystemDrive',
                'windir',
                'COMSPEC',
                'TEMP',
                'TMP',
                // Added by libuv to every Windows child, even one spawned
                // with `env: {}` (probed 2026-10-17, Node 26.8.1). Identity,
                // not credentials — and outside what `spawn` lets PCL refuse.
                'HOMEDRIVE',
                'HOMEPATH',
                'LOGONSERVER',
                'USERDOMAIN',
                'USERNAME',
                'USERPROFILE',
              ]
            : ['PATH']),
          'DECLARED',
        ].map((key) => key.toUpperCase())
      );
      const unexpected = result.keys.filter(
        (key) => !allowed.has(key.toUpperCase())
      );
      expect(unexpected).toEqual([]);
    } finally {
      delete process.env.PCL_TEST_SECRET;
    }
  });
});

describe('a .cap.json is validated at load, nothing coerced', () => {
  function descriptorFile(project: Project, content: unknown): string {
    return project.write(
      'analyze.cap.json',
      typeof content === 'string' ? content : JSON.stringify(content)
    );
  }

  function refusal(file: string): CapabilityImplementationError {
    try {
      readSubprocessDescriptor('analyze', file);
    } catch (error) {
      expect(error).toBeInstanceOf(CapabilityImplementationError);
      return error as CapabilityImplementationError;
    }
    throw new Error('expected the descriptor to be refused');
  }

  it('reads a minimal descriptor with the default bounds', () => {
    const project = makeProject();
    const file = descriptorFile(project, { run: ['python3', 'analyze.py'] });

    expect(readSubprocessDescriptor('analyze', file)).toEqual({
      run: ['python3', 'analyze.py'],
      timeoutMs: DEFAULT_SUBPROCESS_TIMEOUT_MS,
      maxOutputBytes: DEFAULT_MAX_OUTPUT_BYTES,
      env: {},
    });
    expect(DEFAULT_SUBPROCESS_TIMEOUT_MS).toBe(30_000);
  });

  it('reads declared bounds and env', () => {
    const project = makeProject();
    const file = descriptorFile(project, {
      run: ['./bin/analyze'],
      timeoutMs: 1_500,
      maxOutputBytes: 2_048,
      env: { MODE: 'strict' },
    });

    expect(readSubprocessDescriptor('analyze', file)).toEqual({
      run: ['./bin/analyze'],
      timeoutMs: 1_500,
      maxOutputBytes: 2_048,
      env: { MODE: 'strict' },
    });
  });

  it.each<[unknown, string]>([
    [{ run: 'python3 analyze.py' }, 'a shell command line'],
    [{ run: [] }, 'an empty argv'],
    [{ run: ['python3', ''] }, 'an empty argument'],
    [{ run: ['python3', 3] }, 'a non-string argument'],
    [{}, 'no run at all'],
  ])('refuses %j (%s)', (content) => {
    const project = makeProject();
    const file = descriptorFile(project, content);

    const error = refusal(file);

    expect(error.reason).toBe('invalid-descriptor');
    expect(error.file).toBe(file);
    expect(error.message).toBe(
      `"analyze": ${file} must declare "run" as a non-empty array of non-empty strings — argv, never a shell command line, ` +
        'so that no argument is re-interpreted by a shell'
    );
  });

  it('refuses a key the protocol does not read, rather than ignoring it', () => {
    const project = makeProject();
    const file = descriptorFile(project, { run: ['x'], shell: true });

    const error = refusal(file);

    expect(error.reason).toBe('invalid-descriptor');
    expect(error.message).toBe(
      `"analyze": ${file} declares "shell", which this protocol does not read. Known keys: run, timeoutMs, maxOutputBytes, env`
    );
  });

  it.each([
    [
      'timeoutMs',
      '30000',
      'declares "timeoutMs" as "30000"; expected a positive integer',
    ],
    ['timeoutMs', 0, 'declares "timeoutMs" as 0; expected a positive integer'],
    [
      'timeoutMs',
      1.5,
      'declares "timeoutMs" as 1.5; expected a positive integer',
    ],
    [
      'timeoutMs',
      600_001,
      'declares "timeoutMs" as 600001, above the ceiling of 600000',
    ],
    [
      'maxOutputBytes',
      -1,
      'declares "maxOutputBytes" as -1; expected a positive integer',
    ],
    [
      'maxOutputBytes',
      16_777_217,
      'declares "maxOutputBytes" as 16777217, above the ceiling of 16777216',
    ],
  ])('refuses %s = %j', (key, value, detail) => {
    const project = makeProject();
    const file = descriptorFile(project, { run: ['x'], [key]: value });

    const error = refusal(file);

    expect(error.reason).toBe('invalid-descriptor');
    expect(error.message).toBe(`"analyze": ${file} ${detail}`);
  });

  it.each([
    [
      ['A=1'],
      'declares "env" as something other than an object of string values',
    ],
    [
      { PORT: 8080 },
      'declares env."PORT" as 8080; an environment variable is a string',
    ],
  ])('refuses env %j', (env, detail) => {
    const project = makeProject();
    const file = descriptorFile(project, { run: ['x'], env });

    expect(refusal(file).message).toBe(`"analyze": ${file} ${detail}`);
  });

  it('refuses a descriptor that is not a JSON object', () => {
    const project = makeProject();
    const file = descriptorFile(project, '["python3"]');

    expect(refusal(file).message).toBe(
      `"analyze": ${file} must hold a JSON object, e.g. { "run": ["python3", "analyze.py"] }`
    );
  });

  it('refuses a descriptor that is not JSON', () => {
    const project = makeProject();
    const file = descriptorFile(project, '{ run: [python3] }');

    const error = refusal(file);

    expect(error.reason).toBe('invalid-descriptor');
    expect(
      error.message.startsWith(`"analyze": ${file} is not valid JSON — `)
    ).toBe(true);
  });

  it('refuses a descriptor that does not exist', () => {
    const project = makeProject();
    const file = join(project.dir, 'absent.cap.json');

    expect(refusal(file).message).toBe(`"analyze": ${file} does not exist`);
  });
});
