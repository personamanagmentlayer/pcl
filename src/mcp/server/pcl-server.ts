/**
 * PCL MCP Server
 *
 * Exposes the personas, teams and workflows of a loaded PCL program as MCP
 * tools and resources. `pcl serve mcp <file>` builds one over stdio
 * (ADR-033); a host can build one over any `McpTransport`.
 *
 * What a client can do here is what `pcl run` and `pcl repl` can do: send to a
 * persona or a team, run a workflow, read what is loaded. Nothing more — no
 * tool loads a file, changes a persona or reaches the host's disk. The
 * execution tools are offered only when the host says a provider is attached;
 * otherwise every call would be refused (`NO_PROVIDER`), and a tool that can
 * only fail is better absent.
 */

import { executeEntry } from '../../runtime/entry-execution.js';
import {
  IMAGE_LIMITS,
  IMAGE_MEDIA_TYPES,
  type ImageInput,
} from '../../runtime/providers/images.js';
import type { Runtime } from '../../runtime/index.js';
import { describeTeamLead } from '../../runtime/team-lead.js';
import type { McpResource, McpToolCallResult } from '../types/mcp.js';
import {
  PclMcpServer,
  type McpServerConfig,
  type ToolCallContext,
} from './server.js';

/**
 * PCL MCP Server Configuration
 */
export interface PclServerConfig extends McpServerConfig {
  /**
   * PCL Runtime instance, with its program already loaded.
   */
  readonly runtime: Runtime;

  /**
   * Whether to offer the tools that invoke a model: `persona_execute`,
   * `team_execute`, `workflow_run`. Pass `false` when no provider is attached
   * — the tools are then absent rather than present and refusing every
   * call. Defaults to `true`.
   */
  readonly execution?: boolean;

  /** Directory handed to gate verifiers by `workflow_run`. */
  readonly workspace?: string;
}

/** Longest persona, team or workflow name accepted. */
const MAX_NAME = 256;

/** Longest input accepted, in characters (1 MiB of ASCII). */
const MAX_INPUT = 1_048_576;

const nameProperty = (what: string) =>
  ({
    type: 'string',
    description: `Name of the ${what}, as declared in the PCL file`,
    minLength: 1,
    maxLength: MAX_NAME,
  }) as const;

const inputProperty = (what: string) =>
  ({
    type: 'string',
    description: `Message for the ${what}`,
    minLength: 1,
    maxLength: MAX_INPUT,
  }) as const;

/**
 * A persona's arguments (ADR-043 D5): the member each parameter takes, by
 * name. Checked by the runtime's one validator — exact member names, nothing
 * unknown, nothing missing — before any model call.
 */
const argsProperty = {
  type: 'object',
  description:
    'The member each persona parameter takes, by name, e.g. {"language": "Python"}: the exact name of a member of the enum the parameter is declared with',
} as const;

/**
 * Images sent with the input (ADR-064), in the shape MCP gives an image
 * everywhere it carries one — `ImageContent`, `{ type: "image", data,
 * mimeType }` — rather than a shape of PCL's own. MCP defines no image
 * *argument*: a tool's arguments are JSON its input schema describes, so
 * the schema below is the contract, and `ImageContent`'s member names make
 * a client's image block passable as it is. Its optional `annotations` and
 * `_meta` are refused, not ignored: neither would be honoured.
 *
 * The bounds are ADR-063's, declared here so the server's own validator
 * refuses an oversized list before the handler runs; the transport's
 * message bound (4 MiB by default over stdio) caps a call before that.
 */
