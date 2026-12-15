# ADR 0007: `worktrees_dir` can live on a project or a profile, and a relative value stays inside that profile

- Status: accepted
- Date: 2026-12-15

## Context

One global `worktrees_dir` is joined under each repo's parent. `../worktrees` is the right folder for a repo at `cliente-a/solution/repos/web`: the worktree lands at `cliente-a/solution/worktrees/web/<slug>`. The same value, for a repo that sits at `cliente-a/app-backend`, climbs out of `cliente-a`.

A person who keeps several repos under one client folder needs each repo to choose a worktree directory, and needs a relative `..` to stop at the folder that profile already owns.

## Decision

1. `worktrees_dir` is optional on `[[project]]` and on `[[profile]]`. It means the same thing as the global key.
2. The value is the project key, then the deepest matching profile's key, then the global key, then `worktrees`. A broader profile does not fill a missing key. This is the same rule as `branch_prefix` and `open_command`.
3. `resolveWorktreePath` is the only function that turns config, repo root, home, and slug into a path.
4. After `~` expansion, a value that starts with `/` is the worktree root, with trailing slashes removed. It is not clamped.
5. With no matching profile, a relative value is still joined as text under the repo parent. `..` stays in the string.
6. With a matching profile, a relative value is walked from the repo parent. Empty segments and `.` are skipped. A `..` that would leave the deepest matching profile's root is dropped. The comparison uses `canonicalPath`, the same helper profile matching uses. The walk does not call git.

## Why

The profile root is already the boundary the user drew. Clamping `..` to that root keeps `../worktrees` inside the client folder for both a nested repo and a repo at the root of the profile, without a second path builder.

Rejected: inheriting `worktrees_dir` from a broader profile when the deepest one omits it. A deeper profile that sets no directory is asking for the global key, the same way a missing `open_command` is not filled in from outside.

Rejected: resolving `..` when no profile matches. Repos outside every profile would move. The old string join stays for them.

## Consequences

1. `zwt new`, `zwt rm`, `zwt prune`, `zwt open`, and `zwt agent` already call `resolveWorktreePath` or `resolveNew`. They use the new folder with no new flag.
2. An absolute path or a `~/` path can sit outside the profile. That is intentional.
3. The worktrees directory above `<repo>` is not removed by this rule. Removal of empty folders is a separate decision.
