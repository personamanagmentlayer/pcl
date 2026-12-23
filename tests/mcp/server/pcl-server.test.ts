/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * PCL MCP Server Tests
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The PCL tools and resources, driven through the protocol the way a client
 * drives them, against a real runtime and a scripted provider — so an
 * "execute" test proves the persona actually answered. The runtime used to
 * answer a persona with no provider by `[Name] Response to: … (No provider
 * configured)`, and a previous suite passed on that text; it now refuses the
 * call (`WorkflowConfigurationError`), and the server refuses it earlier
 * still (`NO_PROVIDER`).
 */

import {
  ScriptedProvider,
  type Script,
} from '../../../src/eval/scripted-provider';
import { createRuntime, type Runtime } from '../../../src/runtime';
import { PclServer } from '../../../src/mcp/server/pcl-server';
import { JsonRpcErrorCode } from '../../../src/mcp/types/jsonrpc';
import { MCP_VERSION, McpMethod } from '../../../src/mcp/types/mcp';
import type { McpResponse } from '../../../src/mcp/types/mcp';
import {
  errorOf,
  listingOf,
  resultOf,
  textOf,
  toolResultOf,
} from '../../helpers/jsonrpc';
import { parseAnalysed } from '../../helpers/analysed';

const PROGRAM = `
persona Writer {
  intent: "Write"
  tone: technical
  skills { "writing" }
  constraints { "Be concise" }
}
persona Critic { intent: "Critique" }
team Review {
  members: [Writer, Critic]
  merge: chain
}
workflow Draft {
  steps: Writer -> Critic
}
`;

function runtimeWith(script: Script | null, source = PROGRAM): Runtime {
  const runtime = createRuntime();
  if (script !== null) {
    runtime.setDefaultProvider(new ScriptedProvider({ script }));
  }
  const parsed = parseAnalysed(source);
  if (!parsed.ok || parsed.value.errors.length > 0) {
    throw new Error(
      `test program does not parse: ${JSON.stringify(parsed.ok ? parsed.value.errors : parsed.error)}`
    );
  }
  runtime.load(parsed.value.program);
  return runtime;
}

let nextId = 0;
async function call(
  server: PclServer,
  method: string,
  params: Record<string, unknown> = {}
): Promise<McpResponse> {
  const response = await server.handleMessage({
    jsonrpc: '2.0',
    id: ++nextId,
    method,
    params,
  });
  if (response === null) throw new Error(`${method} sent no response`);
  return response;
}

async function serve(
  runtime: Runtime,
  options: { execution?: boolean; log?: (line: string) => void } = {}
): Promise<PclServer> {
  const server = new PclServer({
    name: 'pcl',
    version: '1.0.0',
    runtime,
    ...options,
  });
  resultOf(
    await call(server, McpMethod.Initialize, {
      protocolVersion: MCP_VERSION,
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    })
  );
  return server;
}

const tool = (server: PclServer, name: string, args: Record<string, unknown>) =>
  call(server, McpMethod.ToolsCall, { name, arguments: args });

describe('the tool list', () => {
  it('offers discovery and execution when a provider is attached', async () => {
    const server = await serve(runtimeWith({}));

    const names = listingOf(
      await call(server, McpMethod.ToolsList),
      'tools'
    ).map((t) => t.name);

    expect(names.sort()).toEqual(
      [
        'persona_execute',
        'persona_get',
        'persona_list',
        'team_execute',
        'team_get',
        'team_list',
        'workflow_list',
        'workflow_run',
      ].sort()
    );
  });

  it('offers discovery only without a provider — no tool that could only refuse', async () => {
    const server = await serve(runtimeWith(null), { execution: false });

    const names = listingOf(
      await call(server, McpMethod.ToolsList),
      'tools'
    ).map((t) => t.name);

    expect(names).not.toContain('persona_execute');
    expect(names).not.toContain('team_execute');
    expect(names).not.toContain('workflow_run');
    expect(names).toContain('persona_list');
  });

  it('names every tool in the form clients forward to a model', async () => {
    const server = await serve(runtimeWith({}));

    const tools = listingOf(await call(server, McpMethod.ToolsList), 'tools');

    for (const t of tools) {
      expect(t.name).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    }
  });

  it('marks discovery read-only and execution open-world', async () => {
    const server = await serve(runtimeWith({}));

    const byName = new Map(
      listingOf(await call(server, McpMethod.ToolsList), 'tools').map((t) => [
        t.name,
        t.annotations as Record<string, boolean>,
      ])
    );

    expect(byName.get('persona_list')?.readOnlyHint).toBe(true);
    expect(byName.get('persona_execute')?.readOnlyHint).toBe(false);
    expect(byName.get('persona_execute')?.openWorldHint).toBe(true);
  });
});

