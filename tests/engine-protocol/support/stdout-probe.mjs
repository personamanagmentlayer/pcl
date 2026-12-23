/**
 * `node --import` preload for `stdout-reserved.test.ts`: writes through every
 * console method and through process.stdout.write — as any code of the engine
 * might — once the engine's stdout guard is in place (process.stdout.write
 * replaced), or after a delay if it never is (an engine without the guard
 * must be caught, not wait forever). Each write carries a marker the test
 * looks for on stderr and must never find on stdout.
 */
const original = process.stdout.write;
const started = Date.now();
const FALLBACK_MS = 15_000;
const timer = setInterval(() => {
  if (process.stdout.write === original && Date.now() - started < FALLBACK_MS)
    return;
  clearInterval(timer);
  console.log('LEAK-console.log');
  console.info('LEAK-console.info');
  console.debug('LEAK-console.debug');
  console.dir({ marker: 'LEAK-console.dir' });
  console.table([{ marker: 'LEAK-console.table' }]);
  console.trace('LEAK-console.trace');
  console.group('LEAK-console.group');
  console.groupEnd();
  console.count('LEAK-console.count');
  process.stdout.write('LEAK-process.stdout.write\n');
  process.stdout.write(Buffer.from('LEAK-buffer-write\n'));
  process.stdout.write('LEAK-callback-write\n', () => {});
}, 1);
timer.unref();
