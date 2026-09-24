/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Runtime Tests: output_format reaches the system prompt
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `PersonaConfig.outputFormat` and its per-format guidance existed, and nothing
 * ever assigned it: `Runtime.load` skipped the property, so every persona
 * answered in the default prose whatever the file said. The assertion is on the
 * prompt the provider receives, not on the config object, because that is where
 * the setting either takes effect or does not.
 */

import { parse } from '../../src/parser';
import { createRuntime } from '../../src/runtime';
import type {
  AIProvider,
  GenerationRequest,
  GenerationResponse,
} from '../../src/runtime';

function capturingProvider(): {
  provider: AIProvider;
  systemPrompt: () => string;
} {
  let captured = '';
  const provider: AIProvider = {
    name: 'capturing',
    capabilities: {
      streaming: false,
      toolCalling: false,
      vision: false,
      maxTokens: 4096,
      maxContextWindow: 8192,
      models: ['test-model'],
    },
    async generateResponse(
      request: GenerationRequest
    ): Promise<GenerationResponse> {
      captured = request.systemPrompt ?? '';
      return {
        content: 'ok',
        model: 'test-model',
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
        finishReason: 'stop',
      };
    },
    async *streamResponse() {
      throw new Error('not used');
    },
    countTokens: (text: string) => Math.ceil(text.length / 4),
  };
  return { provider, systemPrompt: () => captured };
}

async function promptFor(body: string): Promise<string> {
  const parsed = parse(`persona Writer {\n  intent: "Write"\n${body}\n}`);
  if (!parsed.ok) throw new Error('parse failed');

  const { provider, systemPrompt } = capturingProvider();
  const runtime = createRuntime();
  runtime.setDefaultProvider(provider);
  runtime.load(parsed.value.program);
  runtime.activate('Writer');

  const result = await runtime.send('Writer', 'hello');
  if (!result.ok) throw result.error;
  return systemPrompt();
}

describe('persona output_format', () => {
  it('is prose by default, with no format instruction', async () => {
    const prompt = await promptFor('');

    expect(prompt).not.toContain('Format your response');
  });

  it.each([
    ['markdown', 'Format your response using Markdown syntax.'],
    ['json', 'Format your response as valid JSON.'],
    ['"ADR"', 'Format your response as an Architecture Decision Record.'],
    ['table', 'Format your response as a table.'],
  ])('reaches the system prompt for %s', async (format, guidance) => {
    const prompt = await promptFor(`  output_format: ${format}`);

    expect(prompt).toContain(guidance);
  });

  it('accepts the camelCase spelling too', async () => {
    const prompt = await promptFor('  outputFormat: markdown');

    expect(prompt).toContain('Format your response using Markdown syntax.');
  });

  it('accepts the value written as a string', async () => {
    const prompt = await promptFor('  output_format: "json"');

    expect(prompt).toContain('Format your response as valid JSON.');
  });
});
