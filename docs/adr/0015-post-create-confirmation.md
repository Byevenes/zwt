# ADR 0015: post_create runs only after confirmation or --yes

- Status: accepted
- Date: 2026-12-28
- Issues: #15

## Context

[ADR 0010](0010-bootstrap-copy-files-and-post-create.md) runs each `post_create` command right after `zwt new` creates the worktree. Issue #15 asks for a per-profile bootstrap that is shown and confirmed before it runs, and that never copies secrets.

## Decision

1. `post_create` on `[[profile]]` and `[[project]]` is the bootstrap command list. No new config key is added.
2. When there is at least one command and the run is not `--dry-run`, `zwt new` prints `post_create:` and one indented line per command before running any of them.
3. With `--yes`, the commands run without a question.
4. Without `--yes`, on a terminal with `CI` unset, zwt asks `Run post_create in <worktree>?`. Yes runs the commands. No prints `skipped post_create`, keeps the worktree, and exits 0.
5. Without `--yes` and without a terminal, zwt prints `skipped post_create (pass --yes to run it)`, keeps the worktree, and exits 0.
6. `--dry-run` prints `would run <command>` for each command, asks nothing, and starts nothing, with or without `--yes`.
7. `copy_files` is unchanged. It copies only the paths the config names, and neither stdout nor the action log records file contents.

## Why

A command from config can install packages or run project scripts. Showing it first and asking lets the person stop it. `--yes` keeps scripts and agents able to run it without a terminal.

## Consequences

1. A script that relied on `post_create` running unattended now needs `--yes`. This changes the behaviour from ADR 0010.
2. A skipped `post_create` is not an error. The person can run the command by hand in the worktree.
