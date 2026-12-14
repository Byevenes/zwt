# ADR 0005: A main-checkout email from outside the repo is a warning

- Status: accepted
- Date: 2026-12-14
- Issues: #51
- Extends: [ADR 0003](0003-main-checkout-identity-warns.md)

## Context

zwt writes identity only into the worktrees it creates ([ADR 0002](0002-identity-config-scope-and-gitdir-match.md)). ADR 0003 made an unset email in the main checkout a warning, but kept "a different email anywhere" a failure. On a machine whose global `user.email` is another identity, every main checkout of a personal repo therefore failed in `zwt doctor` and `zwt identity check`, and `zwt doctor --all` could never pass. The real run of #51 on macOS hit this on the first `doctor --all`.

## Decision

1. In the main checkout, an email that differs from the expected one and that git reads from outside the repo (the global config, the XDG config, or an included file) is a `warn` in `zwt doctor` and a `note:` with exit 0 in `zwt identity check`. The text names the effective email, the file it came from, the expected email, and the two ways out: commit from a zwt worktree, or add an `includeIf`.
2. An email set in the repo's own config (`.git/config` or `.git/config.worktree`) that differs still fails. So does any wrong or unset email inside a linked worktree, and an unresolved identity.
3. zwt still writes nothing in the main checkout.

## Why

1. The main checkout is not a folder zwt configures. Failing there reports the user's global setup, which zwt has decided not to change, as if it were a zwt fault.
2. The risk does not go away, so it stays visible: the warning says which email a commit in the main checkout would use.
3. A different email written into the repo's own config is a choice somebody made for this repo, and it contradicts `zwt.toml`; that stays a failure, as ADR 0003 intended.
4. Rejected: writing the expected email into the main checkout. ADR 0003 already rejected it for the same reasons.

## Consequences

1. `doctor --all` on a machine with a different global email exits 0 with `warn` rows for main checkouts.
2. Where the email comes from is read from `git config --show-origin` and compared with the repo's common git dir after resolving symlinks. If git cannot say, the difference keeps failing.
