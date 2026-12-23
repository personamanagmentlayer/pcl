/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Images through workflows and the shared entry point (ADR-064)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A run's images reach every persona and team the workflow invokes — each
 * step, a `route(R)` target, the escalation persona, the fallback, a `::`
 * workflow's steps — and nothing is invoked when any of them cannot see
 * them. A checkpoint keeps their digests, never the images, and a resume
 * must be handed the same ones. `executeEntry`, behind the HTTP and MCP
 * servers, checks their shape first and answers a refusal with a code and a
 * sentence that name no provider of the host.
 *
 * Every property is measured on the requests the providers actually
 * received, never on a flag.
 */

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createRuntime,
  DirectoryCheckpointStore,
  ImagesRefusedError,
  ResumeRefusedError,
  type RuntimeEvent,
} from '../../src/runtime';
import { executeEntry } from '../../src/runtime/entry-execution';
import type {
  AIProvider,
  GenerationRequest,
  GenerationResponse,
} from '../../src/runtime/providers';
import type { ImageInput } from '../../src/runtime/providers/images';
import { MockProvider } from '../../src/runtime/providers/mock';
import { jpeg, png } from './providers/image-fixtures';
import { parseAnalysed } from '../helpers/analysed';

/** A provider that declares vision (or not) and records every request. */
function provider(
  name: string,
  vision: boolean,
  answer: (request: GenerationRequest) => string | Error = (request) =>
    `${request.metadata?.persona ?? '?'} saw ${request.images?.length ?? 0}`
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

function load(
  source: string,
  defaultProvider: AIProvider,
  config: Parameters<typeof createRuntime>[0] = {}
) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  const runtime = createRuntime(config);
  runtime.setDefaultProvider(defaultProvider);
  runtime.load(parsed.value.program);
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  return { runtime, events };
}

const PHOTO = png(640, 480);
const SCAN = jpeg(100, 200);

const PIPELINE = `
persona Describe { intent: "describe the picture" }
persona Critique { intent: "critique the description" }
workflow Look {
  steps: Describe -> Critique
}
`;

