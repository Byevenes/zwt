# ADR 0011: A profile can discover the repos below its root

- Status: accepted
- Date: 2026-12-15

## Context

`zwt doctor --all`, `zwt status --all` and `zwt sync` visit every `[[project]]` path and each `[[profile]]` match root that is itself a git toplevel. A profile such as `match = "~/work/acme/**"` usually holds many repos in nested folders (`acme/backends/repos/web-api`, `acme/tools`), and each one had to be listed as `[[project]]` before those commands saw it.

## Decision

1. `[[profile]]` takes `discover = true` (default `false`) and `discover_depth` (a whole number from 1 to 8, default 4).
2. With `discover = true`, the repo list also walks the profile root up to `discover_depth` folder levels. A folder with a `.git` directory is a main checkout: it is added and not entered. A folder with a `.git` file is a linked worktree and is skipped. Hidden folders and `node_modules` are not entered. A folder reached a second time through a symlink is walked once.
3. Discovered repos come after the `[[project]]` rows, sorted by path, and a repo already listed by a project or another profile appears once.
4. The walk reads the filesystem only. It runs no git process and writes nothing, so `--dry-run` changes nothing about it.

## Why

The registry stays in `zwt.toml`, and no other tool's config is read. An opt-in key keeps every existing config visiting the same repos as before. The depth limit keeps a large home folder cheap to walk, and the `.git` directory test is enough to tell a main checkout from the worktrees zwt creates beside it.

## Consequences

1. A repo deeper than `discover_depth` still needs a `[[project]]` entry or a larger depth.
2. `[[project]]` keeps its role for per-repo keys (`base_branch`, `identity`, `worktrees_dir`, bootstrap keys). Discovery does not write project entries. A command that imports or edits project entries is left for later.