const imagesProperty = {
  type: 'array',
  description: `Images sent with the input, each MCP image content { "type": "image", "data": <base64>, "mimeType": ${IMAGE_MEDIA_TYPES.map((type) => `"${type}"`).join(' | ')} }: inline bytes (padded standard base64, never a URL), at most ${IMAGE_LIMITS.maxImages}, ${IMAGE_LIMITS.maxBytes} bytes decoded and ${IMAGE_LIMITS.maxEdge} px a side each. Refused when the target cannot be shown images.`,
  maxItems: IMAGE_LIMITS.maxImages,
  items: {
    type: 'object',
    properties: {
      type: { type: 'string', enum: ['image'] },
      data: {
        type: 'string',
        minLength: 4,
        maxLength: Math.ceil(IMAGE_LIMITS.maxBytes / 3) * 4,
      },
      mimeType: { type: 'string', enum: [...IMAGE_MEDIA_TYPES] },
    },
    required: ['type', 'data', 'mimeType'],
  },
} as const;

/** MCP image content, as the schema above admitted it. */
interface McpImageArgument {
  readonly type: 'image';
  readonly data: string;
  readonly mimeType: string;
}

/** The images of a call in the runtime's shape (ADR-063 D1), or none. */
function imagesOf(value: unknown): readonly ImageInput[] | undefined {
  if (value === undefined) return undefined;
  return (value as readonly McpImageArgument[]).map((image) => ({
    // Checked against the closed set by the schema, then by the runtime's
    // one image validator, which `executeEntry` runs before anything else.
    mediaType: image.mimeType as ImageInput['mediaType'],
    data: image.data,
  }));
}

/**
 * PCL-specific MCP Server
 *
 * Registers PCL personas, teams, and workflows as MCP tools
 */
export class PclServer extends PclMcpServer {
  private readonly runtime: Runtime;
  private readonly workspace: string | undefined;
  /** Where a failed execution's detail goes: never to the client. */
  private readonly entryLog: (line: string) => void;

  constructor(config: PclServerConfig) {
    super({
      name: config.name,
      version: config.version,
      ...(config.title !== undefined ? { title: config.title } : {}),
      instructions:
        config.instructions ??
        'Each persona, team and workflow of a PCL program is available here. List them with persona_list, team_list and workflow_list; read one as a resource (pcl://persona/{name}, pcl://team/{name}).',
      ...(config.log !== undefined ? { log: config.log } : {}),
    });

    this.runtime = config.runtime;
    this.workspace = config.workspace;
    this.entryLog = config.log ?? (() => {});

    this.registerDiscoveryTools();
    if (config.execution !== false) this.registerExecutionTools();
    this.registerPclResources();
  }

  /**
   * Tools that read what is loaded and change nothing.
   */
  private registerDiscoveryTools(): void {
    const readOnly = { readOnlyHint: true, openWorldHint: false } as const;

    this.registerTool(
      {
        name: 'persona_list',
        description: 'List the personas of the loaded PCL program',
        inputSchema: { type: 'object', properties: {} },
        annotations: readOnly,
      },
      async () => this.listPersonas()
    );

    this.registerTool(
      {
        name: 'persona_get',
        description: 'Describe one persona of the loaded PCL program',
        inputSchema: {
          type: 'object',
          properties: { persona: nameProperty('persona') },
          required: ['persona'],
        },
        annotations: readOnly,
      },
      async (args) => this.getPersonaInfo(args.persona as string)
    );

    this.registerTool(
      {
        name: 'team_list',
        description: 'List the teams of the loaded PCL program',
        inputSchema: { type: 'object', properties: {} },
        annotations: readOnly,
      },
      async () => this.listTeams()
    );

    this.registerTool(
      {
        name: 'team_get',
        description: 'Describe one team of the loaded PCL program',
        inputSchema: {
          type: 'object',
          properties: { team: nameProperty('team') },
          required: ['team'],
        },
        annotations: readOnly,
      },
      async (args) => this.getTeamInfo(args.team as string)
    );

    this.registerTool(
      {
        name: 'workflow_list',
        description: 'List the workflows of the loaded PCL program',
        inputSchema: { type: 'object', properties: {} },
        annotations: readOnly,
      },
      async () => this.listWorkflows()
    );
  }

