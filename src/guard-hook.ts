import { posixQuote } from "./ssh-command.ts"

export const identityGuardMarker = "# zwt-identity-guard"

export type PreCommitSlot =
  | { readonly _tag: "Absent" }
  | { readonly _tag: "Managed" }
  | { readonly _tag: "Foreign" }

export const classifyPreCommit = (contents: string | undefined): PreCommitSlot => {
  if (contents === undefined) {return { _tag: "Absent" }}
  return contents.includes(identityGuardMarker) ? { _tag: "Managed" } : { _tag: "Foreign" }
}

/** POSIX pre-commit hook. The expected email is baked in at install time. */
export const identityGuardHook = (email: string): string =>
  [
    "#!/bin/sh",
    "set -eu",
    identityGuardMarker,
    `expected=${posixQuote(email)}`,
    "ident=$(git var GIT_AUTHOR_IDENT)",
    "actual=${ident#*<}",
    "actual=${actual%%>*}",
    "if [ \"$actual\" != \"$expected\" ]; then",
    "  printf '%s\\n' \"author email ${actual} does not match expected ${expected}\" >&2",
    "  printf '%s\\n' \"fix: git config user.email ${expected}, commit with that email, or re-run zwt guard install after changing zwt.toml\" >&2",
    "  exit 1",
    "fi",
    "exit 0",
    ""
  ].join("\n")
