# ADR 0006: `zwt init` imports includeIf identities only on request

- Status: accepted
- Date: 2026-12-14
- Issues: #51

## Context

`zwt init` imported every `includeIf "gitdir:..."` identity from the global git config, and wrote the personal starter only when there was none. Without a terminal it did so with no question at all. On a real machine those includeIf entries usually belong to other folders and other identities (an employer, a client), so the first `zwt.toml` for a personal setup was full of profiles for folders the user did not want zwt to manage. The real run of #51 found this; the personal repo needed its own profile written by hand.

## Decision

1. By default `zwt init` writes the personal starter. It reports how many includeIf identities it found and did not import.
2. `--import-includeif` imports them, as before.
3. In a terminal, when includeIf identities exist and the flag is absent, `init` asks one question with three choices: import them (listing their folders), personal starter only, or cancel.
4. Only one question is asked per run: an answered overwrite question, or the three-way choice, is not followed by another confirmation.
5. `--dry-run init` prints the file it would write.

## Why

1. Importing identities is a decision about other folders. It should be explicit, and visible when it is skipped.
2. Rejected: keeping the silent import for non-interactive runs. A script that runs `zwt init` would copy unrelated identities with no trace.

## Consequences

1. Anyone who relied on the old non-interactive import adds `--import-includeif`.
2. The import itself (keys, collisions, `gitdir` to `match`) is unchanged; see ADR 0002.