  /**
   * Tools that invoke a model through the runtime, under every contract,
   * budget and gate the program declares.
   */
  private registerExecutionTools(): void {
    const invokes = { readOnlyHint: false, openWorldHint: true } as const;

    this.registerTool(
      {
        name: 'persona_execute',
        description:
          'Send a message to a persona of the loaded PCL program and return its answer',
        inputSchema: {
          type: 'object',
          properties: {
            persona: nameProperty('persona'),
            input: inputProperty('persona'),
            args: argsProperty,
            images: imagesProperty,
          },
          required: ['persona', 'input'],
        },
        annotations: invokes,
      },
      async (args, context) =>
        this.executePersona(
          args.persona as string,
          args.input as string,
          args.args as Record<string, unknown> | undefined,
          imagesOf(args.images),
          context
        )
    );

    this.registerTool(
      {
        name: 'team_execute',
        description:
          'Send a message to a team of the loaded PCL program and return its merged answer',
        inputSchema: {
          type: 'object',
          properties: {
            team: nameProperty('team'),
            input: inputProperty('team'),
            images: imagesProperty,
          },
          required: ['team', 'input'],
        },
        annotations: invokes,
      },
      async (args, context) =>
        this.executeTeam(
          args.team as string,
          args.input as string,
          imagesOf(args.images),
          context
        )
    );

    this.registerTool(
      {
        name: 'workflow_run',
        description:
          'Run a workflow of the loaded PCL program on an input and return its output',
        inputSchema: {
          type: 'object',
          properties: {
            workflow: nameProperty('workflow'),
            input: inputProperty('workflow'),
            input_json: {
              type: 'string',
              description:
                'The input as a JSON document, for a workflow whose input: is not a string — checked whole against that type before step 1. Give input or input_json, not both',
              minLength: 1,
              maxLength: MAX_INPUT,
            },
            args: argsProperty,
            images: imagesProperty,
          },
          required: ['workflow'],
        },
        annotations: invokes,
      },
      async (args, context) =>
        this.runWorkflow(
          args.workflow as string,
          args.input as string | undefined,
          args.input_json as string | undefined,
          args.args as Record<string, unknown> | undefined,
          imagesOf(args.images),
          context
        )
    );
  }

  /**
   * Execute a persona — through `executeEntry`, the one entry point every
   * server shares: it activates only an inactive persona (a locked one is
   * active and refuses activation), forwards the client's cancellation to
   * the provider, refuses a persona without a provider, and answers a failure
   * with a fixed sentence while the detail goes to this server's log.
   */
  private async executePersona(
    name: string,
    input: string,
    args: Readonly<Record<string, unknown>> | undefined,
    images: readonly ImageInput[] | undefined,
    context: ToolCallContext
  ): Promise<McpToolCallResult> {
    return this.answer(
      await executeEntry(
        this.runtime,
        {
          kind: 'persona',
          name,
          input,
          ...(args !== undefined && { args }),
          ...(images !== undefined && { images }),
        },
        { signal: context.signal, log: this.entryLog }
      )
    );
  }

  /**
   * Execute a team — the same entry point: a member without a provider is
   * refused before any member is called, so no member that has one spends
   * on an answer the team cannot give.
   */
  private async executeTeam(
    name: string,
    input: string,
    images: readonly ImageInput[] | undefined,
    context: ToolCallContext
  ): Promise<McpToolCallResult> {
    return this.answer(
      await executeEntry(
        this.runtime,
        { kind: 'team', name, input, ...(images !== undefined && { images }) },
        { signal: context.signal, log: this.entryLog }
      )
    );
  }

