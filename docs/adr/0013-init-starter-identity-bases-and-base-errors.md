# ADR 0013: init writes a real starter identity and the real base; a missing base names itself

- Status: accepted
- Date: 2026-12-15

## Context

Trying zwt on throwaway repos showed four places where a new person was misled:

1. `zwt init` wrote the identity `Jane Doe <jane@example.com>`. `zwt new` sets the profile identity in every worktree, so commits there used that address even when the global git email was another one, and nothing warned.
2. `zwt init --import-includeif` wrote profiles with no `base_branch`. For repos whose base is `develop`, `uat` or `master`, zwt assumed `main` and failed.
3. The failure said `branch "main" does not exist` and the fix said `git fetch origin main`. That is not the fix: the base was wrong, not the fetch.
4. `zwt project import --dry-run` printed the same planned write once per repo, and `zwt list --output json` left `repo` empty inside a repo.

## Decision

1. The starter identity is the `user.name` and `user.email` the global git config sets itself (`$XDG_CONFIG_HOME/git/config`, then `~/.gitconfig`, the later one wins; an `[include]`d file is not followed). `zwt init --name <name> --email <email>` gives or overrides them. When there is no name, no email, or the email is not an address, `init` writes nothing, exits non-zero, and the fix says which git setting to set or to pass `--name` and `--email`. This is the one incompatible change: a machine with no global git user used to get a placeholder file and now gets that error. The success line names the identity: `wrote starter <file> (identity <email>)`.
2. With `--import-includeif`, each imported profile gets `base_branch` from the `origin/HEAD` of the repos below its folder. The folder is the `match` without `/**` and is read with the discovery walker (4 levels). `origin/HEAD` is read from `.git/refs/remotes/origin/HEAD`: no git process and no network. The base most repos share goes on the profile. A repo with another base gets its own `[[project]]` with `path`, `identity` and `base_branch`. A profile with no repo that has an `origin/HEAD` gets no `base_branch`: zwt does not write `main` for it, and the command prints a note that names the folder.
3. `BranchNotFound` says where the base came from: `no base_branch is set for this repo, so zwt assumed main`, `base_branch of the matching [[profile]]`, `base_branch of the [[project]] for this repo`, or `from --base`. When `origin/HEAD` names another branch, the fix is `set base_branch = "<real>" on the matching [[profile]] or [[project]] in zwt.toml (origin/HEAD is <real>), or pass --base <real>`. When it agrees or is unknown, the fix stays the fetch command, with a hint to set `base_branch` when the base was a default.
4. `project import` collects the entries and writes `zwt.toml` once, so a dry run lists one write. `list --output json` fills `repo` with the main checkout of the repo also without `--all`.

## Why

A tool that sets identity must not set a made-up one. When it cannot know the identity, stopping is cheaper than a wrong author on commits. The base is known from the clone; asking the person to find it by reading an error is the failure to avoid, and guessing `main` is the bug to remove.

Rejected: prompting for the name and email in a terminal. `init` already runs without a terminal in scripts, and two flags cover both cases.

Rejected: running `git symbolic-ref` per repo during import. A folder of clients can hold dozens of repos, and the file read gives the same answer without starting processes.

## Consequences

- A clone made before `origin/HEAD` existed has none. The import leaves `base_branch` out and says so; `git remote set-head origin -a` sets it.
- `Config.upsertProject` takes one entry or a list.
- The README and `docs/commands.md` describe the new `init` behavior.
