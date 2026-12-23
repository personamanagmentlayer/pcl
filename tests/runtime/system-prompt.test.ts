/**
 * The system-prompt builder on its own inputs (ADR-045 D1): the two that no
 * file can carry — a session language and a decision call — and the offer
 * filter the runtime and the prompt target share.
 */

import { withPersonaDefaults } from '../../src/runtime/persona-config';
import {
  buildSystemPrompt,
  capabilityRoundsOf,
  offeredCapabilityNames,
  type SystemPromptInput,
} from '../../src/runtime/system-prompt';
import { buildApprovalDutyPrompt } from '../../src/compose/approval';

const input = (
  overrides: Partial<SystemPromptInput> = {},
  config: Parameters<typeof withPersonaDefaults>[0] = {}
): SystemPromptInput => ({
  config: withPersonaDefaults({ intent: 'help', ...config }),
  offered: [],
  capabilityRounds: 1,
  approvalDuty: false,
  ...overrides,
});

describe('buildSystemPrompt', () => {
  it('names a session language, by its name rather than its tag', () => {
    expect(buildSystemPrompt(input({}, { language: 'fr' }))).toContain(
      'Write every response in French, whatever language the request is in.'
    );
  });

  it('writes the tag itself for a language it cannot name', () => {
    expect(buildSystemPrompt(input({}, { language: 'x-klingon' }))).toContain(
      'Write every response in x-klingon,'
    );
  });

  it('frames the approval duty last but the credential and format lines', () => {
    const text = buildSystemPrompt(
      input({ approvalDuty: true }, { outputFormat: 'json' })
    );
    expect(text).toContain(buildApprovalDutyPrompt());
    expect(text.endsWith('Format your response as valid JSON.')).toBe(true);
  });

  it('states no capability section when nothing is offered', () => {
    expect(buildSystemPrompt(input())).not.toContain('You can invoke');
  });

  it('is pure: the same input, the same text', () => {
    expect(buildSystemPrompt(input({ offered: ['a'] }))).toBe(
      buildSystemPrompt(input({ offered: ['a'] }))
    );
  });
});

describe('offeredCapabilityNames', () => {
  it('keeps declaration order and drops what the tool policy forbids', () => {
    const config = withPersonaDefaults({
      manifestPolicy: {
        toolPolicy: { allowlist: ['b', 'a'], denylist: [] },
        forbidCredentialExposure: false,
      },
    });
    expect(offeredCapabilityNames(['a', 'c', 'b'], config)).toEqual(['a', 'b']);
  });

  it('offers everything declared when there is no policy', () => {
    expect(offeredCapabilityNames(['a', 'b'], withPersonaDefaults({}))).toEqual(
      ['a', 'b']
    );
  });
});

describe('capabilityRoundsOf', () => {
  it('defaults to one round, and reads a declared bound', () => {
    expect(capabilityRoundsOf(withPersonaDefaults({}))).toBe(1);
    expect(
      capabilityRoundsOf(withPersonaDefaults({ capabilityRounds: 3 }))
    ).toBe(3);
  });
});
