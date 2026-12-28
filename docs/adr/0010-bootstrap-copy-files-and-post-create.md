# ADR 0010: copy_files and post_create on zwt new

- Status: accepted
- Date: 2026-12-15

## Context

`zwt new` creates the worktree and applies identity, then stops. Files that are not in git, such as dotenv files, stay in the main checkout. Nothing in the config runs a command in the new worktree after it exists.

## Decision

1. `copy_files` and `post_create` are optional arrays on `[[profile]]` and `[[project]]`. A present project array replaces the profile array, including an empty array. Absent on both copies nothing and runs nothing. The pick is project, then the deepest profile, the same order as the other keys.
2. A `copy_files` entry is a relative path. `*` and `?` match inside one path segment. The schema rejects an empty string, an absolute path, a leading `~`, a backslash, a `..` segment, `**`, and a pattern that is `.git` or starts with `.git/`.
3. After identity and the scratch exclude, and only when this call created the worktree, zwt copies each matching regular file from the main checkout to the same relative path when that destination is absent. The walk uses directory entry types and `lstat`. It does not follow a symlink, does not enter `.git`, and does not overwrite. A path that `git ls-files` already tracks is treated as present, so a dry run does not plan a copy the checkout would skip. The copy keeps the source mode. Stdout is `copied <relative>`, or `would copy <relative>` on `--dry-run`. The action log and the dry-run plan record `copy <relative>` and never the file bytes.
4. `post_create` is an executable plus arguments separated by whitespace, not a shell line. Each command runs in order with the new worktree as its working directory and the terminal inherited. The first failure stops the rest, leaves the worktree in place, and fails with that command and its exit code. `--dry-run` prints `would run <command>` and does not spawn.
5. `--no-bootstrap` skips the copy and `post_create`. A later `zwt new` for a slug that already exists does neither.

## Why

The new worktree should receive the local files and the setup command already written in config, and it should leave a checked-out file alone.

Rejected: a shell string for `post_create`. zwt already runs an argv for `open_command`, and a shell would let the config file expand the environment.

Rejected: copying through a symlink. The link can name a path outside the checkout.

## Consequences

1. A tracked file is already in the new worktree, so the copy skips it. zwt still does not write tracked files.
2. A failed `post_create` keeps the worktree and any file already copied. The fix text tells the person to run that command in the worktree.
3. `--dry-run` plans the copy and the command. It does not create the worktree, the copied file, or a parent directory.
4. Since [ADR 0015](0015-post-create-confirmation.md), `post_create` runs only after a confirmation or `--yes`.