describe('persona_execute', () => {
  it("returns the persona's answer from the provider", async () => {
    const server = await serve(
      runtimeWith({ Writer: [{ content: 'a haiku about rain' }] })
    );

    const response = await tool(server, 'persona_execute', {
      persona: 'Writer',
      input: 'write a haiku',
    });

    expect(toolResultOf(response).isError).toBeUndefined();
    expect(textOf(response)).toBe('a haiku about rain');
  });

  it('reports an unknown persona as a tool error', async () => {
    const server = await serve(runtimeWith({}));

    const response = await tool(server, 'persona_execute', {
      persona: 'Nobody',
      input: 'hello',
    });

    expect(toolResultOf(response).isError).toBe(true);
    expect(textOf(response)).toBe('Persona not found: Nobody');
  });

  it('reports a provider failure as a tool error, not a protocol one', async () => {
    const server = await serve(
      runtimeWith({ Writer: [{ error: 'upstream refused the request' }] })
    );

    const response = await tool(server, 'persona_execute', {
      persona: 'Writer',
      input: 'hello',
    });

    expect(toolResultOf(response).isError).toBe(true);
  });

  it('refuses a provider-less persona, even when the tool is offered', async () => {
    // A host that left `execution` on with no provider attached: the call is
    // refused with the server's fixed sentence, and no fabricated reply — the
    // runtime's former "(No provider configured)" text — reaches a model.
    const server = await serve(runtimeWith(null));

    const response = await tool(server, 'persona_execute', {
      persona: 'Writer',
      input: 'hello',
    });

    expect(toolResultOf(response).isError).toBe(true);
    expect(textOf(response)).toContain('has no provider');
    expect(textOf(response)).not.toContain('Response to:');
  });

  it.each([
    [
      'the context argument it used to take and silently ignore',
      { persona: 'Writer', input: 'x', context: {} },
    ],
    ['an input that is not a string', { persona: 'Writer', input: 42 }],
    ['an empty input', { persona: 'Writer', input: '' }],
    ['no persona', { input: 'x' }],
  ])('refuses %s with -32602', async (_label, args) => {
    const server = await serve(runtimeWith({}));

    const error = errorOf(await tool(server, 'persona_execute', args));

    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
  });
});

describe('team_execute', () => {
  it("returns the team's merged answer", async () => {
    const server = await serve(
      runtimeWith({
        Writer: [{ content: 'draft' }],
        Critic: [{ content: 'reviewed draft' }],
      })
    );

    const response = await tool(server, 'team_execute', {
      team: 'Review',
      input: 'write',
    });

    expect(toolResultOf(response).isError).toBeUndefined();
    expect(textOf(response)).toContain('reviewed draft');
  });

  it('reports an unknown team as a tool error', async () => {
    const server = await serve(runtimeWith({}));

    const response = await tool(server, 'team_execute', {
      team: 'Ghosts',
      input: 'hello',
    });

    expect(toolResultOf(response).isError).toBe(true);
    expect(textOf(response)).toBe('Team not found: Ghosts');
  });
});

