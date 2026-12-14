# ADR 0004: A worktree takes its main checkout's profile; paths are compared resolved

- Status: accepted
- Date: 2026-12-14
- Issues: #51

## Context

`zwt new` already resolves the profile from the main checkout and creates the worktree at `<repo parent>/<worktrees_dir>/<repo>/<slug>`, which is outside the repo folder. The real run of #51 on macOS found two gaps:

1. A profile whose `match` names only the repo (`~/personal/play`) does not cover that worktree path. `zwt identity check` and `zwt doctor` inside the worktree printed `expected: (unresolved)` and failed, although `zwt new` had just written the right identity there. A second profile for `worktrees/<repo>/**` was the only workaround.
2. On macOS `/tmp` and `/var` are symlinks into `/private`, and a home folder can be reached through a symlink. git prints the resolved repo root. A profile written with the unresolved path (`~/...` under a symlinked home, or a literal `/tmp/...`) never matched, while git applied an includeIf for the same path.

## Decision

1. In a linked worktree, `identity check`, `doctor`, `open` and `agent` resolve the profile and `[[project]]` of the main checkout that owns it (from `git rev-parse --git-common-dir`), the same folder `zwt new` uses. The worktree path itself is used only when git cannot name the main checkout, or when nothing matches the main checkout but something matches the worktree path.
2. Profile roots, `[[project]]` paths and the repo root are compared after resolving symlinks in their longest existing prefix (`canonicalPath`). The text as written still matches too.

## Why

1. A worktree belongs to one repo. Resolving its identity from a different folder than the one `zwt new` used could report a failure for the identity zwt itself wrote. One profile per repo is what the #51 checklist asked for.
2. Comparing resolved paths is what git does for `includeIf "gitdir:"`. Resolving only the existing prefix keeps the comparison working for folders that do not exist yet, and leaves a relative path unchanged.
3. Rejected: asking users to add a second profile for the worktrees folder. It duplicates the identity, and a typo there silently reintroduces the failure.

## Consequences

1. `doctor --all` still lists main checkouts only; a worktree is checked when you run the command inside it.
2. Matching reads the filesystem (`realpath`). A path that does not exist is compared as written below its deepest existing folder.
