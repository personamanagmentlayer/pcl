/**
 * A runtime holding one template (ADR-044), for the agent routes: keyed audit
 * log in memory, a scripted provider, `Concierge` loaded.
 */

import { createAuditLog } from '../../../src/audit';
import { ScriptedProvider } from '../../../src/eval/scripted-provider';
import { createRuntime, type Runtime } from '../../../src/runtime';
import { MemorySink } from '../../audit/helpers';
import { parseAnalysed } from '../../helpers/analysed';

export const CONCIERGE = `persona Concierge {
  slot customer: Name(max: 48)
  intent: \`Assist the customers of \${customer} with their bookings\`
}
persona Plain {
  slot unit: Identifier(max: 8)
  intent: \`Answer for unit \${unit}\`
}
`;

export interface AgentRuntime {
  readonly runtime: Runtime;
  readonly sink: MemorySink;
  readonly provider: ScriptedProvider;
}

export function agentRuntime(
  options: { readonly maxTemplateInstances?: number } = {}
): AgentRuntime {
  const sink = new MemorySink();
  const provider = new ScriptedProvider({
    script: {
      '*': Array.from({ length: 20 }, (_, index) => ({
        content: `answer ${index}`,
      })),
    },
  });
  const runtime = createRuntime({
    audit: createAuditLog({
      sink,
      subjectSalt: 'an-http-test-salt-of-32-bytes!!',
    }),
    ...(options.maxTemplateInstances !== undefined && {
      maxTemplateInstances: options.maxTemplateInstances,
    }),
  });
  runtime.setDefaultProvider(provider);
  const parsed = parseAnalysed(CONCIERGE);
  if (!parsed.ok || parsed.value.errors.length > 0) {
    throw new Error('the agent fixture does not parse');
  }
  runtime.load(parsed.value.program);
  return { runtime, sink, provider };
}

/** Just the runtime, for a server that only needs one. */
export function agentHost(): Runtime {
  return agentRuntime().runtime;
}
