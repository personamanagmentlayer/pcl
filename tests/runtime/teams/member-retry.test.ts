/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Runtime Tests: per-member retry policy of a team
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A member that failed got one attempt and no more: with no quorum the whole
 * team failed on a single transient provider error, and under a quorum the
 * merge quietly ran on fewer opinions. Each member is now retried under the
 * team's policy, and every failed attempt is reported.
 */

import {
  createPersona,
  createTeam,
  type PersonaInstance,
  type RuntimeEvent,
} from '../../../src/runtime';
import {
  ProviderInvocationError,
  TeamMemberTimeoutError,
  TeamQuorumError,
  WorkflowConfigurationError,
} from '../../../src/runtime/workflow/errors';
import type { Message, Response } from '../../../src/runtime';
import { MockProvider } from '../../../src/runtime/providers/mock';

const MESSAGE: Message = {
  id: 'm1',
  timestamp: new Date(),
  from: 'test',
  to: 'team',
  content: 'question',
  metadata: {},
};

/** A member whose `process` follows a scripted sequence of outcomes. */
function scriptedMember(
  name: string,
  outcomes: readonly ('ok' | Error)[]
): { member: PersonaInstance; calls: () => number } {
  // A provider is attached, as on any member that can answer: a team refuses
  // a member without one before calling anyone. `process` is replaced below.
  const instance = createPersona(
    name.toLowerCase(),
    name,
    { intent: `${name} for testing` },
    new MockProvider()
  );
  let call = 0;

  const response = (): Response => ({
    id: `${name}-r${call}`,
    personaId: name,
    content: `${name} answered`,
    confidence: { value: 1, source: 'override', basis: 'test' },
    metadata: {},
    timestamp: new Date(),
  });

  instance.process = async (): Promise<Response> => {
    const outcome = outcomes[Math.min(call, outcomes.length - 1)];
    call++;
    if (outcome !== 'ok') throw outcome;
    return response();
  };

  return { member: instance, calls: () => call };
}

const FAST_RETRY = {
  count: 2,
  strategy: 'constant' as const,
  delayMs: 1,
  maxDelayMs: 1,
  jitter: false,
};

function teamOf(
  members: PersonaInstance[],
  config: Parameters<typeof createTeam>[3] = {}
) {
  const team = createTeam('t1', 'Panel', members, {
    mergeMode: 'consensus',
    ...config,
  });
  const events: RuntimeEvent[] = [];
  team.on((event) => {
    events.push(event);
  });
  return { team, events };
}

const memberFailures = (events: RuntimeEvent[]) =>
  events.filter(
    (e): e is Extract<RuntimeEvent, { type: 'team:member-failed' }> =>
      e.type === 'team:member-failed'
  );

