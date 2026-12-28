# Command reference

Every example below was run with the compiled binary on throwaway repos under an isolated home. Paths use `~` for that home. Output is copied from those runs. The flags come from `--help`.

Global flags on every command: `--dry-run` (print the writes instead of running them), `--help`, `--version`, `--completions <shell>`, `--wizard`, `--log-level`.

The examples assume the repo `~/personal/toy` (branch `main`) and the starter config from `zwt init` with the identity edited.

## init

Writes `zwt.toml`: a personal starter, or the `includeIf gitdir` identities of your git config with `--import-includeif`.

```sh
zwt init --yes
```

```
wrote starter ~/.config/zwt/zwt.toml (identity dev@dummy.invalid)
```

The starter identity is the `user.name` and `user.email` of your global git config, and the profile is `~/personal/**`: change `match` to the folder your repos live in. `zwt new` sets that identity in the new worktree. If git has no user, `init` writes nothing and exits 1 (`error: cannot write a starter identity into ...: git config has no user.name`); pass `--name` and `--email` or set them with `git config --global`.

With two `includeIf` entries, `zwt init --import-includeif --yes` prints `wrote ~/.config/zwt/zwt.toml (2 identities)`. It writes one `[identity.*]` and one `[[profile]]` per folder, named `dev`, `dev-2` (rename them). Each profile gets `base_branch` from the `origin/HEAD` of the repos below its folder; a repo with another base gets a `[[project]]`, and a folder where no repo has `origin/HEAD` gets none and the command prints a note. `zwt --dry-run init` prints the file without writing it.

## config

```sh
zwt config check
```

```
ok ~/.config/zwt/zwt.toml: 1 identities, 1 profiles
```

An invalid value exits 1 with the line and a fix:

```
error: invalid config ~/.config/zwt/zwt.toml
  ~/.config/zwt/zwt.toml:10 profile[0].open_command: Expected string
  fix: edit ~/.config/zwt/zwt.toml and run: zwt config check
```

A missing file exits 1 with `config not found at ...`. Run `zwt init` to create it.

## project

Shows and edits the registry of repos zwt manages: `list`, `show`, `add`, `remove`, `import`. A repo that only matches a `[[profile]]` does not show up in `project list`, `sync` or `doctor --all` unless it is a `[[project]]` or the profile sets `discover = true`.

```sh
cd ~/personal/toy
zwt project add
zwt project list
zwt project show
```

```
added ~/personal/toy (identity personal)

path | base | identity | source
~/personal/toy | main | personal | project

path: ~/personal/toy
base: main
identity: personal (project)
worktrees: ~/personal/worktrees/toy
```

`project add` is idempotent and takes `--identity`. `project remove` prints `removed <path>`. `project import <folder>` adds every git repo under a folder; with `--dry-run`:

```
would add ~/work/acme/backends/repos/app-backend (identity dev)
would add ~/work/acme/frontends/repos/app-frontend (identity dev)
```

## new

Creates a worktree for a slug from the base branch of the matching profile, and sets the git identity inside that worktree only. When the identity sets `ssh_key`, it also writes `core.sshCommand` with `--worktree`.

```sh
cd ~/personal/toy
zwt new login
```

```
created ~/personal/worktrees/toy/login
  branch login from origin/main, identity dev@dummy.invalid
```

With `copy_files = [".env"]` and `post_create = ["echo setup-done"]` on the profile, and a nested slug (`zwt new feat/TKT-202-new`):

```
copied .env
echo setup-done
setup-done
created ~/work/acme/backends/worktrees/app-backend/feat/TKT-202-new
  branch feat/TKT-202-new from origin/develop, identity dev@acme.invalid
```

