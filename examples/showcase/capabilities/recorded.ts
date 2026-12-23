/**
 * The hook target behind `@onComplete(recorded)` in ../showcase.pcl.
 *
 * An after-hook observes: its result changes nothing in the flow, and a failure
 * is reported on the event stream (`hook:invoked`), never swallowed. Only the
 * length of the answer is kept here — the content itself should not be written
 * to a log by default.
 */
export default async function recorded(args: {
  readonly persona: string;
  readonly content: string;
}): Promise<{ ok: boolean }> {
  process.stderr.write(
    `[recorded] ${args.persona} answered (${args.content.length} chars)\n`
  );
  return { ok: true };
}
