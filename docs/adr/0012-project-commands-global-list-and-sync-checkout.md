# ADR 0012: Project commands, a global list, and a clean checked-out base in sync

- Status: accepted
- Date: 2026-12-15

## Context

Three gaps remained for a daily replacement of a worktree manager that keeps its own repo registry:

1. The registry could only be edited by hand (`[[project]]` tables) or through `identity set`.
2. `zwt list` worked only inside one repo, and had no machine-readable output.
3. `zwt sync` fetched a base branch that was checked out in the main checkout but never moved it, so the common layout (main checkout on the default branch) was always one fetch behind.

## Decision

1. `zwt project` has `list`, `show`, `add`, `remove` and `import`. All of them read and write only `zwt.toml`.
   - `add` and `import` go through `Config.upsertProject`, so a repeated call writes nothing new, and `--dry-run` prints the plan.
   - `add` takes the identity from `--identity` or from what the profile gives, and refuses when neither exists. It always records the main checkout, also when run from a linked worktree.
   - `remove` deletes only the `[[project]]` block whose path is that repo, through a pure text edit, and says `absent` when there is none.
   - `import` scans a folder with the same walker as `discover` (depth 1 to 8, default 4), adds repos not yet listed, and names the ones it skipped for lack of an identity.
   - `list` and `show` take `--output json` (`"version": 1`).
2. `zwt list` keeps its output inside a repo. Outside any repo, or with `--all`, it lists the worktrees of every configured repo (the same set as `status --all`), with a leading `repo` column. `--output json` always has a `repo` field per row, empty inside a single repo. A repo whose base branch is missing is skipped with a warning.
3. `zwt sync` moves a base that is checked out in the main checkout when that checkout has no changes, with `git merge --ff-only` from the fetched remote branch. A merge that git refuses leaves the row as `checked-out`. A base checked out in a linked worktree, or in a main checkout with changes, is left as before (the detail says when the cause is local changes).

## Why

`merge --ff-only` cannot create a merge commit or discard work, and it is only tried after a clean status, so the only change is the pure fast-forward the user would have typed. A linked worktree is someone's task checkout, so it keeps the old rule. Editing the registry as text keeps comments and ordering in a file the user also edits by hand.

## Consequences

1. `sync` no longer reports `checked-out` for a clean main checkout that is behind; it reports `fast-forward`.
2. `project remove` does not touch profiles, identities or other projects.
3. `list --all` visits every repo, so its cost grows with the registry, like `status --all`.
