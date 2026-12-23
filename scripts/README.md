# Development Scripts

This folder contains development and testing scripts.

## Scripts

### Testing Scripts

- **`run-all-tests.mjs`** - Run all test suites

  ```bash
  npm run test:standalone
  ```

- **`test-full-features.mjs`** - Test full feature set

  ```bash
  npm run test:full
  ```

Parser behaviour is tested by the Vitest suite under `tests/parser/`
(`npx vitest run tests/parser`).

### Generators

- **`generate-python-protocol.mjs`** - Writes the Python SDK's protocol models and
  error classes (`sdk/python/src/pcl_sdk/_generated_protocol.py`,
  `_generated_errors.py`) from the engine protocol schema, the error taxonomy
  (`src/runtime/workflow/errors.ts`) and the remote route's error table. The
  generated files are checked in; `--check` fails when they are stale (ADR-073).

  ```bash
  node scripts/generate-python-protocol.mjs          # regenerate
  node scripts/generate-python-protocol.mjs --check  # fail when stale
  ```

### Python SDK packaging (ADR-073 F4, F8)

- **`build-engine-sea.mjs`** builds the engine as a Node single executable
  (`dist/engine/<platform>-<arch>/`): the binary, the same bundle for the
  `PCL_ENGINE=node` variant, and `engine-manifest.json`. Every build is
  smoke-tested.
  - `--dev` needs Node ≥ 25.5 (`--build-sea`) and is marked
    `"release": false`.
  - `--release` admits only an even-major LTS Node whose binary is the one its
    gpg-signed `SHASUMS256.txt` names, and a clean tree.
- **`build-python-wheels.mjs`** builds the platform wheel around one engine
  build (`dist/python/`). It refuses a dev engine in `--release`; in `--dev`
  the version is `X.Y.Z+dev.<commit>`, which PyPI refuses.
- **`finish-python-wheel.py`** is called by the above. It retags the wheel,
  embeds its CycloneDX SBOM (PEP 770), rewrites `RECORD`, and checks the
  engine files against the manifest.
- **`check-node-lag.mjs`** fails when a security release of the embedded
  Node's line is more than 7 days old (scheduled CI job). It makes no network
  call: it reads the index file it is given.

  ```bash
  node scripts/build-engine-sea.mjs --dev
  node scripts/build-python-wheels.mjs --dev
  node scripts/check-node-lag.mjs --embedded v24.21.0 --index index.json
  ```

## Usage

All scripts can be run via npm scripts (see `package.json`) or directly:

```bash
node scripts/run-all-tests.mjs
node scripts/test-full-features.mjs
```

Both read the built package (`dist/`): run `npm run build` first.

## Note

These are development-only scripts and are not included in the published package.
