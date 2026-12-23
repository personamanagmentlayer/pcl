/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Images handed to the steps a workflow names (ADR-064 Amendment A1)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `images: [ … ]` names the heads of a workflow that are handed a run's
 * images: a persona or team step, the router of a `route(R)`, a workflow
 * composed with `::`, the fallback, the escalation persona. Only those are
 * sent the images and only those must see them; every other invocation is
 * sent none. Without the member, ADR-064 D1/D2 hold unchanged.
 *
 * Every property is measured on the requests the providers actually
 * received, never on a flag.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createRuntime,
  DirectoryCheckpointStore,
  ImagesRefusedError,
  ResumeRefusedError,
  WorkflowConfigurationError,
  type RuntimeEvent,
} from '../../src/runtime';
import type {
  AIProvider,
  GenerationRequest,
  GenerationResponse,
} from '../../src/runtime/providers';
import type * as AST from '../../src/ast';
import { png } from './providers/image-fixtures';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

/** A provider that declares vision (or not) and records every request. */
function provider(
  name: string,
  vision: boolean,
  answer: (request: GenerationRequest) => string | Error = (request) =>
    `${request.metadata?.persona ?? '?'} saw ${request.images?.length ?? 0}`,
  /** Every request any provider of the test received, in call order. */
  log: GenerationRequest[] = []
): AIProvider & { requests: GenerationRequest[] } {
  const requests: GenerationRequest[] = [];
  return {
    name,
    requests,
    capabilities: {
      streaming: false,
      toolCalling: false,
      vision,
      maxTokens: 4096,
      maxContextWindow: 200_000,
      models: [],
    },
    async generateResponse(request): Promise<GenerationResponse> {
      requests.push(request);
      log.push(request);
      const content = answer(request);
      if (content instanceof Error) throw content;
      return {
        content,
        finishReason: 'stop',
        usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 },
      };
    },
    async *streamResponse() {
      throw new Error('not streamed here');
    },
    countTokens: (text: string) => Math.ceil(text.length / 4),
  };
}

