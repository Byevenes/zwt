# Feature map

User-facing commands, then the two global flows. The description is the command's own text. `test/feature-map.test.ts` reads the command tree and fails when a row is missing, extra, or names a file that is not there.

| Command | What you get | Verified by |
| --- | --- | --- |
| `config` | `inspect zwt configuration` | `test/config.test.ts` |
| `config check` | `validate zwt.toml` | `test/config.test.ts`, `./dist/zwt config check --config examples/zwt.toml` |
| `new` | `create a worktree for <slug> from the profile's base branch` | `test/new.test.ts`, `test/new.integration.test.ts`, `test/bootstrap.integration.test.ts`, `test/copy-glob.test.ts`, `test/copy-glob.properties.test.ts`, `scripts/smoke-new.sh`, `bash scripts/smoke-new.sh dist/zwt` (--no-bootstrap skips copy_files and post_create; post_create runs only after confirmation or --yes, and --dry-run prints would run) |
| `open` | `run the profile open_command with the worktree path` | `test/open.integration.test.ts`, `test/launch.test.ts` |
| `agent` | `run the profile agent_command in the worktree` | `test/open.integration.test.ts`, `test/launch.test.ts` |
| `identity` | `git identity for a folder` | `test/identity.test.ts` |
| `identity list` | `list configured identities` | `test/identity.test.ts` |
| `identity set` | `map a folder to an identity` | `test/identity.test.ts` |
| `identity check` | `print effective, origin and expected email and SSH command` | `test/identity.test.ts` |
| `guard` | `optional local pre-commit and pre-push guards` | `test/guard.test.ts` |
| `guard install` | `install local POSIX pre-commit/pre-push guards under .git/hooks` | `test/guard.test.ts`, `test/guard.integration.test.ts` |
| `guard uninstall` | `remove local zwt guard hooks and restore any chained hooks` | `test/guard.test.ts`, `test/guard.integration.test.ts` |
| `guard status` | `show local zwt guard hook status and bypass env var` | `test/guard.test.ts`, `test/guard.integration.test.ts` |
| `doctor` | `audit identity, origin, hooks path and SSH command` | `test/doctor.test.ts`, `test/doctor.integration.test.ts`, `scripts/smoke-doctor.sh` |
| `sync` | `fetch and fast-forward the base branch of every configured repo` | `test/sync.test.ts`, `test/sync.integration.test.ts` |
| `status` | `show branch, ahead/behind base, dirty state, and days since activity` | `test/status.test.ts`, `test/status.integration.test.ts` |
| `init` | `write zwt.toml with a personal starter, or from includeIf gitdir identities with --import-includeif` | `test/init.test.ts`, `test/init.integration.test.ts` |
| `list` | `list worktrees with branch, merged and dirty` | `test/worktrees.test.ts`, `test/worktrees.integration.test.ts`, `test/list.integration.test.ts` (--all and --output json; outside a repo it lists every configured repo) |
| `prune` | `remove clean worktrees merged into the base` | `test/worktrees.test.ts`, `test/worktrees.integration.test.ts` |
| `rm` | `remove one linked worktree by slug` | `test/worktrees.test.ts`, `test/worktrees.integration.test.ts` |
| `path` | `print the absolute path of the worktree for <slug>` | `test/cd.integration.test.ts` |
| `cd` | `change directory to a worktree; needs the shell function from zwt shell-init` | `test/cd.integration.test.ts` |
| `shell-init` | `print the shell function that adds zwt cd <slug>` | `test/cd.integration.test.ts` |
| `project` | `repos zwt manages` | `test/project.test.ts`, `test/project.integration.test.ts` |
| `project list` | `list the repos zwt knows: [[project]] entries and discovered profile repos` | `test/project.test.ts`, `test/project.integration.test.ts` |
| `project show` | `show base, identity and worktrees folder of a repo` | `test/project.test.ts`, `test/project.integration.test.ts` |
| `project add` | `add a repo as a [[project]] entry` | `test/project.test.ts`, `test/project.integration.test.ts` |
| `project remove` | `remove a repo's [[project]] entry` | `test/project.test.ts`, `test/project.integration.test.ts` |
| `project import` | `add a [[project]] for every git repo found under a folder` | `test/project.test.ts`, `test/project.integration.test.ts` |
| `log` | `show recent local write actions` | `test/log.integration.test.ts`, `test/action-log.test.ts` |
| `--dry-run` | `print planned writes instead of running them` | `test/dry-run.test.ts` |
| `--wizard` | `Start wizard mode for a command` | `scripts/fuzz-bombadil.sh` |
