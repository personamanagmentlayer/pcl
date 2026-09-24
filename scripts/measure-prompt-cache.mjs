#!/usr/bin/env node

/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Prompt cache measurement (live Anthropic API)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The unit tests for `prompt_cache` assert what PCL *sends*: `cache_control` on
 * the system prompt, and the cache token fields read back from a mocked
 * response. They cannot establish what the API actually does — whether a system
 * prompt is long enough to be cacheable at all, and what fraction of a repeated
 * call is served from the cache. That is roadmap item 4.2, and it needs a real
 * key and real spend, so it lives here rather than in the test suite.
 *
 *   ANTHROPIC_API_KEY=... node scripts/measure-prompt-cache.mjs
 *   ANTHROPIC_API_KEY=... node scripts/measure-prompt-cache.mjs --model claude-sonnet-5 --repeats 3
 *
 * What it does, for each system-prompt length in a sweep: sends the same
 * request twice in a row and reports `cache_creation_input_tokens` on the first
 * call and `cache_read_input_tokens` on the second. The shortest length whose
 * second call reads from the cache is the practical minimum for that model.
 *
 * Cost: a handful of short completions (max_tokens is 1). The system prompts are
 * generated filler, so nothing confidential leaves the machine.
 */

const API = 'https://api.anthropic.com/v1/messages';
const VERSION = '2023-06-01';

function parseArgs(argv) {
  const args = {
    model: 'claude-sonnet-5',
    repeats: 2,
    lengths: [256, 512, 1024, 2048, 4096, 8192],
  };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split('=');
    const value = inline ?? argv[++i];
    switch (flag) {
      case '--model':
        args.model = value;
        break;
      case '--repeats':
        args.repeats = Number(value);
        break;
      case '--lengths':
        args.lengths = value.split(',').map(Number);
        break;
      case '--help':
        args.help = true;
        break;
      default:
        throw new Error(`unknown flag ${flag}`);
    }
  }
  if (!Number.isInteger(args.repeats) || args.repeats < 2) {
    throw new Error('--repeats must be an integer >= 2');
  }
  if (args.lengths.some((n) => !Number.isInteger(n) || n < 1)) {
    throw new Error('--lengths must be positive integers');
  }
  return args;
}

/**
 * Filler with no instruction in it, sized in approximate tokens. A unique
 * marker per length keeps one sweep entry from reading another's cache.
 */
function systemPrompt(approxTokens, marker) {
  const sentence = `Reference block ${marker}: the reviewer records the decision, the owner and the date. `;
  const target = approxTokens * 4; // ~4 characters per token
  return sentence.repeat(Math.ceil(target / sentence.length)).slice(0, target);
}

async function call(apiKey, model, system) {
  const started = Date.now();
  const response = await fetch(API, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': VERSION,
    },
    body: JSON.stringify({
      model,
      max_tokens: 1,
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`HTTP ${response.status}: ${body.slice(0, 400)}`);
  }

  const payload = await response.json();
  const usage = payload.usage ?? {};
  return {
    durationMs: Date.now() - started,
    inputTokens: usage.input_tokens ?? 0,
    cacheWrite: usage.cache_creation_input_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      'Usage: ANTHROPIC_API_KEY=... node scripts/measure-prompt-cache.mjs [--model ID] [--repeats N] [--lengths a,b,c]'
    );
    return 0;
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    console.error(
      'ANTHROPIC_API_KEY is not set. This script measures the live API on purpose; there is nothing to fall back to.'
    );
    return 2;
  }

  console.log(`model: ${args.model}   repeats: ${args.repeats}\n`);
  console.log(
    'approx tokens | call | input | cache write | cache read | duration'
  );
  console.log(
    '------------- | ---- | ----- | ----------- | ---------- | --------'
  );

  const rows = [];
  for (const length of args.lengths) {
    const system = systemPrompt(length, `${length}-${Date.now()}`);
    const calls = [];
    for (let attempt = 1; attempt <= args.repeats; attempt++) {
      const result = await call(apiKey, args.model, system);
      calls.push(result);
      console.log(
        `${String(length).padStart(13)} | ${String(attempt).padStart(4)} | ` +
          `${String(result.inputTokens).padStart(5)} | ${String(result.cacheWrite).padStart(11)} | ` +
          `${String(result.cacheRead).padStart(10)} | ${String(result.durationMs).padStart(6)}ms`
      );
    }
    rows.push({ length, calls });
  }

  const cached = rows.filter((row) => row.calls.slice(1).some((c) => c.cacheRead > 0));
  console.log('');
  if (cached.length === 0) {
    console.log(
      'No length in this sweep was served from the cache. Either every prompt was below the model minimum, or caching is not active for this key.'
    );
  } else {
    const smallest = cached[0].length;
    console.log(
      `Smallest length served from the cache: ~${smallest} tokens (measured, not the documented figure).`
    );
    for (const row of cached) {
      const write = row.calls[0].cacheWrite;
      const read = row.calls[1].cacheRead;
      const ratio = write > 0 ? ((read / write) * 100).toFixed(1) : 'n/a';
      console.log(`  ~${row.length} tokens: wrote ${write}, read back ${read} (${ratio}%)`);
    }
  }
  console.log(
    '\nRecord the result in .roadmap/ROADMAP.md item 4.2 with the date and the model: cache minimums change per model.'
  );
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(`measure-prompt-cache: ${error.message}`);
    process.exit(1);
  }
);
