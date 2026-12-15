# ADR 0008: A slug may be nested, and the folder is the slug

- Status: accepted
- Date: 2026-12-15

## Context

`zwt new` rejected any slug that contained `/`. A person who wants the worktree at `worktrees/<repo>/feat/login` and the branch `feat/login` (when the prefix is empty) had no way to say that. Putting the branch name into the folder would copy a profile prefix into the path: prefix `feature/` plus slug `feat/login` is the branch `feature/feat/login`, and the folder must stay `feat/login`.

## Decision

1. A slug is one to four segments separated by `/`. Each segment uses the single-segment rule: it starts with a letter, digit, or `_`, then letters, digits, `.`, `_`, or `-`. It does not contain `..`, and it does not end with `.` or `.lock`.
2. A leading or trailing `/`, an empty segment, a `\`, or a fifth segment is rejected before git runs. `zwt new`, `zwt rm`, `zwt open`, and `zwt agent` use that same check.
3. With no `branch_template`, the branch is the prefix plus the slug, slash included. `{slug}` is substituted as that text. The folder is `<worktrees_dir>/<repo>/<slug>`.
4. `zwt rm` matches the resolved path, a path that ends with `/<slug>`, or the branch. On a case-insensitive filesystem the collision name is that same suffix.
5. After a removal, empty directories are deleted from the worktree's parent up through `<worktrees_dir>/<repo>`. The walk stops at the first directory that still has another entry. The parent of the repo folder stays. `--dry-run` plans the same removals while the worktree is still on disk.

## Why

The folder answers "where does this worktree sit". The branch answers "what is it called in git". Those stay separate so a prefix, or a template, can shape the branch without moving the folder.

Rejected: deriving the folder from the branch name. A branch `feature/feat/login` would force the folder to repeat `feature`, which the slug did not ask for.

## Consequences

1. `git worktree add -b feat/login` fails when `refs/heads/feat` already exists. That failure stays `GitCommandFailed`, and its message includes git's stderr. No new error tag.
2. Removing the last nested worktree deletes the empty intermediate folder and then the empty repo folder. The worktrees directory itself stays.
3. A sibling such as `feat/other` keeps `feat/` after `feat/login` is removed.
