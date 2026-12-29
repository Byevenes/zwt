# Design principles

**Draft pending the owner's confirmation.** These principles are a proposal mined from this repo. The owner approves every change.

A principle is a decision rule that picks a side in a tradeoff. When two principles conflict, the lower-numbered one wins.

## DP-1. Leave what zwt does not own untouched

When configuring a checkout, a hook path, or a credential would be more convenient, choose leaving tracked files, the main checkout, and the global git config as they were, because zwt owns the worktrees it creates and unversioned local hooks.

- **Tradeoff.** Convenience of writing identity, `includeIf`, or hooks into places the user already uses, versus isolation of those places.
- **Evidence.** `README.md` (Non-goals: never writes tracked files in a repo it manages); `docs/adr/0002-identity-config-scope-and-gitdir-match.md`; `docs/adr/0003-main-checkout-identity-warns.md`; `docs/adr/0005-main-checkout-inherited-email-warns.md`; `docs/adr/0014-ssh-key-path-never-read.md`; `src/services/Git.ts` (`GitConfigScope` is `"local" | "worktree"`); `src/guard-hook.ts` (`isTrackedHooksPath`); `test/new.test.ts`; `test/git.test.ts`; `test/guard.test.ts`.
- **Rejects.** Writing `user.email` into the main checkout; writing `--global` git config; installing a hook into a tracked `core.hooksPath`; editing `.gitignore`.

## DP-2. Keep unfinished or unmanaged work

When a shorter cleanup would remove a worktree that is dirty, unmerged, brand-new, locked, current, or outside the managed folder, choose keeping it, because a delete has no undo.

- **Tradeoff.** Fast cleanup of every merged-looking checkout, versus keeping work zwt did not finish or did not create.
- **Evidence.** `docs/adr/0009-prune-managed-and-new-worktrees.md`; `README.md` (`zwt prune --merged`, `zwt rm`); `docs/learn/06-refusals-as-errors.md`; `docs/learn/10-prune-keeps-and-reflog.md`; `docs/commands.md` (prune, rm); `src/commands/worktrees.ts`.
- **Rejects.** `zwt prune` without `--merged`; deleting an `external` or `new` worktree; `--force` removing the main checkout, the current directory, or a locked worktree.

## DP-3. Preview every write; a second run is a no-op

When a command can change git or the filesystem, choose a `--dry-run` plan and an idempotent re-run, because the user must see the write before it happens and a repeat must not pile on more writes.

- **Tradeoff.** A command that always mutates, versus a command that can show the plan and stay still on a second call.
- **Evidence.** `AGENTS.md`; `CONTRIBUTING.md`; `docs/adr/0001-language.md` (`--dry-run` swaps writes for a recorder); `src/cli.ts` (`DryRun`, `dryRunServices`); `src/services/DryRun.ts`; `test/dry-run.test.ts`; `docs/commands.md` (global `--dry-run`); `docs/feature-map.md` (`--dry-run`); `scripts/smoke-new.sh`.
- **Rejects.** A user-facing command with no `--dry-run`; `if (dryRun)` branches inside command logic; a second `zwt new` or `zwt project add` that writes again.

## DP-4. Stop and name the fix when a value is unknown

When identity, base branch, or a starter email cannot be known, choose stopping with a fix line, because a guessed author or a guessed base is worse than a failed command.

- **Tradeoff.** Letting the command continue with a placeholder or a default, versus failing with the command that repairs the state.
- **Evidence.** `docs/adr/0013-init-starter-identity-bases-and-base-errors.md`; `docs/adr/0006-init-imports-includeif-on-request.md`; `src/errors.ts` (`BranchNotFound`, `StarterIdentityMissing`, `fix`); `docs/learn/06-refusals-as-errors.md`; `README.md` (starter identity; missing base names its source); `docs/commands.md` (config and list errors).
- **Rejects.** Writing a placeholder identity; assuming `main` without saying so; importing `includeIf` identities with no flag and no question.

## DP-5. Store paths; never read secrets