Flags: `--base`, `--prefix`, `--email`, `--identity`, `--strict`, `--open`, `--no-bootstrap`, `--yes` (run `post_create` without asking; on a terminal `zwt new` asks first, and without a terminal it skips `post_create` unless `--yes` is set). Errors seen: a folder no profile matches (`no git identity for ...`, exit 1), `--identity nope` (`unknown identity "nope"`, exit 1), no slug (`Missing required argument: slug`, exit 1).

## open

Runs the profile `open_command` with the worktree path as the last argument. `open_command` is one string split on spaces, not a list and not a shell line.

```sh
zwt open fix-typo
```

With `open_command = "echo opening:"`:

```
echo opening: ~/personal/worktrees/toy/fix-typo
opening: ~/personal/worktrees/toy/fix-typo
opened ~/personal/worktrees/toy/fix-typo
```

Without it, exit 1: `error: no open_command for <repo>`.

## list

Lists worktrees: path, branch, merged into the base, dirty. `--all`, or running outside a repo, covers every configured repo and adds a `repo` column. `--output json` prints `{"version": 1, "worktrees": [...]}` with `repo`, `path`, `branch`, `merged`, `dirty`, `missing` (`repo` is the main checkout of the row).

```sh
zwt list
```

```
path | branch | merged | dirty
~/personal/toy | main | yes | no
~/personal/worktrees/toy/fix-typo | fix-typo | yes | no
```

When the base does not exist (here a repo whose base is `develop` and no `base_branch` is set), `list` and `new` say where the base came from and name the real one; exit 1:

```
error: branch "main" does not exist in ~/personal/app-backend (no base_branch is set for this repo, so zwt assumed main)
  fix: set base_branch = "develop" on the matching [[profile]] or [[project]] in zwt.toml (origin/HEAD is develop), or pass --base develop
```

## status

One row per worktree: branch, base, commits ahead and behind, dirty, days since activity. `--all` and `--output json` work as in `list`.

```sh
zwt status
```

```
repo | branch | base | ahead | behind | dirty | days
~/personal/toy | main | main | 0 | 0 | no | 0
~/personal/worktrees/toy/fix-typo | fix-typo | main | 1 | 0 | no | 0
```

When the configured base does not exist in the repo (for example a repo whose base is `develop` with no `base_branch` set), ahead and behind show `?`.

## sync

Fetches `origin/<base>` and fast-forwards the local base of every configured repo. A base checked out in the main checkout moves when that checkout is clean. With `--dry-run` it prints the summary from refs already on disk and the fetches it would run.

```sh
zwt sync
```

```
repo | base | status | detail
~/personal/toy | main | fast-forward | 0147ce4..e39b029
```

An up-to-date repo prints `up-to-date` and its hash. A repo that is not configured is not in the table, and an empty table exits 0.

## guard

`zwt guard install` installs local POSIX `pre-commit` and `pre-push` hooks under the unversioned hooks directory (`git rev-parse --git-path hooks`, normally `.git/hooks`) after a `y/N` confirmation prompt (pass `--yes` / `-y` in non-interactive shells). Optional `[path]` defaults to the current repo, `--hook pre-commit|pre-push` limits the install to one hook, and `--config` points at another `zwt.toml`.

Installed hooks are byte-identical to the shipped scripts under `hooks/pre-commit.sh` and `hooks/pre-push.sh`. They are plain POSIX `sh` and run without Bun, Node, or `zwt` on `PATH`. At install time zwt writes the expected values to local git config (`zwt.guard.expectedEmail`, `zwt.guard.baseBranch`, and `zwt.guard.expectedRemote` when `expect_remote` is configured), so no tracked file is ever changed (`git status` stays clean).

