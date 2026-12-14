# ADR 0003: An unset email in the main checkout is a warning

- Status: accepted, extended by [ADR 0005](0005-main-checkout-inherited-email-warns.md) (an email the main checkout takes from outside the repo)
- Date: 2026-12-12
- Issues: #51

## Context

`zwt new` writes `user.name` and `user.email` with `git config --worktree` inside the worktree it creates ([ADR 0002](0002-identity-config-scope-and-gitdir-match.md)). It never writes global git config and it does not write `includeIf`. The main checkout of a repo that matches a profile therefore has no email unless the user added an `includeIf` by hand.

Before this decision `zwt doctor`, `zwt doctor --all` and `zwt identity check` failed in that main checkout (exit 1, effective email unset). The first real run in a clean environment (#51) hit this on the first command.

## Decision

1. In the main checkout, an unset email is a `warn` in `zwt doctor` (exit 0, no `fix` line) and a `note:` line with exit 0 in `zwt identity check`. The text names the expected email and the `includeIf` hint.
2. Everything else stays a failure: a different email anywhere, an unset email inside a linked worktree (`zwt new` should have set it), and an unresolved identity.
3. zwt still writes nothing in the main checkout.

## Why

1. Writing the email into the main checkout was rejected. It would make `zwt new`, a command about one worktree, change a checkout the user did not name, and ADR 0002 keeps identity writes inside the worktree it creates. The repo already says that `includeIf` is the user's to add.
2. Making the check pass silently was rejected. An unset email can mean a wrong commit author later, so it stays visible as a warning with the fix named.
3. The guard that matters keeps its teeth. A wrong email, which is how a commit gets the wrong author, still fails. An unset email is the state of every main checkout before the user adds an `includeIf`; failing there made the first run of `doctor --all` noisy without telling the user anything new.
4. A linked worktree with no email is a real fault, because `zwt new` sets it, so that case keeps failing.

## Consequences

1. `doctor --all` on a fresh machine exits 0 with `warn` rows for main checkouts that have no `includeIf` yet.
2. If git cannot say whether the folder is the main checkout, the check keeps failing, as before.
3. Detection uses `git rev-parse --git-common-dir`: the folder is the main checkout when it is the parent of that `.git`. A bare repo is never the main checkout here.