  /**
   * Run a workflow, cancelled when the client cancels the call
   */
  private async runWorkflow(
    name: string,
    input: string | undefined,
    inputJson: string | undefined,
    args: Readonly<Record<string, unknown>> | undefined,
    images: readonly ImageInput[] | undefined,
    context: ToolCallContext
  ): Promise<McpToolCallResult> {
    if (this.runtime.getWorkflow(name) === undefined) {
      // Answered before the input is read, as it always was.
      return failure(`Workflow not found: ${name}`);
    }
    if ((input === undefined) === (inputJson === undefined)) {
      return failure(
        `workflow_run takes input (a string) or input_json (a JSON document), exactly one`
      );
    }
    let value: unknown = input;
    if (inputJson !== undefined) {
      try {
        value = JSON.parse(inputJson);
      } catch {
        // The document is the caller's data: it is never echoed.
        return failure('input_json is not a JSON document');
      }
    }
    return this.answer(
      await executeEntry(
        this.runtime,
        {
          kind: 'workflow',
          name,
          input: value,
          ...(args !== undefined && { args }),
          ...(images !== undefined && { images }),
        },
        {
          signal: context.signal,
          log: this.entryLog,
          ...(this.workspace !== undefined && { workspace: this.workspace }),
        }
      )
    );
  }

  /** An entry's outcome as a tool result: its output, or its fixed sentence. */
  private answer(
    result: Awaited<ReturnType<typeof executeEntry>>
  ): McpToolCallResult {
    if (!result.ok) return failure(result.error.message);
    const output = result.value.output;
    return text(
      typeof output === 'string' ? output : JSON.stringify(output, null, 2)
    );
  }

  /**
   * List all available personas
   */
  /**
   * An agent a host instantiated from a template (ADR-044): its prompt
   * holds the host's value, so no MCP tool or resource lists, reads or runs
   * it — this server serves the program's personas.
   */
  private isAgent(name: string): boolean {
    // An agent's own name too: one with identity parameters runs only as
    // `name[p=M]`, and its bare name selects a variant (ADR-043).
    return this.runtime.agentTemplate(name) !== null;
  }

  private listPersonas(): McpToolCallResult {
    const agents = this.runtime.agentInstanceNames();
    const personas = this.runtime
      .getAllPersonas()
      .filter((persona) => !agents.has(persona.getState().name));
    if (personas.length === 0) {
      return text('The loaded program declares no persona.');
    }
    return text(
      `Available Personas:\n${personas
        .map((p) => {
          const state = p.getState();
          return `- ${state.name} (${state.active ? 'active' : 'inactive'})`;
        })
        .join('\n')}`
    );
  }

  /**
   * Get detailed persona information
   */
  private getPersonaInfo(name: string): McpToolCallResult {
    const persona =
      this.runtime.getPersona(name) ??
      this.runtime.getPersonaInstances(name)[0];
    if (!persona || this.isAgent(persona.getState().name)) {
      return failure(`Persona not found: ${name}`);
    }

    const state = persona.getState();
    const params = this.runtime.getPersonaParameters(
      persona.getParams()?.persona ?? name
    );
    return text(
      [
        `**Persona**: ${state.name}`,
        ...(params === null
          ? []
          : [
              ...params.parameters.map(
                (spec) =>
                  `**Parameter**: ${spec.name}: ${spec.type} (${spec.class}) — ${[...spec.members.keys()].join(' | ')}${spec.default === null ? ', required' : `, default ${spec.default}`}`
              ),
              `**Variants**: ${params.instances.join(', ')}`,
            ]),
        `**Status**: ${state.active ? 'Active' : 'Inactive'}`,
        `**Intent**: ${state.config.intent || 'N/A'}`,
        `**Tone**: ${state.config.tone}`,
        `**Depth**: ${state.config.depth}`,
        `**Verbosity**: ${state.config.verbosity}`,
        `**Skills**: ${state.config.skills.join(', ') || 'None'}`,
        `**Constraints**: ${state.config.constraints.length} constraint(s)`,
        `**Tags**: ${state.config.tags.join(', ') || 'None'}`,
        `**Messages Processed**: ${state.stats.messagesProcessed}`,
        `**Tokens Used**: ${state.stats.tokensUsed}`,
      ].join('\n')
    );
  }

