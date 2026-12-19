import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    // Telemetry off unless a test turns it on (see the file).
    setupFiles: ['tests/setup/telemetry-off.ts'],
    include: ['tests/**/*.test.ts'],
    exclude: [
      'tests/**/*.mjs',
      'tests/**/*.integration.test.ts', // Skip API integration tests by default
      // tests/http used to be excluded here as "can hang". It does not: the
      // suite drives the Express app through supertest without binding a port,
      // and runs in about 20s. Excluding it while `src/http` stayed in the
      // coverage include reported a whole HTTP API at 0% and left it untested
      // in CI. `vitest.http.config.ts` remains for focused runs.
      // Benchmarks are timing-sensitive and skipped unless explicitly enabled
      ...(process.env.ENABLE_BENCHMARKS === 'true'
        ? []
        : ['tests/benchmarks/**/*.test.ts']),
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: [
        'src/cli/**',
        'src/**/*.d.ts',
        // Genuine barrel files (re-exports only). NOTE: `src/**/index.ts` must
        // NOT be excluded wholesale — the lexer, parser, semantic analyzer,
        // AST, codegen and type system are all implemented inside index.ts
        // files, and excluding them hid ~15k lines of the compiler core from
        // every coverage report.
        'src/index.ts',
        'src/lsp/index.ts',
        'src/mcp/index.ts',
        'src/http/index.ts',
        'src/registry/index.ts',
        'src/skills/index.ts',
        'src/observability/index.ts',
        'src/providers/index.ts',
        'src/http/routes/index.ts',
        'src/runtime/providers/index.ts',
        'src/runtime/events/index.ts',
        'src/runtime/events/adapters/index.ts',
        'src/runtime/events/handlers/index.ts',
      ],
      // Thresholds sit just under the measured values so a regression fails
      // the build. Target: 90% for production (per CLAUDE.md).
      // Measured 2026-09-14 with Vitest 4.1.11: 71.16% lines, 70.55%
      // statements, 73.96% functions, 64.09% branches. Vitest 4 remaps V8
      // coverage onto the AST and counts branches differently: the 2026-09-05
      // Vitest 1 figures (71.9% lines, 78.8% functions, 83.5% branches) are
      // not comparable. Files added since then are above the average (84.5%
      // statements, 88.1% functions, 74.7% branches).
      // Rebased on the 2026-09-24 measurement, once tests/http joined the
      // default run: 76.39 lines / 79.79 functions / 67.96 branches / 75.69
      // statements. Set just below, so an unrelated change does not fail the
      // build while a regression still does. Raise them with the next gain.
      thresholds: {
        // Rebased on the 2026-10-05 measurement (79.71 / 71.52 / 83.90 / 80.76),
        // a point or two under each so an unrelated change does not fail the
        // build, and never above what was actually measured.
        lines: 79,
        functions: 82,
        branches: 70,
        statements: 78,
        // Next on the way to 90%, weakest first (2026-10-05):
        // - src/http/routes 26.7% (0% branches), src/http/middleware 54.5%
        // - src/registry root files 47.7%, src/lsp 59.8%, src/codegen 62.7%
        // - src/observability/prompt-cache-measurement.ts 0%: it needs a real
        //   API key, and 4.2 is the roadmap row that says so.
      },
      // Files matched by `include` are reported even when no test loads them.
      clean: true,
      // Always emit the report, including when tests fail — otherwise a single
      // failing test leaves you with no coverage data at all.
      reportOnFailure: true,
    },
    testTimeout: 10000,
    hookTimeout: 10000,
    teardownTimeout: 10000,
    pool: 'forks', // Use process isolation to prevent hanging
  },
  resolve: {
    alias: {
      '@pcl/types': resolve(__dirname, './src/types'),
      '@pcl/ast': resolve(__dirname, './src/ast'),
      '@pcl/lexer': resolve(__dirname, './src/lexer'),
      '@pcl/parser': resolve(__dirname, './src/parser'),
    },
  },
});