describe('workflow_run', () => {
  it('runs the workflow and returns its output', async () => {
    const server = await serve(
      runtimeWith({
        Writer: [{ content: 'draft' }],
        Critic: [{ content: 'approved' }],
      })
    );

    const response = await tool(server, 'workflow_run', {
      workflow: 'Draft',
      input: 'write a haiku',
    });

    expect(toolResultOf(response).isError).toBeUndefined();
    expect(textOf(response)).toBe('approved');
  });

  it('reports an unknown workflow as a tool error', async () => {
    const server = await serve(runtimeWith({}));

    const response = await tool(server, 'workflow_run', {
      workflow: 'Nope',
      input: 'x',
    });

    expect(toolResultOf(response).isError).toBe(true);
    expect(textOf(response)).toBe('Workflow not found: Nope');
  });

  it('is cancelled by notifications/cancelled, and answers nothing', async () => {
    let release: () => void = () => {};
    const blocking = new ScriptedProvider({ script: {} });
    blocking.generateResponse = (request) =>
      new Promise((_resolve, reject) => {
        release = () => reject(new Error('released'));
        request.signal?.addEventListener('abort', () =>
          reject(new Error('aborted'))
        );
      });
    const runtime = runtimeWith(null);
    runtime.setDefaultProvider(blocking);
    const server = await serve(runtime);

    const pending = server.handleMessage({
      jsonrpc: '2.0',
      id: 'run-1',
      method: McpMethod.ToolsCall,
      params: {
        name: 'workflow_run',
        arguments: { workflow: 'Draft', input: 'x' },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await server.handleMessage({
      jsonrpc: '2.0',
      method: McpMethod.NotificationCancelled,
      params: { requestId: 'run-1' },
    });
    release();

    expect(await pending).toBeNull();
  });
});

describe('discovery tools', () => {
  it('lists personas with their state', async () => {
    const server = await serve(runtimeWith({}));

    const text = textOf(await tool(server, 'persona_list', {}));

    expect(text).toContain('- Writer (inactive)');
    expect(text).toContain('- Critic (inactive)');
  });

  it('describes one persona', async () => {
    const server = await serve(runtimeWith({}));

    const text = textOf(
      await tool(server, 'persona_get', { persona: 'Writer' })
    );

    expect(text).toContain('**Persona**: Writer');
    expect(text).toContain('**Intent**: Write');
    expect(text).toContain('**Constraints**: 1 constraint(s)');
  });

  it('lists teams with their merge mode', async () => {
    const server = await serve(runtimeWith({}));

    expect(textOf(await tool(server, 'team_list', {}))).toContain(
      '- Review (2 members, merge: chain)'
    );
  });

  it('describes one team', async () => {
    const server = await serve(runtimeWith({}));

    const text = textOf(await tool(server, 'team_get', { team: 'Review' }));

    expect(text).toContain('**Members**: Writer, Critic');
  });

  it('lists workflows', async () => {
    const server = await serve(runtimeWith({}));

    expect(textOf(await tool(server, 'workflow_list', {}))).toBe(
      'Available Workflows:\n- Draft'
    );
  });

  it('says plainly when the program declares nothing of a kind', async () => {
    const server = await serve(
      runtimeWith({}, 'persona Solo { intent: "Alone" }')
    );

    expect(textOf(await tool(server, 'team_list', {}))).toBe(
      'The loaded program declares no team.'
    );
    expect(textOf(await tool(server, 'workflow_list', {}))).toBe(
      'The loaded program declares no workflow.'
    );
  });

  it.each([
    ['persona_get', { persona: 'Nobody' }, 'Persona not found: Nobody'],
    ['team_get', { team: 'Nobody' }, 'Team not found: Nobody'],
  ])('%s reports an unknown name as a tool error', async (name, args, text) => {
    const server = await serve(runtimeWith({}));

    const response = await tool(server, name, args);

    expect(toolResultOf(response).isError).toBe(true);
    expect(textOf(response)).toBe(text);
  });
});

describe('resources', () => {
  it('lists one concrete URI per persona and team', async () => {
    const server = await serve(runtimeWith({}));

    const uris = listingOf(
      await call(server, McpMethod.ResourcesList),
      'resources'
    ).map((r) => r.uri);

    expect(uris).toEqual([
      'pcl://persona/Writer',
      'pcl://persona/Critic',
      'pcl://team/Review',
    ]);
  });

  it('lists the two templates', async () => {
    const server = await serve(runtimeWith({}));

    const { resourceTemplates } = resultOf<{
      resourceTemplates: { uriTemplate: string }[];
    }>(await call(server, McpMethod.ResourcesTemplatesList));

    expect(resourceTemplates.map((t) => t.uriTemplate)).toEqual([
      'pcl://persona/{name}',
      'pcl://team/{name}',
    ]);
  });

  it('reads a persona as JSON text in a contents list', async () => {
    const server = await serve(runtimeWith({}));

    const { contents } = resultOf<{
      contents: { uri: string; mimeType: string; text: string }[];
    }>(
      await call(server, McpMethod.ResourcesRead, {
        uri: 'pcl://persona/Writer',
      })
    );

    expect(contents).toHaveLength(1);
    expect(contents[0].mimeType).toBe('application/json');
    const persona = JSON.parse(contents[0].text);
    expect(persona.name).toBe('Writer');
    expect(persona.config.intent).toBe('Write');
  });

  it('reads a team with its member names', async () => {
    const server = await serve(runtimeWith({}));

    const { contents } = resultOf<{ contents: { text: string }[] }>(
      await call(server, McpMethod.ResourcesRead, { uri: 'pcl://team/Review' })
    );

    expect(JSON.parse(contents[0].text).members).toEqual(['Writer', 'Critic']);
  });

  it('says where a team lead comes from, in the tool and the resource (ADR-050 D1)', async () => {
    const server = await serve(
      runtimeWith(
        {},
        `persona Writer { intent: "Write" }
persona Critic { intent: "Critique" }
team Review { members: [Writer, Critic] conflict: Critic > Writer }`
      )
    );

    expect(
      textOf(await tool(server, 'team_get', { team: 'Review' }))
    ).toContain('**Primary**: Critic (from the conflict order)');
    const { contents } = resultOf<{ contents: { text: string }[] }>(
      await call(server, McpMethod.ResourcesRead, { uri: 'pcl://team/Review' })
    );
    expect(JSON.parse(contents[0].text)).toMatchObject({
      primary: 'Critic',
      primarySource: 'conflict',
    });
  });

  it.each([
    ['pcl://persona/Nobody'],
    ['pcl://team/Nobody'],
    ['pcl://persona/'],
  ])('answers %s with -32002', async (uri) => {
    const server = await serve(runtimeWith({}));

    const error = errorOf(await call(server, McpMethod.ResourcesRead, { uri }));

    expect(error.code).toBe(-32002);
  });
});

describe('execution through executeEntry', () => {
  it('runs a locked persona — active from load, it refuses activate()', async () => {
    const server = await serve(
      runtimeWith(
        { Sealed: [{ content: 'sealed answer' }] },
        'persona Sealed { intent: "Answer" lock: "production seal" }'
      )
    );

    const response = await tool(server, 'persona_execute', {
      persona: 'Sealed',
      input: 'hello',
    });

    expect(toolResultOf(response).isError).toBeUndefined();
    expect(textOf(response)).toBe('sealed answer');
  });

  it('refuses a team whose members have no provider, instead of merging placeholders', async () => {
    const server = await serve(runtimeWith(null));

    const response = await tool(server, 'team_execute', {
      team: 'Review',
      input: 'write',
    });

    expect(toolResultOf(response).isError).toBe(true);
    expect(textOf(response)).toContain('has no provider');
    expect(textOf(response)).not.toContain('Response to:');
  });

  it('never returns the provider’s own failure text; the log gets it', async () => {
    const logged: string[] = [];
    const server = await serve(
      runtimeWith({
        Writer: [{ error: 'vendor said: token sk-LEAK revoked' }],
      }),
      { log: (line) => logged.push(line) }
    );

    const response = await tool(server, 'persona_execute', {
      persona: 'Writer',
      input: 'hello',
    });

    expect(toolResultOf(response).isError).toBe(true);
    expect(JSON.stringify(response)).not.toContain('sk-LEAK');
    expect(textOf(response)).toBe('The model provider failed to answer.');
    expect(logged.join('\n')).toContain('sk-LEAK');
  });

  it('never returns a workflow failure’s provider text either', async () => {
    const server = await serve(
      runtimeWith({ Writer: [{ error: 'vendor said: sk-LEAK2' }] })
    );

    const response = await tool(server, 'workflow_run', {
      workflow: 'Draft',
      input: 'x',
    });

    expect(toolResultOf(response).isError).toBe(true);
    expect(JSON.stringify(response)).not.toContain('sk-LEAK2');
  });
});

describe('failures inside the runtime', () => {
  it('reach the log, and the client sees a fixed sentence', async () => {
    const logged: string[] = [];
    const runtime = runtimeWith({});
    runtime.getAllPersonas = () => {
      throw new Error('C:\\Projets\\pcl\\src\\runtime\\index.ts:4960 exploded');
    };
    const server = await serve(runtime, { log: (line) => logged.push(line) });

    const response = await tool(server, 'persona_list', {});

    expect(toolResultOf(response).isError).toBe(true);
    expect(JSON.stringify(response)).not.toContain('Projets');
    expect(logged.join('\n')).toContain('exploded');
  });
});
