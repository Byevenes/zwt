# Project goals

**Draft pending the owner's confirmation.** These goals are a proposal mined from this repo. The owner approves project-level goal changes.

Baselines below were measured on 2026-12-29 at commit `d692c16`, unless a row says `not measured`. Numbers are copied from the command output. Nothing here is an estimate.

## How to read a goal

Each goal has an outcome, a metric, a measurement method, a baseline, a target, and a guardrail. A subsystem goal names the project goal it serves.

## Project goals

### G-1. Create a worktree with the right branch, base, and identity

- **Outcome.** `zwt new` creates a worktree from the resolved base, applies the folder identity in that worktree, and a second run reports the existing worktree.
- **Metric.** Exit code of the binary smoke for `zwt new`, and the repo test suite result.
- **Method.** `bun run build && bash scripts/smoke-new.sh dist/zwt` and `bun run test`.
- **Baseline.** 2026-12-29, `d692c16`: `bash scripts/smoke-new.sh dist/zwt` printed `smoke-new ok` and exited 0. `bun run test` printed `Test Files  52 passed (52)` and `Tests  521 passed | 1 expected fail (522)` and exited 0.
- **Target.** Smoke exits 0. The suite stays green.
- **Guardrail.** `bun run typecheck` and `bun run lint` stay exit 0. Tests keep using temporary repos (`CONTRIBUTING.md`).

### G-2. Required checks stay green

- **Outcome.** Typecheck, lint, test, and build succeed on this tree, matching CI.
- **Metric.** Exit codes of the four commands in `package.json`, and the vitest counts as printed.
- **Method.** `bun run typecheck`; `bun run lint`; `bun run test`; `bun run build`.
- **Baseline.** 2026-12-29, `d692c16`:
  - `bun run typecheck` → `$ tsc --noEmit`, exit 0.
  - `bun run lint` → `$ oxlint --type-aware --deny-warnings src test`, exit 0.
  - `bun run test` → `Test Files  52 passed (52)`; `Tests  521 passed | 1 expected fail (522)`; `Duration  35.88s`; exit 0.
  - `bun run build` → `bundle  346 modules`; `compile  dist/zwt`; exit 0.
- **Target.** All four commands exit 0. The one expected fail in `test/exclude.properties.test.ts` stays an expected fail until that gap is closed on purpose.
- **Guardrail.** `docs/feature-map.md` stays aligned with the command tree (`test/feature-map.test.ts`). Advisory `bun run mutants` is not a CI gate (`AGENTS.md`); its result on this commit is `not measured`.

### G-3. Never write tracked files or global git config

- **Outcome.** zwt leaves tracked files, the main checkout identity, and `--global` git config unchanged. Hooks go under the unversioned hooks directory, or zwt prints a snippet and writes nothing.
- **Metric.** Tests that assert no `--global` argument, and guard tests that write nothing when `core.hooksPath` is tracked. Suite-level result stands in until a dedicated count is recorded.
- **Method.** `bun run test` (see `test/new.test.ts`, `test/git.test.ts`, `test/guard.test.ts`, `test/log.integration.test.ts`).
- **Baseline.** 2026-12-29, `d692c16`: suite as in G-2. A dedicated count of those assertions is `not measured`.
- **Target.** Those tests stay in the suite and pass.
- **Guardrail.** G-1 still holds: `zwt new` still creates the worktree and sets worktree-local identity.

### G-4. Config stays one portable file with no secrets

- **Outcome.** The config file (`examples/zwt.toml`) validates at runtime, rejects a value that looks like a secret, and stores `ssh_key` as a path. Invalid config fails with the line and a fix.
- **Metric.** `zwt config check` on the example file and on the invalid fixture; doctor smoke; suite result.
- **Method.** `bun run build && ./dist/zwt config check --config examples/zwt.toml`; `./dist/zwt config check --config test/fixtures/invalid.toml` (must exit non-zero); `bash scripts/smoke-doctor.sh dist/zwt`; `bun run test`.
- **Baseline.** 2026-12-29, `d692c16`:
  - `./dist/zwt --version` printed `zwt v0.1.0`, exit 0.
  - `./dist/zwt config check --config examples/zwt.toml` printed `ok examples/zwt.toml: 3 identities, 2 profiles`, exit 0.
  - `./dist/zwt config check --config test/fixtures/invalid.toml` printed `error: invalid config test/fixtures/invalid.toml` and `identity.personal.email: must be an email address`, exit 1.
  - `bash scripts/smoke-doctor.sh dist/zwt` printed `smoke-doctor ok`, exit 0.
- **Target.** Valid example exits 0. Invalid fixture exits non-zero. Doctor smoke exits 0.
- **Guardrail.** Config check still rejects a PEM private-key block (`src/services/Config.ts`). zwt still never reads the SSH key file (`docs/adr/0014-ssh-key-path-never-read.md`).

### G-5. Cleanup refuses unfinished or unmanaged work

- **Outcome.** `zwt prune --merged` and `zwt rm` keep dirty, unmerged, new, external, locked, current, and main checkouts unless the documented flags apply.
- **Metric.** Worktree tests in the suite. A dedicated prune/rm count is `not measured`.
- **Method.** `bun run test` (see `test/worktrees.test.ts`, `test/worktrees.integration.test.ts`).
- **Baseline.** 2026-12-29, `d692c16`: suite as in G-2.
- **Target.** Those tests stay green. `zwt prune` without `--merged` still exits non-zero (`docs/commands.md`).
- **Guardrail.** G-1 still holds. A worktree prune keeps as `external` can still be removed by `zwt rm` (`docs/adr/0009-prune-managed-and-new-worktrees.md`).