describe('Team member retry policy', () => {
  describe('by default', () => {
    it('does not retry, so behaviour is unchanged until configured', async () => {
      const flaky = scriptedMember('Critic', [
        new ProviderInvocationError('Critic', 'test'),
        'ok',
      ]);
      const steady = scriptedMember('Author', ['ok']);
      const { team } = teamOf([flaky.member, steady.member], {
        quorum: { required: 1, total: 2 },
      });

      await team.process(MESSAGE, [flaky.member, steady.member]);

      expect(flaky.calls()).toBe(1);
    });

    it('reports the dropped member instead of losing it silently', async () => {
      const flaky = scriptedMember('Critic', [
        new ProviderInvocationError('Critic', 'test'),
      ]);
      const steady = scriptedMember('Author', ['ok']);
      const { team, events } = teamOf([flaky.member, steady.member], {
        quorum: { required: 1, total: 2 },
      });

      await team.process(MESSAGE, [flaky.member, steady.member]);

      const failures = memberFailures(events);
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({
        member: 'Critic',
        attempt: 1,
        willRetry: false,
        errorCode: 'PROVIDER_INVOCATION',
      });
    });
  });

  describe('with a retry policy', () => {
    it('retries a transient failure and keeps the member in the merge', async () => {
      const flaky = scriptedMember('Critic', [
        new ProviderInvocationError('Critic', 'test'),
        new ProviderInvocationError('Critic', 'test'),
        'ok',
      ]);
      const steady = scriptedMember('Author', ['ok']);
      const { team, events } = teamOf([flaky.member, steady.member], {
        retry: FAST_RETRY,
      });

      const merged = await team.process(MESSAGE, [flaky.member, steady.member]);

      expect(flaky.calls()).toBe(3);
      expect(merged.content).toContain('Critic answered');

      const failures = memberFailures(events);
      expect(failures.map((f) => f.attempt)).toEqual([1, 2]);
      expect(failures.every((f) => f.willRetry)).toBe(true);
      expect(failures.every((f) => f.delayMs === 1)).toBe(true);
    });

    it('stops after the configured number of attempts', async () => {
      const broken = scriptedMember('Critic', [
        new ProviderInvocationError('Critic', 'test'),
      ]);
      const steady = scriptedMember('Author', ['ok']);
      const { team, events } = teamOf([broken.member, steady.member], {
        retry: FAST_RETRY,
        quorum: { required: 1, total: 2 },
      });

      await team.process(MESSAGE, [broken.member, steady.member]);

      expect(broken.calls()).toBe(3); // first attempt + 2 retries
      const failures = memberFailures(events);
      expect(failures).toHaveLength(3);
      expect(failures.at(-1)).toMatchObject({ attempt: 3, willRetry: false });
    });

    it('retries a member that timed out', async () => {
      const slow = scriptedMember('Critic', ['ok']);
      let call = 0;
      slow.member.process = async () => {
        call++;
        if (call === 1) await new Promise((r) => setTimeout(r, 50));
        return {
          id: 'r',
          personaId: 'Critic',
          confidence: { value: 1, source: 'override', basis: 'test' },
          from: 'Critic',
          content: 'Critic answered',
          metadata: {},
          timestamp: new Date(),
        };
      };
      const steady = scriptedMember('Author', ['ok']);
      const { team, events } = teamOf([slow.member, steady.member], {
        retry: FAST_RETRY,
        timeout: 10,
      });

      await team.process(MESSAGE, [slow.member, steady.member]);

      const failures = memberFailures(events);
      expect(failures[0]).toMatchObject({
        errorCode: 'TEAM_MEMBER_TIMEOUT',
        willRetry: true,
      });
      expect(call).toBe(2);
    });

    it('fails the quorum when retries do not bring the member back', async () => {
      const broken = scriptedMember('Critic', [
        new ProviderInvocationError('Critic', 'test'),
      ]);
      const alsoBroken = scriptedMember('Author', [
        new ProviderInvocationError('Author', 'test'),
      ]);
      const { team } = teamOf([broken.member, alsoBroken.member], {
        retry: FAST_RETRY,
        quorum: { required: 2, total: 2 },
      });

      await expect(
        team.process(MESSAGE, [broken.member, alsoBroken.member])
      ).rejects.toBeInstanceOf(TeamQuorumError);
    });
  });

  describe('failures it must not retry', () => {
    it('lets a configuration error out on the first attempt', async () => {
      const misconfigured = scriptedMember('Critic', [
        new WorkflowConfigurationError('Unknown provider'),
      ]);
      const steady = scriptedMember('Author', ['ok']);
      const { team, events } = teamOf([misconfigured.member, steady.member], {
        retry: FAST_RETRY,
      });

      await expect(
        team.process(MESSAGE, [misconfigured.member, steady.member])
      ).rejects.toBeInstanceOf(WorkflowConfigurationError);

      expect(misconfigured.calls()).toBe(1);
      expect(memberFailures(events)).toHaveLength(0);
    });

    it('does not retry an error outside the retryable taxonomy', async () => {
      const odd = scriptedMember('Critic', [new RangeError('bad index')]);
      const steady = scriptedMember('Author', ['ok']);
      const { team, events } = teamOf([odd.member, steady.member], {
        retry: FAST_RETRY,
        quorum: { required: 1, total: 2 },
      });

      await team.process(MESSAGE, [odd.member, steady.member]);

      expect(odd.calls()).toBe(1);
      expect(memberFailures(events)[0]).toMatchObject({
        willRetry: false,
        errorCode: 'UNCLASSIFIED',
      });
    });
  });

  it('classifies a member timeout without ending the run', async () => {
    const error = new TeamMemberTimeoutError('Panel', 'Critic', 10);
    expect(error.code).toBe('TEAM_MEMBER_TIMEOUT');
    expect(error.message).toContain('Critic');
    expect(error.message).toContain('Panel');
  });
});