- **`pre-commit`** refuses commits whose `GIT_AUTHOR_IDENT` email does not match `zwt.guard.expectedEmail`.
- **`pre-push`** refuses pushes with a mismatched author email, pushes whose remote URL does not match `zwt.guard.expectedRemote`, and direct pushes to the protected base branch (`zwt.guard.baseBranch`).
- **Chaining:** an existing non-zwt hook is moved to `<hook>.zwt-chained` and invoked after zwt's checks pass. Re-running `zwt guard install` refreshes zwt's hook without clobbering `.zwt-chained`.
- **Tracked `core.hooksPath` (e.g. Husky `.husky` or `.githooks`):** zwt writes nothing and prints a manual POSIX snippet instead.
- **Bypass env var:** set `ZWT_GUARD_BYPASS=1` to bypass zwt's guard for a single command (chained repo hooks still run).

```sh
zwt guard install
zwt guard install --yes
zwt --dry-run guard install
zwt guard status
zwt guard uninstall --yes
ZWT_GUARD_BYPASS=1 git push origin main
```

`zwt guard uninstall` removes managed zwt hooks, restores any `.zwt-chained` hook back to its original path, and unsets local `zwt.guard.*` config. `zwt guard status` prints the active `core.hooksPath`, each hook's state, configured guard values, and the bypass env var.

## doctor

Audits the effective email, `expect_remote`, `[[remote]]`, `core.hooksPath` and `core.sshCommand`. `--all` covers every configured repo, `--output json` prints the checks. Both JSON documents start with `"schemaVersion": 1`: one repo prints an object with `schemaVersion`, `repo`, `currentEmail`, `expectedEmail`, `status` and `checks`, and `--all` prints `{"schemaVersion": 1, "repos": [...]}` with the same fields per repo and no `schemaVersion` inside each row. Each check has `name`, `status`, `detail`, and `fix` only when it fails. `schemaVersion` changes only when a field is removed or changes meaning, so a reader pinned to 1 should ignore fields it does not know. The other fields are the ones printed before this version, so a reader of the unversioned output keeps working.

```sh
zwt doctor
```

```
identity ok matches dev@dummy.invalid
expect_remote ok no expect_remote
remote_identity ok no [[remote]]
hooksPath ok git default
sshCommand ok (unset)
```

A repo no profile matches exits 1:

```
identity fail no git identity for ~/code/toy: no [[project]] or [[profile]] in ~/.config/zwt/zwt.toml matches it
  fix: add a [[profile]] with match = "~/code/toy/**" to ~/.config/zwt/zwt.toml, or run: zwt identity set <name> ~/code/toy
...
error: 1 check failed
```

Runtime versions are an extra `runtime` check, one per version pin found in the repo root. The pins live in a table, so adding a runtime is one table entry:

| runtime | files read |
| --- | --- |
| `node` | `.nvmrc`, `.node-version`, `engines.node` in `package.json`, `nodejs` in `.tool-versions` |
| `dotnet` | `sdk.version` in `global.json` (honors `sdk.rollForward`, default `latestPatch`), `dotnet` in `.tool-versions` |
| `bun` | `bun` in `.tool-versions` |

A missing file adds no check. A pin that matches the installed runtime is `ok`. A different installed version, or a runtime that is not installed, is a `warn` and exits 0:

```
runtime ok node 20.11.0 matches 20 from .nvmrc
runtime warn expected 20.x from .nvmrc, found 22.1.0
runtime warn runtime dotnet not installed (expected 8.0.100 from global.json)
```

Node and bun pins accept exact, partial (`20`, `20.11`), x-ranges (`20.x`), `^`, `~`, comparators and `||`. An alias such as `lts/*` is accepted without a warning. For `dotnet`, doctor lists the installed SDKs, so a `global.json` that asks for a missing SDK does not hide the SDKs that are installed, and the check is `ok` when any installed SDK satisfies the pin. Runtime checks appear in `--output json` with `"schemaVersion": 1` unchanged.

In the main checkout, a global email that differs from the expected one is a `warn` and exits 0. `zwt doctor --all` prints `repo | current email | expected email | status`, one row per repo.

## prune

