/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Which data blocks the runtime wrote, and the neutralisation of every
 * other spelling of them (ADR-066 N3, R7, C1)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The runtime delimits data a third party wrote — `<capability_result>`,
 * `<shared>`, `<retrieved>`, `<skill_file>` — and tells the model that what is
 * inside is data; and an on-demand skill's instructions in `<skill>`, ranked
 * below the system prompt (ADR-053 A3 R1).
 * A user, a team member whose output feeds the next one, or an earlier answer
 * in the history can write the same tags, and a forged block would read as
 * the runtime's own.
 *
 * So the tags are neutralised in **one** place, `buildRequest`, over every
 * piece of a request that no block constructor produced: the prompt, whoever
 * wrote it, and every history message. The blocks the constructors produced
 * are recognised by object identity in a module-private `WeakSet` — never by
 * a field a serialisation could carry. A message read back from anywhere (a
 * restored snapshot, a history handed in, a share store) is a new object,
 * unmarked, and neutralised: a genuine old block loses its tags, and no block
 * can be forged.
 *
 * **The limit, stated**: this removes the one spelling that would imitate
 * the runtime. A model can still be persuaded by text with no tag at all
 * (OWASP LLM01); neutralisation is not a guarantee about the model.
 *
 * @module @pcl/runtime/authentic-blocks
 */

import type { Message } from './index';

/** The tags only the runtime's block constructors may open or close. */
export const RESERVED_TAGS = [
  'capability_result',
  'shared',
  'retrieved',
  // A skill's instructions and its reference files, served on request by
  // `load_skill` and `load_skill_file` (ADR-053 A3, R1 D3).
  'skill',
  'skill_file',
  // The threads of a managing persona's view, named by handle (ADR-020 A1.4).
  'memory_threads',
] as const;

const AUTHENTIC = new WeakSet<Message>();

/** Marks a message a block constructor built. Returns it, for chaining. */
export function markAuthentic(message: Message): Message {
  AUTHENTIC.add(message);
  return message;
}

/** Whether a block constructor built this very object. */
export function isAuthentic(message: Message): boolean {
  return AUTHENTIC.has(message);
}

const RESERVED = new RegExp(
  `<(\\s*\\/?\\s*)(${RESERVED_TAGS.join('|')})(?![\\p{L}\\p{N}_-])`,
  'giu'
);

/**
 * `text` with every opening or closing of a reserved tag turned into text:
 * `<retrieved` becomes `&lt;retrieved`, case and spacing after `<` or `</`
 * ignored. Nothing else changes.
 */
export function neutralizeReservedTags(text: string): string {
  return text.replace(RESERVED, (_match, between: string, tag: string) => {
    return `&lt;${between}${tag}`;
  });
}

/** A history message as a request carries it: itself if authentic, else neutralised. */
export function neutralizedMessage(message: Message): Message {
  if (AUTHENTIC.has(message)) return message;
  const content = neutralizeReservedTags(message.content);
  return content === message.content ? message : { ...message, content };
}
