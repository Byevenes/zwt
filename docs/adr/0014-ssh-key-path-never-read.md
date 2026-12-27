# ADR 0014: zwt stores an SSH key path and never reads the key file

- Status: accepted
- Date: 2026-12-26
- Issues: #27

## Context

A person with more than one git identity often also has more than one SSH key. `zwt new` writes `user.name` and `user.email` into the worktree ([ADR 0002](0002-identity-config-scope-and-gitdir-match.md)), but git still offers whichever key the agent or `~/.ssh/config` picks. The remote then sees the wrong account.

The key file is a credential. Putting its contents in `zwt.toml`, or opening the file to check that it exists, would make zwt a reader of secrets.

## Decision

1. An identity in `zwt.toml` may set optional `ssh_key` to a path. zwt stores that path. It never opens, stats, reads, or copies the key file.
2. When the identity is applied, `zwt new` writes `core.sshCommand` with `git config --worktree` to `ssh -i <quoted-path> -o IdentitiesOnly=yes`. The path is always POSIX-quoted. `~` is expanded with the same rule as other zwt paths.
3. Identities without `ssh_key` leave git SSH behaviour unchanged. zwt does not set or unset `core.sshCommand` for them.
4. `zwt doctor` and `zwt identity check` compare the effective `core.sshCommand` with the expected command. They follow the main-checkout warning rules in ADR 0003 and ADR 0005.

## Why

1. `core.sshCommand` is how git selects one key for that worktree without changing global SSH config.
2. `--worktree` keeps the write inside the worktree zwt created, same as `user.email`.
3. Quoting is required because git runs `core.sshCommand` through a shell.

## Discarded

- Reading the key file to verify it. A missing file is git's problem at fetch or push time. zwt only stores and passes the path.
- Writing `includeIf` snippets or global git config.
- Putting the key contents in `zwt.toml`.

## Consequences

1. `zwt new` succeeds when the named key path does not exist.
2. `zwt identity list` prints the path as written, never the key bytes.
3. Config check rejects an empty `ssh_key` and a value that looks like a secret token.