When opening a key file or logging copied bytes would make a check more certain, choose storing the path only, because the config file (`examples/zwt.toml`) is portable and holds no secrets.

- **Tradeoff.** Verifying that a credential exists, versus never becoming a reader of secrets.
- **Evidence.** `docs/adr/0014-ssh-key-path-never-read.md`; `docs/adr/0010-bootstrap-copy-files-and-post-create.md` (action log records `copy <relative>`, never file bytes); `docs/adr/0015-post-create-confirmation.md`; `src/ssh-command.ts`; `src/services/Config.ts` (`looksLikeToken`); `docs/learn/02-schema-and-config.md`; `docs/learn/13-ssh-key-path.md`; `README.md` (Vision: one XDG config file, no secrets).
- **Rejects.** Reading, stating, or copying an SSH key file; putting key bytes in the config file (`examples/zwt.toml`); recording `.env` contents in the action log.

## DP-6. Ask before running a config command

When `post_create` could install packages or run project scripts unattended, choose printing the commands and waiting for confirmation or `--yes`, because a command from config can change the new worktree.

- **Tradeoff.** Bootstrap that always runs after `zwt new`, versus a person seeing the commands first.
- **Evidence.** `docs/adr/0015-post-create-confirmation.md`; `docs/adr/0010-bootstrap-copy-files-and-post-create.md`; `README.md` (`Run post_create in <worktree>?`); `docs/feature-map.md` (`new`); `test/bootstrap.integration.test.ts`.
- **Rejects.** Running `post_create` with no terminal and no `--yes`; treating a skipped `post_create` as an error.

## DP-7. The deepest profile wins; a broader profile fills no gaps

When a deeper profile omits a key, choose the global default, because a missing key is a choice and inheriting from a broader profile would hide it.

- **Tradeoff.** Filling omitted keys from a parent profile, versus the same precedence rule for every profile key.
- **Evidence.** `docs/adr/0007-worktrees-dir-per-profile-and-containment.md`; `README.md` (Precedence: `--flag` > `[[project]]` > most specific `[[profile]]` > global defaults); `docs/adr/0011-repo-discovery.md` (discovery is opt-in).
- **Rejects.** Inheriting `open_command` or `worktrees_dir` from a broader profile; walking repos unless `discover = true`.

## DP-8. Hooks stay POSIX `sh`; the CLI is one compiled binary

When a hook could reuse the TypeScript runtime, choose POSIX `sh` with no Bun, Node, or `zwt` on `PATH`, because hooks run on every commit.

- **Tradeoff.** Sharing CLI code with hooks, versus a commit path that needs no runtime.
- **Evidence.** `docs/adr/0001-language.md`; `hooks/pre-commit.sh`; `hooks/pre-push.sh`; `README.md` (guard hooks run without Bun or Node); `docs/learn/14-guard-hook-slot.md`; `src/guard-hook.ts` (installed hooks stay byte-identical to the shipped scripts).
- **Rejects.** A hook that calls `zwt`, Bun, or Node; rewriting a foreign hook in place instead of chaining it.

## DP-9. The command tree and the feature map stay in lockstep

When a user-facing command is added, choose updating `docs/feature-map.md` in the same change, and keep tests on temporary repos, because the map is the command inventory and a live checkout is not a fixture.

- **Tradeoff.** Shipping a command first and documenting it later, versus a test that fails when the tree and the table disagree.
- **Evidence.** `AGENTS.md`; `CONTRIBUTING.md`; `docs/feature-map.md`; `test/feature-map.test.ts`; `docs/learn/08-testing-with-effect-vitest.md`; `test/new.integration.test.ts`; `.github/workflows/ci.yml`.
- **Rejects.** A command with no feature-map row; tests that use a developer's real repo.

## Changelog

| Date | Change | Evidence |
| --- | --- | --- |
| 2026-12-29 | First draft, DP-1 through DP-9, pending owner confirmation. | Sources listed on each principle; commit `d692c16`. |