  /**
   * List all available teams
   */
  private listTeams(): McpToolCallResult {
    const teams = this.runtime.getAllTeams();
    if (teams.length === 0) {
      return text('The loaded program declares no team.');
    }
    return text(
      `Available Teams:\n${teams
        .map((t) => {
          const state = t.getState();
          return `- ${state.name} (${state.members.length} members, merge: ${state.config.mergeMode}${state.config.mergeStrategy ? `(${state.config.mergeStrategy})` : ''})`;
        })
        .join('\n')}`
    );
  }

  /**
   * Get detailed team information
   */
  private getTeamInfo(name: string): McpToolCallResult {
    const team = this.runtime.getTeam(name);
    if (!team) return failure(`Team not found: ${name}`);

    const state = team.getState();
    return text(
      [
        `**Team**: ${state.name}`,
        `**Members**: ${state.members.map((m) => m.name).join(', ')}`,
        `**Merge Mode**: ${state.config.mergeMode}${state.config.mergeStrategy ? `(${state.config.mergeStrategy})` : ''}`,
        // Where the lead comes from (ADR-050 D1): a derived lead is never
        // shown as if it had been declared.
        `**Primary**: ${describeTeamLead({ name: state.primary?.name ?? null, source: state.primarySource }) ?? 'None'}`,
        `**Requests Processed**: ${state.stats.requestsProcessed}`,
        `**Consensus Reached**: ${state.stats.consensusReached}`,
        `**Conflicts Resolved**: ${state.stats.conflictsResolved}`,
      ].join('\n')
    );
  }

  /**
   * List all available workflows
   */
  private listWorkflows(): McpToolCallResult {
    const names = this.runtime.getWorkflowNames();
    if (names.length === 0) {
      return text('The loaded program declares no workflow.');
    }
    return text(
      `Available Workflows:\n${names.map((name) => `- ${name}`).join('\n')}`
    );
  }

  /**
   * Personas and teams as resources: one concrete URI per loaded declaration,
   * listed by `resources/list`, and a template per kind for
   * `resources/templates/list`.
   */
  private registerPclResources(): void {
    this.registerResourceTemplate(
      {
        uriTemplate: 'pcl://persona/{name}',
        name: 'Persona Definition',
        description: 'The configuration and statistics of a loaded persona',
        mimeType: 'application/json',
      },
      {
        list: () =>
          this.runtime
            .getAllPersonas()
            .filter((persona) => !this.isAgent(persona.getState().name))
            .map(
              (persona): McpResource => ({
                uri: `pcl://persona/${encodeURIComponent(persona.getState().name)}`,
                name: persona.getState().name,
                description: 'PCL persona',
                mimeType: 'application/json',
              })
            ),
        read: async (uri, { name }) => {
          const persona = this.runtime.getPersona(name);
          if (!persona || this.isAgent(name)) return null;
          const state = persona.getState();
          return {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                id: state.id,
                name: state.name,
                active: state.active,
                config: state.config,
                stats: state.stats,
              },
              null,
              2
            ),
          };
        },
      }
    );

    this.registerResourceTemplate(
      {
        uriTemplate: 'pcl://team/{name}',
        name: 'Team Definition',
        description: 'The members, merge mode and statistics of a loaded team',
        mimeType: 'application/json',
      },
      {
        list: () =>
          this.runtime.getAllTeams().map(
            (team): McpResource => ({
              uri: `pcl://team/${encodeURIComponent(team.getState().name)}`,
              name: team.getState().name,
              description: 'PCL team',
              mimeType: 'application/json',
            })
          ),
        read: async (uri, { name }) => {
          const team = this.runtime.getTeam(name);
          if (!team) return null;
          const state = team.getState();
          return {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                id: state.id,
                name: state.name,
                members: state.members.map((m) => m.name),
                primary: state.primary?.name,
                primarySource: state.primarySource,
                config: state.config,
                stats: state.stats,
              },
              null,
              2
            ),
          };
        },
      }
    );
  }
}

function text(value: string): McpToolCallResult {
  return { content: [{ type: 'text', text: value }] };
}

function failure(message: string): McpToolCallResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}
