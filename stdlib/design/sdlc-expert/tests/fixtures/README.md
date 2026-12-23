# Fixture repositories

Two trees feed `scripts/audit_sdlc.py` in the test suite:

| Tree         | What it is                                                                                |
| ------------ | ----------------------------------------------------------------------------------------- |
| `clean/`     | A realistic repository with a filled-in charter. Zero error and zero warn at `--risk R3`. |
| `defective/` | A repository and charter that between them trip 96 of the 99 checks.                      |

Neither is handed to the harness where it sits. Both are **materialised into
`tmp_path` first** by the `clean_repo` / `defective_repo` fixtures in
`../conftest.py`, and it is that copy every test passes to the harness.

Pointing `scripts/audit_sdlc.py` at a stored tree by hand is not a useful run: it
cannot see the CI workflow, so BP011 and SC006 (among others) stay silent. To
audit a fixture manually, materialise it first:

```python
python3 -c "import sys,tempfile,pathlib; sys.path.insert(0,'tests'); \
from conftest import materialise; \
print(materialise(pathlib.Path('tests/fixtures/defective'), \
                  pathlib.Path(tempfile.mkdtemp())/'defective'))"
```

## The `_dot/` convention

A dot-directory that the harness must see as `.<name>` is stored as
`_dot/<name>` instead, with its sub-structure unchanged:

```
stored on disk                              what the harness walks
clean/_dot/github/workflows/pipeline.yml →  clean/.github/workflows/pipeline.yml
clean/_dot/github/rulesets/trunk.json    →  clean/.github/rulesets/trunk.json
defective/_dot/github/workflows/deploy.yml → defective/.github/workflows/deploy.yml
```

`conftest.materialise()` copies the whole tree, then renames every entry directly
under `_dot/` to a dot-prefixed name at the fixture root and removes `_dot/`. It
is generic over `_dot/*` — `_dot/circleci` would become `.circleci` with no code
change — and it merges into a directory that already exists rather than
clobbering it.

Only paths that actually need it live under `_dot/`. `clean/.well-known/` and
`clean/.python-version` are stored literally, because nothing objects to those.

## Why

Two independent reasons, either one sufficient:

1. **Deliverability.** The file bridge that installs this skill onto a user's
   machine treats any path containing a `.github/` segment as protected and
   refuses to write it. Eight fixture files were therefore silently undeliverable.
2. **No stray CI.** A skill that ships a literal `.github/workflows/*.yml` inside
   a consuming repository risks that repository's CI discovering and running it.
   Shipping fixture workflows as inert data under `_dot/` removes the risk.

`test_no_dot_github_path_is_stored_on_disk_under_tests` in
`../test_audit_sdlc.py` fails if a literal `.github` segment reappears anywhere
under `tests/`.

## Adding a fixture file

- **An ordinary path** (`docs/…`, `runbooks/…`, `SECURITY.md`): add it where it
  belongs inside `clean/` or `defective/`. Nothing else to do.
- **A path under a dot-directory**: write it under `_dot/`, dropping the leading
  dot from the first segment only. `.github/workflows/nightly.yml` is stored as
  `_dot/github/workflows/nightly.yml`.
- **A test that reads or audits it**: take the `clean_repo` or `defective_repo`
  fixture and build the path from there — never from the stored tree under
  `tests/fixtures/`, which still has `_dot/` in it. Tests that only read a fixture
  file directly use the same fixture, so there is one code path.

`scripts/audit_sdlc.py` knows nothing about any of this, and must not: it sees a
real `.github/` tree at run time because conftest materialised one.