function programOf(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

/**
 * Loads `source`; each persona named in `seeing` runs on a provider that
 * declares vision, every other on one that does not.
 */
function load(
  source: string,
  seeingPersonas: readonly string[],
  config: Parameters<typeof createRuntime>[0] = {},
  answer?: (request: GenerationRequest) => string | Error
) {
  const runtime = createRuntime(config);
  const log: GenerationRequest[] = [];
  const seeing = provider('seeing', true, answer, log);
  const blind = provider('blind', false, answer, log);
  runtime.setDefaultProvider(blind);
  runtime.load(programOf(source));
  for (const persona of seeingPersonas) {
    runtime.setPersonaProvider(persona, seeing);
  }
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  const sent = () =>
    log.map((request) => ({
      persona: request.metadata?.persona,
      images: request.images?.length ?? 0,
    }));
  return { runtime, events, seeing, blind, sent };
}

const PHOTO = png(64, 48);

const DESCRIBE_THEN_WRITE = `
persona Describe { intent: "describe the picture" }
persona Write { intent: "write the caption" }
workflow Caption {
  images: [Describe]
  steps: Describe -> Write
}
`;

describe('images: [ … ] hands the images to the steps it names', () => {
  it('runs Describe (vision) -> Write (text only): only Describe is sent the image', async () => {
    const { runtime, sent, blind } = load(DESCRIBE_THEN_WRITE, ['Describe']);

    const result = await runtime.runWorkflow('Caption', 'what is it?', {
      images: [PHOTO],
    });

    expect(result.ok).toBe(true);
    expect(sent()).toEqual([
      { persona: 'Describe', images: 1 },
      { persona: 'Write', images: 0 },
    ]);
    // The text-only step's request carries no images field at all.
    expect(blind.requests[0]!.images).toBeUndefined();
    expect(result.ok && result.value).toBe('Write saw 0');
  });

  it('without images: the same workflow is refused before step 1, as ADR-064 D2 decided', async () => {
    const source = DESCRIBE_THEN_WRITE.replace('  images: [Describe]\n', '');
    const { runtime, sent } = load(source, ['Describe']);

    const result = await runtime.runWorkflow('Caption', 'x', {
      images: [PHOTO],
    });

    expect(!result.ok && result.error).toBeInstanceOf(ImagesRefusedError);
    expect(sent()).toEqual([]);
  });

  it('refuses at the designated step only: a blind step named by images: is refused, the others are not checked', async () => {
    const source = DESCRIBE_THEN_WRITE.replace(
      'images: [Describe]',
      'images: [Write]'
    );
    const { runtime, sent } = load(source, ['Describe']);

    const result = await runtime.runWorkflow('Caption', 'x', {
      images: [PHOTO],
    });

    expect(!result.ok && result.error).toBeInstanceOf(ImagesRefusedError);
    const message = !result.ok ? result.error.message : '';
    expect(message).toContain('"Write"');
    expect(message).not.toContain('"Describe"');
    // Refused before anything was spent.
    expect(sent()).toEqual([]);
  });

  it('a run given no images is unaffected by the designation', async () => {
    const { runtime, sent } = load(DESCRIBE_THEN_WRITE, []);

    const result = await runtime.runWorkflow('Caption', 'x');

    expect(result.ok).toBe(true);
    expect(sent()).toEqual([
      { persona: 'Describe', images: 0 },
      { persona: 'Write', images: 0 },
    ]);
  });

  it('designates by head: a persona invoked twice is handed them both times', async () => {
    const { runtime, sent } = load(
      `
persona Describe { intent: "d" }
persona Write { intent: "w" }
workflow Twice {
  images: [Describe]
  steps: Describe -> Write -> Describe
}`,
      ['Describe']
    );

    expect(
      (await runtime.runWorkflow('Twice', 'x', { images: [PHOTO] })).ok
    ).toBe(true);
    expect(sent()).toEqual([
      { persona: 'Describe', images: 1 },
      { persona: 'Write', images: 0 },
      { persona: 'Describe', images: 1 },
    ]);
  });
});

describe('route(R), the fallback and the escalation persona', () => {
  const ROUTED = `
persona Eyes { intent: "look" }
persona Other { intent: "look too" }
persona Write { intent: "write" }
router Pick {
  rules: [ { topic: "photo", route: Eyes } ]
  fallback: Other
}
workflow Routed {
  images: [Pick]
  request { topic: "photo" }
  steps: route(Pick) -> Write
}
`;

  it('images: [R] hands them to the target R selects, and requires every target R can select to see', async () => {
    const ok = load(ROUTED, ['Eyes', 'Other']);
    expect(
      (await ok.runtime.runWorkflow('Routed', 'x', { images: [PHOTO] })).ok
    ).toBe(true);
    expect(ok.sent()).toEqual([
      { persona: 'Eyes', images: 1 },
      { persona: 'Write', images: 0 },
    ]);

    // Other is never selected for this request, but R can select it: the
    // refusal is decided by the declarations, the same on every run.
    const refused = load(ROUTED, ['Eyes']);
    const result = await refused.runtime.runWorkflow('Routed', 'x', {
      images: [PHOTO],
    });
    expect(!result.ok && result.error).toBeInstanceOf(ImagesRefusedError);
    expect(!result.ok && result.error.message).toContain('"Other"');
    expect(refused.sent()).toEqual([]);
  });

  it('a routed step whose router is not designated is sent none, and its targets need no vision', async () => {
    const source = ROUTED.replace('images: [Pick]', 'images: [Write]');
    const { runtime, sent } = load(source, ['Write']);

    expect(
      (await runtime.runWorkflow('Routed', 'x', { images: [PHOTO] })).ok
    ).toBe(true);
    expect(sent()).toEqual([
      { persona: 'Eyes', images: 0 },
      { persona: 'Write', images: 1 },
    ]);
  });

  it('the escalation persona and the fallback are handed them only when named', async () => {
    let failures = 0;
    const answer = (request: GenerationRequest): string | Error => {
      const persona = request.metadata?.persona;
      if (persona === 'Draft' && failures < 2) {
        failures++;
        return new Error('provider outage');
      }
      return `${persona} saw ${request.images?.length ?? 0}`;
    };
    const source = `
persona Draft { intent: "draft" }
persona Doctor { intent: "diagnose" }
persona Safe { intent: "answer safely" }
workflow Recovering {
  images: [Draft, Doctor]
  on_failure: escalate(Doctor, 1)
  fallback: Safe
  steps: Draft
}`;
    const { runtime, sent } = load(source, ['Draft', 'Doctor'], {}, answer);

    const result = await runtime.runWorkflow('Recovering', 'x', {
      images: [PHOTO],
    });

    // Draft fails, Doctor diagnoses (with the image), Draft fails again past
    // its one round, the fallback answers — without the image, and on a
    // provider without vision.
    expect(result.ok).toBe(true);
    expect(sent()).toEqual([
      { persona: 'Draft', images: 1 },
      { persona: 'Doctor', images: 1 },
      { persona: 'Draft', images: 1 },
      { persona: 'Safe', images: 0 },
    ]);
  });
});

describe('workflows composed with ::', () => {
  const COMPOSED = `
persona Look { intent: "look" }
persona Note { intent: "note" }
persona Write { intent: "write" }
workflow Inner {
  images: [Look]
  steps: Look -> Note
}
workflow Outer {
  images: [Inner]
  steps: Inner :: Write
}
`;

  it('a designated composed workflow applies its own images: inside itself', async () => {
    const { runtime, sent } = load(COMPOSED, ['Look']);

    expect(
      (await runtime.runWorkflow('Outer', 'x', { images: [PHOTO] })).ok
    ).toBe(true);
    expect(sent()).toEqual([
      { persona: 'Look', images: 1 },
      { persona: 'Note', images: 0 },
      { persona: 'Write', images: 0 },
    ]);
  });

  it('a composed workflow the enclosing one does not designate is handed nothing, whatever it declares', async () => {
    const source = COMPOSED.replace('images: [Inner]', 'images: [Write]');
    const { runtime, sent } = load(source, ['Write']);

    expect(
      (await runtime.runWorkflow('Outer', 'x', { images: [PHOTO] })).ok
    ).toBe(true);
    expect(sent()).toEqual([
      { persona: 'Look', images: 0 },
      { persona: 'Note', images: 0 },
      { persona: 'Write', images: 1 },
    ]);
  });

  it('the preflight follows the designation into the composed workflow', async () => {
    // Look cannot see: Outer designates Inner, Inner designates Look.
    const { runtime, sent } = load(COMPOSED, []);

    const result = await runtime.runWorkflow('Outer', 'x', {
      images: [PHOTO],
    });

    expect(!result.ok && result.error).toBeInstanceOf(ImagesRefusedError);
    expect(!result.ok && result.error.message).toContain('"Look"');
    expect(!result.ok && result.error.message).not.toContain('"Note"');
    expect(sent()).toEqual([]);
  });
});

describe('an AST that skipped analysis', () => {
  itByHost(
    'refuses a designation of something the workflow does not invoke, before step 1',
    async () => {
      const program = programOf(`
persona A { intent: "a" }
persona B { intent: "b" }
workflow W {
  images: [B]
  steps: A
}`);
      const runtime = createRuntime();
      const seeing = provider('seeing', true);
      runtime.setDefaultProvider(seeing);
      runtime.load(program, hostVouched());

      const result = await runtime.runWorkflow('W', 'x', { images: [PHOTO] });

      expect(!result.ok && result.error).toBeInstanceOf(
        WorkflowConfigurationError
      );
      expect(!result.ok && result.error.message).toContain('E_SEMANTIC_185');
      expect(seeing.requests).toEqual([]);
    }
  );
});

describe('a checkpointed run keeps its designation across a resume', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pcl-images-per-step-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const store = () =>
    new DirectoryCheckpointStore({
      directory: join(root, '.pcl', 'checkpoints'),
      root,
      key: null,
      plaintext: true,
      retainMs: 3600_000,
      durable: false,
    });

  const THREE = `
persona Describe { intent: "describe" }
persona Inspect { intent: "inspect" }
persona Write { intent: "write" }
workflow Caption {
  images: [Describe, Inspect]
  steps: Describe -> Write -> Inspect
}
`;

  function runIdOf(events: readonly RuntimeEvent[]): string {
    const started = events.find((event) => event.type === 'workflow:started');
    if (started?.type !== 'workflow:started') throw new Error('no run');
    return started.workflow.id;
  }

  it('re-runs the interrupted steps with exactly the images their designation gives them', async () => {
    const outage = { remaining: 1 };
    const answer = (request: GenerationRequest): string | Error => {
      if (request.metadata?.persona === 'Write' && outage.remaining > 0) {
        outage.remaining--;
        return new Error('outage');
      }
      return `${request.metadata?.persona} saw ${request.images?.length ?? 0}`;
    };
    const checkpoints = store();
    const first = load(THREE, ['Describe', 'Inspect'], { checkpoints }, answer);
    expect(
      (await first.runtime.runWorkflow('Caption', 'x', { images: [PHOTO] })).ok
    ).toBe(false);
    const runId = runIdOf(first.events);
    const before = first.sent().length;

    const resumed = await first.runtime.resumeWorkflow(runId, {
      images: [PHOTO],
    });

    expect(resumed.ok).toBe(true);
    // Describe completed: replayed, not called. Write re-runs without the
    // image, Inspect runs with it.
    expect(first.sent().slice(before)).toEqual([
      { persona: 'Write', images: 0 },
      { persona: 'Inspect', images: 1 },
    ]);
  });

  it('refuses the resume when the designation changed since the run', async () => {
    const outage = { remaining: 1 };
    const answer = (request: GenerationRequest): string | Error => {
      if (request.metadata?.persona === 'Write' && outage.remaining > 0) {
        outage.remaining--;
        return new Error('outage');
      }
      return 'ok';
    };
    const checkpoints = store();
    const first = load(THREE, ['Describe', 'Inspect'], { checkpoints }, answer);
    expect(
      (await first.runtime.runWorkflow('Caption', 'x', { images: [PHOTO] })).ok
    ).toBe(false);
    const runId = runIdOf(first.events);

    // Another process loads the file with Write designated too.
    const changed = load(
      THREE.replace(
        'images: [Describe, Inspect]',
        'images: [Describe, Write, Inspect]'
      ),
      ['Describe', 'Inspect', 'Write'],
      { checkpoints: store() },
      answer
    );
    const refused = await changed.runtime.resumeWorkflow(runId, {
      images: [PHOTO],
    });

    expect(!refused.ok && refused.error).toBeInstanceOf(ResumeRefusedError);
    expect(!refused.ok && (refused.error as ResumeRefusedError).refusal).toBe(
      'program-changed'
    );
    expect(changed.sent()).toEqual([]);
  });
});