describe('a workflow run given images', () => {
  it('hands them to every step, in order, and announces each by digest', async () => {
    const seeing = provider('seeing', true);
    const { runtime, events } = load(PIPELINE, seeing);

    const result = await runtime.runWorkflow('Look', 'what is it?', {
      images: [PHOTO, SCAN],
    });

    expect(result.ok).toBe(true);
    expect(seeing.requests.map((request) => request.metadata?.persona)).toEqual(
      ['Describe', 'Critique']
    );
    for (const request of seeing.requests) {
      expect(request.images).toEqual([PHOTO, SCAN]);
    }
    const announced = events.filter((event) => event.type === 'persona:images');
    expect(announced).toHaveLength(2);
    // No event carries the bytes of an image.
    expect(JSON.stringify(events)).not.toContain(PHOTO.data);
  });

  it('carries none when given none: the request has no images field', async () => {
    const seeing = provider('seeing', true);
    const { runtime } = load(PIPELINE, seeing);

    expect((await runtime.runWorkflow('Look', 'x')).ok).toBe(true);
    for (const request of seeing.requests) {
      expect(request.images).toBeUndefined();
    }
  });

  it('reaches the steps of a composed workflow, a route target, the escalation persona and the fallback', async () => {
    let failed = false;
    const seeing = provider('seeing', true, (request) => {
      // The first answer of Draft fails once: the escalation runs, then the
      // step again with the diagnosis.
      if (request.metadata?.persona === 'Draft' && !failed) {
        failed = true;
        return new Error('transient');
      }
      return 'ok';
    });
    const { runtime } = load(
      `
persona Draft { intent: "draft" }
persona Doctor { intent: "diagnose" }
persona Desk { intent: "answer" }
persona Spare { intent: "fallback" }
router Front {
  rules: [ { topic: "x", route: Desk }, { topic: "spare", route: Spare } ]
  fallback: Desk
}
workflow Inner {
  steps: Draft
  on_failure: escalate(Doctor, 1)
}
workflow Last {
  steps: route(Front)
}
workflow Outer {
  steps: Inner :: Last
}
`,
      seeing
    );

    const result = await runtime.runWorkflow('Outer', 'go', {
      images: [PHOTO],
    });

    expect(result.ok).toBe(true);
    const personas = seeing.requests.map(
      (request) => request.metadata?.persona
    );
    expect(personas).toEqual(['Draft', 'Doctor', 'Draft', 'Desk']);
    for (const request of seeing.requests) {
      expect(request.images).toEqual([PHOTO]);
    }
  });

  it('reaches the fallback when the steps failed', async () => {
    const seeing = provider('seeing', true, (request) =>
      request.metadata?.persona === 'Broken' ? new Error('down') : 'ok'
    );
    const { runtime } = load(
      `
persona Broken { intent: "fails" }
persona Spare { intent: "fallback" }
workflow F {
  steps: Broken
  fallback: Spare
}
`,
      seeing
    );

    const result = await runtime.runWorkflow('F', 'go', { images: [SCAN] });

    expect(result.ok).toBe(true);
    const spare = seeing.requests.filter(
      (request) => request.metadata?.persona === 'Spare'
    );
    expect(spare).toHaveLength(1);
    expect(spare[0]!.images).toEqual([SCAN]);
  });

  it('is refused before step 1 when a step cannot see them — no provider called', async () => {
    const seeing = provider('seeing', true);
    const blind = provider('blind', false);
    const { runtime, events } = load(PIPELINE, seeing);
    runtime.setPersonaProvider('Critique', blind);

    const result = await runtime.runWorkflow('Look', 'x', { images: [PHOTO] });

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toBeInstanceOf(ImagesRefusedError);
    expect(!result.ok && result.error.message).toContain('"Critique"');
    expect(seeing.requests).toHaveLength(0);
    expect(blind.requests).toHaveLength(0);
    expect(events.some((event) => event.type === 'workflow:started')).toBe(
      false
    );
  });

  it('is refused before step 1 when only the fallback, a route target or a team member is blind', async () => {
    const cases: readonly [label: string, source: string, blind: string][] = [
      [
        'fallback',
        `persona A { intent: "a" }
persona Spare { intent: "s" }
workflow W { steps: A
  fallback: Spare }`,
        'Spare',
      ],
      [
        'route target',
        `persona A { intent: "a" }
persona B { intent: "b" }
router R { rules: [ { topic: "t", route: B } ]
  fallback: A }
workflow W { steps: route(R) }`,
        'B',
      ],
      [
        'team member',
        `persona A { intent: "a" }
persona B { intent: "b" }
team T { members: [A, B]
  merge: chain }
workflow W { steps: T }`,
        'B',
      ],
      [
        'step of a composed workflow',
        `persona A { intent: "a" }
persona B { intent: "b" }
workflow First { steps: A }
workflow Inner { steps: B }
workflow W { steps: First :: Inner }`,
        'B',
      ],
    ];
    for (const [label, source, blindName] of cases) {
      const seeing = provider('seeing', true);
      const blind = provider('blind', false);
      const { runtime } = load(source, seeing);
      runtime.setPersonaProvider(blindName, blind);

      const result = await runtime.runWorkflow('W', 'x', { images: [PHOTO] });

      expect(!result.ok && result.error, label).toBeInstanceOf(
        ImagesRefusedError
      );
      expect(seeing.requests, label).toHaveLength(0);
      expect(blind.requests, label).toHaveLength(0);
    }
  });

  it('refuses images that are not what they declare before anything runs', async () => {
    const seeing = provider('seeing', true);
    const { runtime } = load(PIPELINE, seeing);

    const result = await runtime.runWorkflow('Look', 'x', {
      images: [{ mediaType: 'image/png', data: SCAN.data }],
    });

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.message).toMatch(
      /Image 1 is declared image\/png/
    );
    expect(seeing.requests).toHaveLength(0);
  });
});

describe('a team step given images', () => {
  it('refuses a blind member before any member is called, wherever the team is reached from', async () => {
    const seeing = provider('seeing', true);
    const blind = provider('blind', false);
    const { runtime } = load(
      `persona A { intent: "a" }
persona B { intent: "b" }
team T { members: [A, B]
  merge: append }`,
      seeing
    );
    runtime.setPersonaProvider('B', blind);
    runtime.activateTeam('T');

    const sent = await runtime.sendToTeam('T', 'x', {}, { images: [PHOTO] });

    expect(!sent.ok && sent.error).toBeInstanceOf(ImagesRefusedError);
    expect(seeing.requests).toHaveLength(0);
    expect(blind.requests).toHaveLength(0);
  });
});