## Subsystem goals

### G-6. Identity and doctor (serves G-1, G-3, G-4)

- **Outcome.** Linked worktrees carry the expected email. A wrong email in a linked worktree fails. An unset or inherited email in the main checkout warns and exits 0.
- **Metric.** Doctor smoke exit code; identity and doctor tests.
- **Method.** `bun run build && bash scripts/smoke-doctor.sh dist/zwt`; `bun run test` (`test/doctor.test.ts`, `test/doctor.integration.test.ts`, `test/identity.test.ts`).
- **Baseline.** 2026-12-29, `d692c16`: `smoke-doctor ok`, exit 0. Suite as in G-2. Per-file test counts are `not measured`.
- **Target.** Smoke exits 0. Doctor and identity tests pass.
- **Guardrail.** Doctor stays read-only (`README.md`). JSON keeps `"schemaVersion": 1` until a field is removed or changes meaning (`docs/learn/15-doctor-json-schema-and-runtime-service.md`).

### G-7. Config and init (serves G-4)

- **Outcome.** `zwt init` writes a real starter identity or stops. `zwt config check` names the bad line and a fix.
- **Metric.** Config check commands in G-4; init tests.
- **Method.** Same config-check commands as G-4; `bun run test` (`test/config.test.ts`, `test/init.test.ts`, `test/init.integration.test.ts`).
- **Baseline.** 2026-12-29, `d692c16`: config-check results as in G-4. Init test counts are `not measured`.
- **Target.** Example config stays valid. Invalid fixture stays rejected.
- **Guardrail.** `zwt init` still writes only the user config file (`README.md`). includeIf import stays opt-in (`docs/adr/0006-init-imports-includeif-on-request.md`).

### G-8. Worktree lifecycle (serves G-1, G-5)

- **Outcome.** `new`, `list`, `status`, `path`, `rm`, and `prune` agree on slug, managed folder, and keep reasons.
- **Metric.** New smoke; worktree tests.
- **Method.** `bash scripts/smoke-new.sh dist/zwt`; `bun run test` (`test/new.test.ts`, `test/new.integration.test.ts`, `test/worktrees.test.ts`, `test/worktrees.integration.test.ts`, `test/list.integration.test.ts`).
- **Baseline.** 2026-12-29, `d692c16`: `smoke-new ok`, exit 0. Suite as in G-2.
- **Target.** Smoke exits 0. Those tests pass.
- **Guardrail.** `--dry-run` still writes nothing (`scripts/smoke-new.sh`; `test/dry-run.test.ts`).

### G-9. Bootstrap (serves G-1, G-3)

- **Outcome.** On create, `copy_files` copies named regular files and skips a destination that already exists. `post_create` runs only after confirmation or `--yes`.
- **Metric.** Bootstrap tests. A dedicated bootstrap count is `not measured`.
- **Method.** `bun run test` (`test/bootstrap.integration.test.ts`, `test/copy-glob.test.ts`, `test/copy-glob.properties.test.ts`).
- **Baseline.** 2026-12-29, `d692c16`: suite as in G-2.
- **Target.** Those tests pass.
- **Guardrail.** Copy still skips `.git` and does not follow a symlink (`docs/adr/0010-bootstrap-copy-files-and-post-create.md`). Action log still omits file bytes.

### G-10. Guards (serves G-3)

- **Outcome.** `zwt guard install` writes local POSIX hooks, chains a foreign hook, and writes nothing when `core.hooksPath` is tracked.
- **Metric.** Guard tests. A dedicated guard count is `not measured`.
- **Method.** `bun run test` (`test/guard.test.ts`, `test/guard.integration.test.ts`).
- **Baseline.** 2026-12-29, `d692c16`: suite as in G-2.
- **Target.** Those tests pass.
- **Guardrail.** Installed hooks stay POSIX `sh` and byte-identical to `hooks/pre-commit.sh` and `hooks/pre-push.sh` (`docs/commands.md`).

### G-11. CLI contract (serves G-2, G-3)

- **Outcome.** Every user-facing command supports `--dry-run`. The feature map matches the command tree. Errors carry a `fix` line.
- **Metric.** Feature-map test; dry-run test; suite result.
- **Method.** `bun run test` (`test/feature-map.test.ts`, `test/dry-run.test.ts`).
- **Baseline.** 2026-12-29, `d692c16`: suite as in G-2. Per-file counts are `not measured`.
- **Target.** Those tests pass.
- **Guardrail.** A new command still needs a feature-map row (`AGENTS.md`).

### G-12. Tests (serves G-2)

- **Outcome.** Unit tests use fakes. Integration tests use temporary repos and real git.
- **Metric.** Suite file count and pass counts as printed by vitest.
- **Method.** `bun run test`.
- **Baseline.** 2026-12-29, `d692c16`: `Test Files  52 passed (52)`; `Tests  521 passed | 1 expected fail (522)`.
- **Target.** Suite stays green. The expected fail stays documented in `test/exclude.properties.test.ts` until the gap is closed.
- **Guardrail.** Tests do not use a developer's real repo (`CONTRIBUTING.md`; `docs/learn/08-testing-with-effect-vitest.md`).

## Met

None.

## Not measured on this draft

- Line or branch coverage.
- `bun run mutants`.
- Per-file vitest counts.
- Binary size.
- Installer checksums on a published release.
- The pending guided session in `docs/learn/guided-session.md`.

## Changelog

| Date | Change | Evidence |
| --- | --- | --- |
| 2026-12-29 | First draft, G-1 through G-12, pending owner confirmation. | Baselines measured at commit `d692c16`. |
