# zwt

A small CLI for git worktrees. One command creates a worktree with the right branch, the right base, and the right git identity for the folder it lives in, then checks that nothing is misconfigured.

Built with TypeScript + [Effect](https://effect.website), compiled with Bun to a single binary.

> **Status: experimental / in development.** Implemented today: `zwt config check`, `zwt new <slug>`, `zwt open <slug>`, `zwt agent <slug>`, `zwt identity list|set|check`, `zwt guard install|uninstall|status`, `zwt doctor`, `zwt sync`, `zwt status`, `zwt init`, `zwt list` (also `--all` and `--output json`), `zwt project list|show|add|remove|import`, `zwt prune --merged`, `zwt rm <slug>`, and `zwt log`. The backlog lives in the issues.

## Install

A tag `vX.Y.Z` (the same version as `package.json`) publishes four binaries and `checksums.txt` (SHA-256) to [GitHub Releases](https://github.com/Byevenes/zwt/releases). The installer picks the binary for this machine and checks that sum. It is POSIX `sh` and uses `curl` or `wget`, plus `sha256sum` or `shasum`.

```sh
curl -fsSL https://raw.githubusercontent.com/Byevenes/zwt/main/install.sh | sh
```

The binary is installed to `~/.local/bin/zwt`. Add that directory to `PATH` when the script says it is missing. Pin a release, or preview the download, with:

```sh
curl -fsSL https://raw.githubusercontent.com/Byevenes/zwt/main/install.sh | sh -s -- --version v0.1.0
curl -fsSL https://raw.githubusercontent.com/Byevenes/zwt/main/install.sh | sh -s -- --dry-run
```

Assets: `zwt-linux-x64`, `zwt-linux-arm64` (glibc), `zwt-darwin-arm64`, `zwt-darwin-x64`. macOS builds are not notarized. `--dir` chooses the install directory. When a download fails (for example, no release is published yet), the installer says so, prints the steps to build from source, and exits 1.

### From source

Requires [Bun](https://bun.sh) 1.4.2 or newer.

```sh
git clone https://github.com/Byevenes/zwt.git
cd zwt
bun install
bun run build                       # dist/zwt, one executable
```

## Quick start

### From scratch

1. Build it (see [From source](#from-source)) and put `dist/zwt` on your `PATH`.
2. Create the config: `zwt init --yes`. The starter identity is your global git `user.name` and `user.email`. If git has none, `init` writes nothing and says what to set, or pass `--name "Your Name" --email you@example.com`.
3. **Check `~/.config/zwt/zwt.toml`.** The profile matches `~/personal/**` and uses that identity. `zwt new` sets the profile identity in the new worktree, so a commit there uses it: change `match` to the folder your repos live in, and the identity if you commit with another email. Then run `zwt config check`.
4. Inside a repo under that folder, run `zwt doctor`. A folder that no profile matches fails with a fix line.
5. Register the repo with `zwt project add`. A repo that only matches a profile is not visited by `zwt sync`, `zwt doctor --all` or `zwt project list` until it is a `[[project]]` or the profile sets `discover = true`.
6. Work: `zwt new login`, commit in the worktree (`~/personal/worktrees/toy/login`), then `zwt status` and `zwt list`.
7. After the branch is merged on origin: `zwt sync` (it moves the local base, and `merged` depends on that), then `zwt prune --merged --delete-branch` or `zwt rm login --delete-branch`.

A pilot with a throwaway repo ran steps 2 to 7 with these exit codes: all 0. The commands and their output are in [docs/commands.md](docs/commands.md).

Things that trip up a new user:

- **Starter identity.** An older `zwt init` wrote a placeholder (`Jane Doe <jane@example.com>`) that `zwt new` then used silently. It now writes your git identity, or stops. Configs written by the older version keep the placeholder: check the `[identity.*]` blocks.
- **Config errors are strict.** `open_command` and `agent_command` are one string, not a list: `open_command = "code"`. A list fails `zwt config check` with `Expected string`.
- **Where worktrees go.** The default `worktrees_dir = "worktrees"` puts them in a `worktrees` folder beside the repo's parent folder: `~/personal/worktrees/toy/<slug>` for `~/personal/toy`. Set `worktrees_dir` on the profile or the project to change it (relative values are clamped to the profile root).
- **`zwt prune` needs `--merged`.** Without it, it exits 1.

### Migrate an existing project

For repos you already have, with git identities in `includeIf` and worktrees you created by hand.

1. `zwt init --import-includeif --dry-run` shows what it would import, and `--yes` writes it. You get one identity and one profile per `includeIf gitdir` folder, named `dev`, `dev-2`. Rename the identities.
2. **Check `base_branch` on every profile.** The import reads each folder's repos and writes `base_branch` from their `origin/HEAD`: the base most repos share goes on the profile, and a repo with another base gets a `[[project]]` with its own. A folder with no repo that has `origin/HEAD` gets none, and the command says so (`git remote set-head origin -a` sets it in a clone). Without a `base_branch` zwt assumes `main`. If that branch does not exist, `zwt new` and `zwt list` say so, name where the base came from, and when `origin/HEAD` points elsewhere they tell you to set `base_branch = "<that branch>"`.
3. **Set `worktrees_dir` to match the layout you already have.** For `~/work/acme/backends/repos/app-backend` with worktrees in `~/work/acme/backends/worktrees/app-backend/feat/<name>`, use `worktrees_dir = "../worktrees"`: it is relative to the repo's parent folder and clamped to the profile root.
4. **Register the repos.** Either `discover = true` on the profile (it walks the folder, depth set by `discover_depth`), or `zwt project import ~/work/acme` (preview it with `--dry-run`). Check with `zwt project list` and `zwt doctor --all`.
5. Existing worktrees show up in `zwt list --all` and `zwt status --all`. A nested slug removes one: `zwt rm feat/TKT-101-login`.

A working profile for that layout (names are examples):

```toml
version = 1

[identity.acme]
name = "Jane Doe"
email = "jane.doe@acme.example"

[[profile]]
match = "~/work/acme/**"
identity = "acme"
base_branch = "develop"
worktrees_dir = "../worktrees"
discover = true
copy_files = [".env"]
post_create = ["bun install"]
```

With it, on dummy repos: `zwt project list` found the three repos with their base and identity, `zwt doctor --all` was ok for each, `zwt sync` printed `up-to-date`, and `zwt new feat/TKT-202-new` created `~/work/acme/backends/worktrees/app-backend/feat/TKT-202-new` with the copy and the `post_create` command. Details: [docs/commands.md](docs/commands.md) and the ADRs for [layout](docs/adr/0007-worktrees-dir-per-profile-and-containment.md), [bootstrap](docs/adr/0010-bootstrap-copy-files-and-post-create.md) and [discovery](docs/adr/0011-repo-discovery.md).

## Usage

Every command with an example and its real output: [docs/commands.md](docs/commands.md).

```sh
./dist/zwt --version
./dist/zwt config check             # $XDG_CONFIG_HOME/zwt/zwt.toml, fallback ~/.config/zwt/zwt.toml
./dist/zwt config check --config examples/zwt.toml
./dist/zwt --dry-run config check   # prints planned writes instead of running them
./dist/zwt new login                # creates <prefix>login from the profile's base, under worktrees_dir
./dist/zwt new login --base main --prefix fix/
./dist/zwt new ABC-123              # branch_template "feature/{ticket}-{slug}" → branch feature/ABC-123
./dist/zwt new ABC-123-fix-login    # same template → branch feature/ABC-123-fix-login
./dist/zwt new login --identity personal
./dist/zwt new login --email pat@example.com
./dist/zwt --dry-run new login      # shows the fetch, worktree add and git config it would run
./dist/zwt open login               # runs the profile open_command with the worktree path
./dist/zwt agent login              # runs the profile agent_command in the worktree
./dist/zwt new login --open         # create (or reuse), then run open_command
./dist/zwt --dry-run open login     # prints the command, does not run it
./dist/zwt identity list
./dist/zwt identity set personal    # asks before writing a [[project]] entry
./dist/zwt identity check
./dist/zwt --dry-run identity set personal   # prints the [[project]] entry it would add, even without a terminal
./dist/zwt guard install --yes      # local POSIX pre-commit/pre-push guards under .git/hooks
./dist/zwt --dry-run guard install  # prints the hook write and does not create the file
./dist/zwt doctor                   # ok / warn / fail for this repo
./dist/zwt doctor --all             # one row per configured repo
./dist/zwt doctor --output json
./dist/zwt --dry-run doctor         # reads only; prints that there is nothing to write
./dist/zwt sync                      # fast-forward each configured repo's base branch
./dist/zwt --dry-run sync            # print the summary and the fetches it would run
./dist/zwt status                    # one row per worktree of this repo
./dist/zwt status --all              # every configured repo
./dist/zwt status --output json
./dist/zwt --dry-run status          # reads only; prints that there is nothing to write
./dist/zwt init                      # personal starter; in a terminal, offers to import includeIf identities
./dist/zwt init --import-includeif   # import the includeIf gitdir identities of your git config, with each folder's base_branch
./dist/zwt init --name "Jane Doe" --email jane@example.com   # starter identity when git has no user
./dist/zwt init --yes                # write zwt.toml without prompting
./dist/zwt --dry-run init            # prints the zwt.toml it would write
./dist/zwt list                      # path, branch, merged into the base, dirty
./dist/zwt list --all                # every configured repo; also what list does outside a repo
./dist/zwt list --output json
./dist/zwt project list              # repos zwt knows: [[project]] entries and discovered profile repos
./dist/zwt project add               # add this repo as a [[project]] (identity from its profile, or --identity)
./dist/zwt project import ~/work/acme   # add every git repo found under a folder
./dist/zwt project remove            # drop this repo's [[project]] entry
./dist/zwt project show --output json
./dist/zwt prune --merged            # remove clean worktrees merged into the base
./dist/zwt prune --merged --delete-branch
./dist/zwt --dry-run prune --merged  # prints the removals and does not run them
./dist/zwt rm login                  # remove the worktree for that slug
./dist/zwt rm login --force          # also remove a dirty or unmerged worktree
./dist/zwt rm login --delete-branch
./dist/zwt path login                 # absolute path of that worktree
eval "$(./dist/zwt shell-init zsh)"    # adds zwt cd <slug>; use bash in ~/.bashrc
./dist/zwt --completions zsh            # completion script for subcommands and flags
./dist/zwt log                       # recent writes from this machine
```

`zwt new` resolves branch prefix, base and identity as `--flag` > `[[project]]` > `[[profile]]` (deepest match) > defaults (`main`, no prefix, `worktrees`). `--email` and `--identity` are the identity flags. The worktree goes to `<worktrees_dir>/<repo>/<slug>`. `worktrees_dir` may be set on `[[project]]`, on `[[profile]]`, or once at the top of the file. The project value wins, then the deepest matching profile, then the global key, then `worktrees`. A broader profile does not fill a missing key. A relative value is joined under the repo's parent. When a profile matches, a `..` segment that would leave that profile's root is dropped. An absolute path, or a path that starts with `~`, is used as written after `~` expansion ([ADR 0007](docs/adr/0007-worktrees-dir-per-profile-and-containment.md)). Re-running with the same slug prints the existing worktree. Inside a linked worktree every command resolves the profile of the main checkout that owns it, so one profile (or `[[project]]`) per repo also covers its worktrees. Profile and project paths are compared after resolving symlinks, so `~/...` under a symlinked home, `/tmp/...` and `/private/tmp/...` select the same profile ([ADR 0004](docs/adr/0004-profile-owner-and-canonical-paths.md)). On a filesystem that ignores letter case (macOS by default), a slug whose branch differs from an existing one only by case stops with a message that names the existing branch.

When that profile sets `branch_template`, the template names the branch. `{prefix}` is its `branch_prefix` (empty when unset). `{ticket}` is the leading match of `ticket_pattern`, a regular expression (`*` is a quantifier, not a glob; `[[remote]].pattern` stays a substring). `{slug}` is the rest of the argument, with one leading `-` or `_` removed. An empty `{slug}` or `{prefix}` drops one `-`, `_`, or `/` written next to it, so `branch_template = "feature/{ticket}-{slug}"` makes `zwt new ABC-123` the branch `feature/ABC-123` and `zwt new ABC-123-fix-login` the branch `feature/ABC-123-fix-login`. The directory still uses the whole slug. If the template contains `{ticket}` and the slug does not start with a match, the command stops before creating a worktree. A slug is one to four `/` segments. Each segment starts with a letter, digit, or `_`, and does not contain `..` or end in `.` or `.lock`. With no template, the branch stays `<prefix><slug>`, slash included, even when the slug looks like a ticket. `{slug}` is that same text. The folder is the slug, not the branch, so a prefix is not repeated in the path ([ADR 0008](docs/adr/0008-nested-slug.md)). `--prefix` skips the template and appends the whole slug to that prefix.

When an identity resolves, `zwt new` enables `extensions.worktreeConfig` in the repo's local git config if needed, then sets `user.name` and `user.email` with `git config --worktree` inside the new worktree and checks that the effective email matches. When the identity sets `ssh_key`, `zwt new` also writes `core.sshCommand` with `--worktree` so git uses that key path. zwt never reads the key file. It does not change `--global` git config. `includeIf` is not written.

When this call creates the worktree, `zwt new` copies each file named by `copy_files` from the main checkout and then runs each `post_create` command in the new worktree. A `[[project]]` array replaces the profile array. An empty array still replaces it. If the key is absent on both, zwt copies nothing and runs nothing. A `copy_files` entry is a relative path. `*` and `?` match inside one path segment. The copy reads regular files only. It skips a symlink, skips `.git`, and skips a destination that already exists, including a file git already tracks. That is why a tracked file stays as the checkout wrote it. The line on stdout is `copied <relative>`, or `would copy <relative>` with `--dry-run`. The action log records `copy <relative>` and does not record the file bytes. `post_create` is an executable plus arguments separated by spaces, not a shell command. Before running them, `zwt new` prints each `post_create` command. On a terminal it then asks `Run post_create in <worktree>?` and runs the commands only when the answer is yes. `--yes` runs them without asking. Without a terminal (a pipe, or `CI` set) and without `--yes`, it prints `skipped post_create (pass --yes to run it)` and leaves the worktree in place. A declined confirmation prints `skipped post_create`. Either skip exits 0. Commands run in order, in the new worktree, with the terminal attached. The first failure stops the rest, keeps the worktree, and exits non-zero with that command and its exit code. `--dry-run` prints `would run <command>` and does not start a process, create the file, or create a parent directory. `--no-bootstrap` skips the copy and the commands. A second `zwt new` for a slug that already exists does neither. See [ADR 0010](docs/adr/0010-bootstrap-copy-files-and-post-create.md).

If nothing resolves and stdin is a terminal (and `CI` is unset), `zwt new` asks you to pick a configured identity and whether to save that choice as a `[[project]]` entry. Otherwise it stops. The error says the selector was skipped in non-interactive mode and names `zwt identity set`.

Before creating a worktree, `zwt new` reads `origin`. When that URL contains a `[[remote]]` pattern whose identity is not the one this folder will use, it prints a warning and continues. `--strict` exits non-zero and does not create the worktree. No origin, or no matching pattern, prints nothing. `pattern` is a case-sensitive substring, not a glob (`*` is literal). The longest match wins. An existing worktree is still reported as-is. `expect_remote` on a profile is a separate check: it only asks whether the URL contains a substring.

`zwt guard install` writes byte-identical POSIX `pre-commit` and `pre-push` hooks under `.git/hooks` after a `y/N` prompt (`--yes` to skip). Existing hooks are chained (`<hook>.zwt-chained`) and restored by `zwt guard uninstall`. If `core.hooksPath` points inside the repo (such as `.husky`), zwt prints a manual snippet and writes nothing. Hooks run in plain POSIX `sh` without Bun or Node, and `ZWT_GUARD_BYPASS=1` bypasses zwt's check for one command.

`zwt identity check` prints the effective email, the file git read it from (`git config --show-origin`), and the email zwt expected for that repo. When the identity sets `ssh_key`, it also prints the effective and expected `core.sshCommand`. In the main checkout, an unset email, or an email that comes from outside the repo (global config or an include), prints a `note:` and exits zero ([ADR 0003](docs/adr/0003-main-checkout-identity-warns.md), [ADR 0005](docs/adr/0005-main-checkout-inherited-email-warns.md)); an email set in the repo's own config that differs, or any mismatch inside a linked worktree, fails. The same main-checkout rule applies to `core.sshCommand`.

`zwt doctor` prints ok, warn, or fail for the effective email, the origin URL when the deepest profile sets `expect_remote`, whether that origin matches a `[[remote]]` that requires a different identity, `core.hooksPath`, and `core.sshCommand`. A fail exits non-zero and names a fix command. Warn alone exits zero. An unset email in the main checkout is a warn, because zwt only writes identity into the worktrees it creates ([ADR 0003](docs/adr/0003-main-checkout-identity-warns.md)). So is a different email that the main checkout takes from outside the repo, such as the global `user.email` ([ADR 0005](docs/adr/0005-main-checkout-inherited-email-warns.md)). A different email set in the repo's own config, or any wrong or unset email inside a linked worktree, is a fail. It does not write git config, files, hooks, or `zwt.toml`. `--all` uses the same checks for every `[[project]]` path and each `[[profile]]` match root that is itself a git toplevel. A profile with `discover = true` also adds every main checkout found below its root, up to `discover_depth` folder levels (default 4, at most 8). A folder with a `.git` directory is a repo and is not entered. Linked worktrees, hidden folders and `node_modules` are skipped. `zwt status --all` and `zwt sync` visit the same list ([ADR 0011](docs/adr/0011-repo-discovery.md)). Unset `core.hooksPath` is ok. A set value is a warning. It also compares the runtime versions pinned by `.nvmrc`, `.node-version`, `engines.node`, `global.json` and `.tool-versions` with the installed `node`, `.NET` SDK and `bun`; a missing file adds nothing, and a mismatch or a missing runtime is a warning ([details](docs/commands.md#doctor)). A `[[remote]]` identity mismatch is a failure. No origin, or an origin that matches no pattern, is ok. `--output json` prints a document with `"schemaVersion": 1`, for one repo or for `--all` (`{"schemaVersion": 1, "repos": [...]}`). The version changes only when a field is removed or changes meaning; readers should ignore fields they do not know. Base-branch freshness, bare-repo sanity, `includeIf`, and installing local hooks are not part of this command.

`zwt sync` fetches `origin/<base>` and fast-forwards the local base branch for that same set of repos. The base is `[[project]]` `base_branch`, then the deepest matching profile, then `main`. The update is a fast-forward of the branch ref only. A diverged base is reported and left untouched, and the command exits non-zero. A base that is ahead of origin is reported and not reset. A base checked out in the main checkout moves when that checkout has no changes, with `git merge --ff-only`, and the row says `fast-forward`; a git refusal leaves it as `checked-out` ([ADR 0012](docs/adr/0012-project-commands-global-list-and-sync-checkout.md)). A base checked out in a linked worktree, or in a main checkout with uncommitted changes, is not moved, so the working tree stays as it is (the detail says `working tree has changes` in the second case); `origin/<base>` is still fetched. A missing local branch is reported and not created. No origin, a failed fetch, or a `[[project]]` path that is not a git repository also exits non-zero. Once the local base matches origin, a later run prints `up-to-date`. `--dry-run` prints the summary from the remote-tracking refs already on disk and lists the fetches it would run.

`zwt status` prints one row per worktree: the checkout path, branch, configured base, commits ahead of and behind that base, whether the checkout is dirty, and whole days since the last activity. Activity is the later of the HEAD committer time and the newest path `git status` reports. The base is resolved from the repository's main worktree, the same way `zwt new` resolves it without `--base`: `[[project]]`, then the deepest `[[profile]]`, then `main`. Counts use that local ref and do not fetch. A missing base prints `?` and the command still exits zero. A worktree whose folder was deleted by hand (git lists it as prunable) is shown with `?` counts and `missing` in the dirty column, and `"missing": true` in JSON; the command still exits zero. `git worktree prune` forgets it. `--all` visits the same roots as `zwt doctor --all` and lists each repository once. `--output json` prints a document with `"version": 1`. The command does not write git config, the index, files, or `zwt.toml`.

`zwt init` writes only `zwt.toml`. By default it writes one personal starter: the identity is the `user.name` and `user.email` your global git config sets (`--name` and `--email` give or override them; with neither it writes nothing and says what to set), and the profile matches `~/personal/**`. includeIf identities often belong to other folders, so they are imported only with `--import-includeif`, or when you pick that option in a terminal; otherwise the command says how many it left out ([ADR 0006](docs/adr/0006-init-imports-includeif-on-request.md)). `--dry-run` prints the file it would write. An import takes each `includeIf "gitdir:..."` whose included file sets `user.email`. The identity key is that email's local-part, lowercased, with other characters folded into `-`; a second identity with the same key becomes `-2`, then `-3`. The gitdir path becomes `[[profile]] match` (`gitdir:~/personal/` is `~/personal/**`). An existing file is overwritten only after confirmation, and that is the only question when there is no includeIf identity to choose. Without a terminal the answer is no and the command exits non-zero. `--yes` skips the questions. A folder it cannot write is an error that names the file. An import also writes `base_branch`: for each folder it reads the `origin/HEAD` of the repos below it (four levels, no git process), puts the base most repos share on the profile, gives a repo with another base its own `[[project]]`, and leaves `base_branch` out, with a note, when no repo there has an `origin/HEAD` ([ADR 0013](docs/adr/0013-init-starter-identity-bases-and-base-errors.md)).

`zwt list --all`, or `zwt list` outside any repo, prints the worktrees of every configured repo (the repos of `status --all`) with a leading repo column. `--output json` prints `{"version": 1, "worktrees": [...]}` with `repo`, `path`, `branch`, `merged`, `dirty` and `missing` ([ADR 0012](docs/adr/0012-project-commands-global-list-and-sync-checkout.md)). `zwt list` prints one row per worktree: path, branch, whether that branch is an ancestor of the base (`[[project]]` > `[[profile]]` > `main`), and whether the worktree is dirty (`git status --porcelain`, including untracked files). Detached HEAD is not merged. A worktree whose directory is gone is `missing`, not clean. The main checkout is listed and is never removed.

`zwt prune --merged` removes a linked worktree only when its path is strictly inside the folder zwt manages for that repo (`<worktrees_dir>/<repo>`) and its branch has a commit of its own that is already in the base. A worktree outside that folder stays, with reason `external`. Paths are compared after resolving symlinks, so `/tmp` and `/private/tmp` are the same place, and the managed folder itself stays. A branch whose tip is still the commit it was created on stays, with reason `new`, including a worktree `zwt new` just created. When the reflog is missing, that keep applies when the tip also equals the base tip. A branch that moved and was fast-forwarded into the base is removed. Inside the managed folder, `current`, `missing`, `locked`, `detached`, `dirty`, and `unmerged` are decided before `new`. The worktree you are in stays. The main checkout and a bare worktree are left off the list. Without `--merged` the command removes nothing and exits non-zero. `--delete-branch` deletes the local branch afterwards. The base branch is never deleted, and a branch that is not merged into the base is never deleted. `git branch -d` is used when the branch is contained in `HEAD`; a branch that is only in the base is deleted with `git branch -D`. `--dry-run` prints the same keep and remove lines and does not delete. `zwt rm` still removes by the resolved path, a path suffix, or the branch, including a worktree prune lists as `external`. See [ADR 0009](docs/adr/0009-prune-managed-and-new-worktrees.md).

`zwt rm <slug>` removes one linked worktree: the path `zwt new` would create, a path that ends with `/<slug>`, or the branch `<prefix><slug>`. One segment still means the last path component. An exact `zwt new` path wins when several match. It refuses a dirty or unmerged worktree unless `--force` is passed. `--force` still refuses a locked worktree, the main checkout, and the directory you are in, and it does not delete an unmerged branch. `--delete-branch` follows the same rule as prune. A slug that matches nothing prints `absent` and exits zero, unless the filesystem ignores letter case and a worktree differs only by case: then it exits non-zero and names that suffix, such as `feat/login`. When `rm` or `prune` removes the last worktree under an intermediate folder, that empty folder goes, then the empty `<worktrees_dir>/<repo>` folder. A sibling worktree keeps the intermediate folder. Nothing above `<worktrees_dir>/<repo>` is removed. `--dry-run` plans those folder removals while the worktree is still on disk.

`zwt open <slug>` runs the deepest matching profile's `open_command` in the worktree and appends the worktree path as the last argument. `zwt agent <slug>` runs `agent_command` with that worktree as its working directory and does not append the path. The slug uses the same branch as `zwt new` without flags. The resolved command is printed before it runs. `--dry-run` prints it and does not run it. The value is an executable plus arguments separated by spaces, not a shell command. A missing executable is an error that names it. With no `open_command`, `zwt open` stops and `zwt new --open` stops before it creates a worktree. With no `agent_command`, `zwt agent` stops. The deepest profile does not inherit these keys from a broader one. `zwt new --open` runs the editor after the worktree is created, and also when that slug already exists.

`zwt log` prints recent write actions from this machine: timestamp, result, and the git or file command. Entries are appended to `$XDG_STATE_HOME/zwt/actions.log` (`~/.local/state/zwt/actions.log` when `XDG_STATE_HOME` is unset). Nothing is sent over the network. Older lines are dropped so the file stays near 256 KiB; the newest line is always kept. `--dry-run` does not append.

An invalid config is rejected with the offending line and a suggested fix. A config path that is a folder, or a file you cannot read, is reported as such, not as missing. See `examples/zwt.toml` for a valid one.

`zwt project` edits the registry in `zwt.toml` and nothing else. `project add [path] [--identity key]` writes one `[[project]]` for the main checkout of that repo; the identity is the one given or the one its profile gives, and it is refused when there is none. Running it again changes nothing. `project import <folder> [--identity key] [--depth n]` adds every git repo under the folder that is not listed yet, skips (and names) a repo without an identity, and is idempotent. `project remove [path]` removes only that repo's `[[project]]` block and prints `absent` when there is none. `project list` and `project show` print base, identity and where the identity comes from (`project`, `profile` or `none`); `show` also prints the worktrees folder. `list` and `show` take `--output json`. All of them honor `--dry-run`.

## Development

- Checks: `bun run typecheck`, `bun run lint` (`oxlint --type-aware --deny-warnings` on `src` and `test`; config is `.oxlintrc.json`, the `@cloudflare/oxlint-config` preset written out rule by rule, with `options.typeAware` on), `bun run test`.
- The Cloudflare preset README still shows `tsrs@0.25.0-ts7.1.0-beta`. This repo keeps `tsrs@7.1.0-beta.tsrs4`, the TypeScript-aligned release that replaced that version. Oxlint stays at `1.94.0`, which matches the preset peer range (`oxlint ^1.94.0`, `tsrs >=0.25.0-ts7.1.0-beta`). `bun run typecheck` stays `tsc --noEmit`.
- Lint also loads the Effect rules in `tools/oxlint/anti-slop/`, copied from `dmmulroy/anti-slop` (MIT, see that folder's README and LICENSE). `no-service-constructor-imports`, `no-manual-effect-error-tag` and `prefer-effect-match` are errors. `no-manual-tag-comparison` and `no-manual-tagged-construction` are registered but off until the plain `_tag` unions move to `Data.taggedEnum`. A local rule, `zwt/no-line-comments`, fails on new `//` comments in `src` and `test`. Existing contracts stay as JSDoc. Compiler and lint directives (`// @ts-expect-error`, `// oxlint-disable-next-line`, `/// <reference`, and the same family) stay allowed.
- Mutation testing (advisory, not in CI): `bun run mutants` runs `mutant-cafe` on the bodies changed since `origin/main`. Commit first, because it diffs `HEAD`. It needs Node 24 and runs Vitest under Node, which is slower than `bun run test`. For a whole module, run `bunx mutant-cafe --file src/resolve.ts --jobs 4`. Results go to `mutants.out/` (ignored). Exit 0 even when mutants are missed; read `mutants.out/missed.txt`.
- Command map: [`docs/feature-map.md`](docs/feature-map.md). A new command needs a row there. `test/feature-map.test.ts` checks the tree.
- Design decisions: [`docs/adr/`](docs/adr/).
- Learning notes on Effect (in Spanish): [`docs/learn/`](docs/learn/).
- MVP retro: [`docs/retro.md`](docs/retro.md).
- Contributing: [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Vision

- **Profiles by folder.** A profile matches a folder (`~/work/acme/**`) and sets the base branch, branch prefix, optional branch template, and git identity for every repo under it.
- **Identity outside worktrees.** `zwt` applies identity with worktree-local git config. Writing an `includeIf "gitdir:"` snippet is still planned. `zwt doctor` compares the effective email and does not write includeIf.
- **Local guards, never versioned files.** `zwt guard install` writes local POSIX `pre-commit`/`pre-push` hooks under `.git/hooks` (or prints a manual snippet when `core.hooksPath` is tracked). `zwt doctor` does not install hooks. `info/exclude` entries are installed only in `.git/`, only after confirmation, by `zwt new`.
- **Not in `zwt doctor` yet.** Base-branch freshness (`zwt sync` fast-forwards the base; doctor does not report it), bare-repo sanity, and installing local hooks.
- **Portable.** One XDG config file, no secrets, so it moves to the next job or machine.
- **Filters you can add.** Runtime version and further checks, later.

## Non-goals

- No tracker, CI, or cloud integration that needs API tokens.
- Never writes tracked files in a repo it manages.

## Config sketch (`$XDG_CONFIG_HOME/zwt/zwt.toml`)

```toml
version = 1
worktrees_dir = "worktrees"          # relative to the project's parent folder
scratch_dir = ".scratch"             # added to .git/info/exclude

[identity.personal]
name = "Jane Doe"
email = "jane@example.com"

[identity.work]
name = "Jane Doe"
email = "jane.doe@example.com"
ssh_key = "~/.ssh/id_acme"

[identity.external]
name = "Jane Doe"
email = "jane.external@example.com"

[[profile]]
match = "~/personal/**"
identity = "personal"
base_branch = "main"

[[profile]]
match = "~/work/acme/**"
identity = "work"
base_branch = "develop"
worktrees_dir = "../worktrees"       # relative value is clamped to the profile root
discover = true                      # doctor --all, status --all and sync also visit repos below the root
# discover_depth = 4                 # folder levels to walk, 1..8
branch_prefix = "feature/"
# ticket_pattern = "[A-Z][A-Z0-9]+-[0-9]+" # regex at the start of the slug; not a [[remote]] substring
# branch_template = "feature/{ticket}-{slug}" # {ticket} {slug} {prefix}; omit to keep prefix + slug
expect_remote = "gitlab.com:acme/"
guards = ["pre-commit", "pre-push"]   # offered, installed only with confirmation
open_command = "editor"               # worktree path is appended; not a shell line
agent_command = "agent"               # working directory is the worktree
copy_files = [".env", ".env.*", "apps/web/.env.local"] # * and ? match inside one path segment
post_create = ["bun install"]         # argv in the new worktree; not a shell line

[[remote]]
pattern = "github.com/other-org/"      # substring of the origin URL; longest match wins
identity = "external"

[[project]]
path = "~/work/acme/backend/api"
base_branch = "main"                  # overrides the profile
email = "jane.ext@example.com"        # external email for this project only
copy_files = []                       # a present array replaces the profile, including empty
```

Precedence: `--flag` > `[[project]]` > most specific `[[profile]]` > global defaults.

```
zwt new <slug> [--base <ref>] [--prefix <p>] [--email <addr>] [--identity <name>] [--strict] [--open] [--no-bootstrap] [--yes] [--dry-run]
zwt open <slug> | zwt agent <slug>
zwt identity list | set <name> [path] | check [path]
zwt guard install|uninstall|status [path]
zwt doctor [path] [--all] [--output text|json]
zwt sync
zwt status [path] [--all] [--output text|json]
zwt init [--yes] [--import-includeif] [--name <name>] [--email <email>] [--dry-run]
zwt list [--all] [--output text|json]
zwt project list|show|add|remove|import [--identity <name>] [--dry-run]
zwt prune --merged [--delete-branch] [--dry-run]
zwt rm <slug> [--force] [--delete-branch] [--dry-run]
zwt log
```

## License

[MIT](LICENSE) © 2026 Brayan Yévenes
