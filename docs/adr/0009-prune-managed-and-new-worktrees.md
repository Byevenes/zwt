# ADR 0009: Prune deletes only a managed worktree that has its own commit

- Status: accepted
- Date: 2026-12-15

## Context

`zwt prune --merged` removed every clean linked worktree whose branch was an ancestor of the base. That set included a checkout made with raw `git worktree add` outside `<worktrees_dir>/<repo>`, and a branch `zwt new` had just created at `acme/web`, because that tip is still the base.

## Decision

1. The managed folder is the directory of the path `resolveWorktreePath` builds for the slug `_`. A linked worktree is inside only when `canonicalPath` of its path is strictly under `canonicalPath` of that folder: the path is longer and starts with the folder plus `/`. The folder itself is outside. `/tmp` and `/private/tmp` name the same place after that resolution. Any other linked worktree is kept with reason `external`.
2. Main and bare stay unlisted. Then the check order is `external`, `current`, `missing`, `locked`, `detached`, `dirty`, `unmerged`, `new`, and only then remove.
3. A merged branch is `new` when its tip is an ancestor of the base and the oldest hash from `git reflog show --format=%H <branch>` equals that tip. An empty or failed reflog is empty, not a failed command: the branch is `new` when the tip also equals the base tip. A branch that moved off its creation commit and was fast-forwarded into the base is removed.
4. The reflog read goes through the git read path. `--dry-run` reaches the same decision and does not record that read as a write.
5. `zwt rm` still matches the resolved path, a path suffix, or the branch. A worktree prune would keep as `external` can still be removed by `zwt rm`.

## Why

The folder zwt creates is the set of worktrees it may delete. A branch that still points at the commit it was created on is not finished work. Resolving both paths is what makes the two spellings of a temporary directory the same folder, and the slash after the folder is what leaves a sibling such as `<worktrees_dir>/web-extra` outside.

An empty reflog still counts as `new` when the tip equals the base tip, so a repository that has no reflog keeps a fresh `zwt new`. A fast-forward that left a reflog whose oldest hash differs from the tip is still removed.

## Consequences

1. Running prune again removes nothing further while the remaining worktrees are `external`, `new`, or one of the older keep reasons.
2. A missing reflog does not fail prune.
3. The main checkout and a bare worktree stay unlisted.