describe('a checkpointed run given images', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pcl-images-checkpoint-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function checkpointed(fail: { remaining: number }) {
    const seeing = provider('seeing', true, (request) => {
      if (request.metadata?.persona === 'Critique' && fail.remaining > 0) {
        fail.remaining--;
        return new Error('outage');
      }
      return 'ok';
    });
    const store = new DirectoryCheckpointStore({
      directory: join(root, '.pcl', 'checkpoints'),
      root,
      key: null,
      plaintext: true,
      retainMs: 3600_000,
      durable: false,
    });
    return { seeing, ...load(PIPELINE, seeing, { checkpoints: store }) };
  }

  function runIdOf(events: readonly RuntimeEvent[]): string {
    const started = events.find((event) => event.type === 'workflow:started');
    if (started?.type !== 'workflow:started') throw new Error('no run');
    return started.workflow.id;
  }

  it('records their digests, never their bytes, and resumes only with the same images', async () => {
    const fail = { remaining: 1 };
    const { runtime, events, seeing } = checkpointed(fail);

    const first = await runtime.runWorkflow('Look', 'x', {
      images: [PHOTO, SCAN],
    });
    expect(first.ok).toBe(false);
    const runId = runIdOf(events);

    const files = readdirSync(join(root, '.pcl', 'checkpoints'));
    const written = files
      .map((file) =>
        readFileSync(join(root, '.pcl', 'checkpoints', file), 'utf8')
      )
      .join('\n');
    expect(written).not.toContain(PHOTO.data);
    // The record is JSON inside the checkpoint's envelope: its quotes are
    // escaped once.
    expect(written).toMatch(
      /\\"images\\":\[\\"sha256:[0-9a-f]{64}\\",\\"sha256:[0-9a-f]{64}\\"\]/
    );

    const calls = seeing.requests.length;
    const others: readonly (readonly ImageInput[] | undefined)[] = [
      undefined,
      [PHOTO],
      [SCAN, PHOTO],
      [PHOTO, png(10, 10)],
    ];
    for (const images of others) {
      const refused = await runtime.resumeWorkflow(runId, {
        ...(images !== undefined && { images }),
      });
      expect(!refused.ok && refused.error).toBeInstanceOf(ResumeRefusedError);
      expect(!refused.ok && (refused.error as ResumeRefusedError).refusal).toBe(
        'images'
      );
    }
    // Nothing ran on a refused resume.
    expect(seeing.requests.length).toBe(calls);

    const resumed = await runtime.resumeWorkflow(runId, {
      images: [PHOTO, SCAN],
    });
    expect(resumed.ok).toBe(true);
    const live = seeing.requests.slice(calls);
    // Describe completed before the outage: replayed, not called again.
    expect(live.map((request) => request.metadata?.persona)).toEqual([
      'Critique',
    ]);
    expect(live[0]!.images).toEqual([PHOTO, SCAN]);
  });

  it('refuses images handed to the resume of a run that had none', async () => {
    const fail = { remaining: 1 };
    const { runtime, events } = checkpointed(fail);

    expect((await runtime.runWorkflow('Look', 'x')).ok).toBe(false);
    const refused = await runtime.resumeWorkflow(runIdOf(events), {
      images: [PHOTO],
    });

    expect(!refused.ok && (refused.error as ResumeRefusedError).refusal).toBe(
      'images'
    );
  });
});

describe('executeEntry with images', () => {
  const SOURCE = `
persona Looker { intent: "describe" }
team Pair { members: [Looker, Other]
  merge: append }
persona Other { intent: "other" }
workflow Look { steps: Looker }
`;

  it('hands them to a persona, a team and a workflow', async () => {
    for (const [kind, name] of [
      ['persona', 'Looker'],
      ['team', 'Pair'],
      ['workflow', 'Look'],
    ] as const) {
      const seeing = provider('seeing', true);
      const { runtime } = load(SOURCE, seeing);

      const result = await executeEntry(runtime, {
        kind,
        name,
        input: 'what is it?',
        images: [PHOTO],
      });

      expect(result.ok, kind).toBe(true);
      expect(seeing.requests.length, kind).toBeGreaterThan(0);
      for (const request of seeing.requests) {
        expect(request.images, kind).toEqual([PHOTO]);
      }
    }
  });

  it('refuses malformed images as ENTRY_INVALID, naming the rule and never the bytes', async () => {
    const seeing = provider('seeing', true);
    const { runtime } = load(SOURCE, seeing);
    const secret = 'A'.repeat(40) + 'SECRETMARK';

    for (const images of [
      [{ mediaType: 'image/png', data: `${secret}==` }],
      [{ mediaType: 'image/gif', data: PHOTO.data }],
      [{ mediaType: 'image/png', data: PHOTO.data, url: 'https://x' }],
      'not an array',
    ]) {
      const result = await executeEntry(runtime, {
        kind: 'persona',
        name: 'Looker',
        input: 'x',
        images: images as never,
      });
      expect(!result.ok && result.error.code).toBe('ENTRY_INVALID');
      expect(!result.ok && result.error.message).toMatch(/^images: /);
      expect(!result.ok && result.error.message).not.toContain('SECRETMARK');
    }
    expect(seeing.requests).toHaveLength(0);
  });

  it('answers a target that cannot see them with IMAGES_REFUSED and a sentence naming no provider', async () => {
    for (const [kind, name] of [
      ['persona', 'Looker'],
      ['team', 'Pair'],
      ['workflow', 'Look'],
    ] as const) {
      const blind = new MockProvider();
      const spy = vi.spyOn(blind, 'generateResponse');
      const { runtime } = load(SOURCE, blind);
      const logged: string[] = [];

      const result = await executeEntry(
        runtime,
        { kind, name, input: 'x', images: [PHOTO] },
        { log: (line) => logged.push(line) }
      );

      expect(!result.ok && result.error.code, kind).toBe('IMAGES_REFUSED');
      expect(!result.ok && result.error.message, kind).toBe(
        'The images were refused: a model the call would reach cannot be shown images.'
      );
      expect(!result.ok && result.error.message, kind).not.toContain('mock');
      // The detail, provider included, went to the host's log.
      expect(logged.join('\n'), kind).toContain('IMAGES_REFUSED');
      expect(spy, kind).not.toHaveBeenCalled();
    }
  });
});