Removes clean worktrees whose branch is already merged into the base. It only touches worktrees inside the folder zwt manages for that repo. It keeps, with a reason, an external, brand-new (no commit of its own), dirty or unmerged worktree. It needs `--merged`: without it, it exits 1 with `zwt prune removes nothing unless --merged is set`.

```sh
zwt --dry-run prune --merged
zwt prune --merged --delete-branch
```

```
would remove ~/personal/worktrees/toy/fix-typo (branch fix-typo)
dry-run: planned writes
  [git] git -C ~/personal/toy worktree remove ~/personal/worktrees/toy/fix-typo
  [fs] remove ~/personal/worktrees/toy

removed ~/personal/worktrees/toy/fix-typo (branch fix-typo)
deleted branch fix-typo
```

Until `zwt sync` moves the local base, a branch merged on origin still reads as unmerged:

```
nothing to remove
kept ~/personal/worktrees/toy/fix-typo (unmerged)
kept ~/personal/worktrees/toy/login (new)
```

## rm

Removes one worktree by slug. It refuses a dirty or unmerged worktree unless `--force` is set. `--delete-branch` also deletes the local branch.

```sh
zwt rm login
```

```
removed ~/personal/worktrees/toy/login (branch login)
```

A dirty worktree exits 1:

```
error: refusing to remove dirty worktree ~/personal/worktrees/toy/demo
  fix: commit or stash the changes in ~/personal/worktrees/toy/demo, or run: zwt rm demo --force
```

`zwt rm demo --force --delete-branch` prints `removed ... (branch demo)` and `deleted branch demo`. A slug that is already gone prints `absent <slug>` and exits 0. A nested slug is passed whole: `zwt rm feat/TKT-101-login`.

## path

Prints the absolute path of the worktree for `<slug>`, the same worktree `zwt open <slug>` uses. It writes nothing, so `--dry-run` prints the same path. Stdout is only the path, which is what the `zwt cd` shell function reads.

```sh
zwt path login
```

```
~/personal/worktrees/toy/login
```

A slug with no worktree prints nothing on stdout and exits 1:

```
error: no worktree for branch "nope" in ~/personal/toy
  fix: zwt new nope
```

## cd

A child process cannot change the directory of the shell that started it, so the `zwt` binary does not run `cd` itself. `zwt shell-init zsh` and `zwt shell-init bash` print a shell function named `zwt`. It intercepts `zwt cd <slug>`, calls `command zwt path <slug>`, and runs `cd` in the current shell only when that path is a directory. Any other `zwt` command is passed to the binary unchanged.

Load it once, from `~/.zshrc`:

```sh
eval "$(zwt shell-init zsh)"
```

Or from `~/.bashrc`:

```sh
eval "$(zwt shell-init bash)"
```

Then:

```sh
zwt cd login
pwd
```

```
~/personal/worktrees/toy/login
```

If the slug does not exist, `zwt path` fails, the function returns that exit status, and the shell stays where it was:

```
error: no worktree for branch "nope" in ~/personal/toy
  fix: zwt new nope
```

Calling the binary directly, without the function, exits 1 and explains how to load it:

```
zwt cd runs inside your shell, not in the zwt binary
fix: load the shell function once, for example add this to ~/.zshrc or ~/.bashrc:
  eval "$(zwt shell-init zsh)"    # or: eval "$(zwt shell-init bash)"
```

## shell-init

Prints the function above for `zsh` or `bash`. The body is the same in both shells. Any other shell name is rejected.

```sh
zwt shell-init zsh
```

## Completion

`@effect/cli` generates a completion script for the command tree, including `path`, `cd` and `shell-init`:

```sh
zwt --completions zsh > ~/.zsh/completions/_zwt
zwt --completions bash > ~/.local/share/bash-completion/completions/zwt
```

That script completes subcommands and flags. It does not list existing worktree slugs.

## Also available

`zwt identity list|set|check`, `zwt agent <slug>` and `zwt log` (recent writes, useful to audit what zwt did).
