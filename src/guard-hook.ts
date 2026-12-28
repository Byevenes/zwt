import { resolve as resolvePath } from "node:path"
import preCommitScript from "../hooks/pre-commit.sh" with { type: "text" }
import prePushScript from "../hooks/pre-push.sh" with { type: "text" }
import { canonicalPath, expandHome } from "./resolve.ts"
import type { GuardHookName } from "./resolve.ts"
import { posixQuote } from "./ssh-command.ts"

export const guardMarker = "# zwt-guard"
export const legacyIdentityGuardMarker = "# zwt-identity-guard"
export const guardBypassEnv = "ZWT_GUARD_BYPASS"
export const chainedHookSuffix = ".zwt-chained"

export type HookSlot =
  | { readonly _tag: "Absent" }
  | { readonly _tag: "Managed" }
  | { readonly _tag: "Foreign" }

const trimSlash = (path: string) => path.replace(/\/+$/, "")

export const classifyHook = (contents: string | undefined): HookSlot => {
  if (contents === undefined) {return { _tag: "Absent" }}
  if (contents.includes(guardMarker) || contents.includes(legacyIdentityGuardMarker)) {
    return { _tag: "Managed" }
  }
  return { _tag: "Foreign" }
}

/** Exact shipped POSIX shell script for `name`. Installed hooks stay byte-identical to this text. */
export const guardHookScript = (name: GuardHookName): string =>
  name === "pre-commit" ? preCommitScript : prePushScript

export const chainedHookPath = (hookPath: string): string => `${hookPath}${chainedHookSuffix}`

const isWithin = (child: string, parent: string): boolean =>
  child === parent || child.startsWith(`${parent}/`)

/**
 * True when `core.hooksPath` points inside the repo working tree and outside the git common dir
 * (for example `.husky` or `.githooks`). Writing there would dirty tracked files.
 */
export const isTrackedHooksPath = (options: {
  readonly hooksPath: string
  readonly repoRoot: string
  readonly commonDir: string
  readonly home: string
}): boolean => {
  const expanded = expandHome(options.hooksPath, options.home)
  const resolved = canonicalPath(trimSlash(expanded.startsWith("/") ? expanded : resolvePath(options.repoRoot, expanded)))
  const root = canonicalPath(trimSlash(options.repoRoot))
  const gitDir = canonicalPath(trimSlash(options.commonDir))
  return isWithin(resolved, root) && !isWithin(resolved, gitDir)
}

/** Manual POSIX snippet printed when `core.hooksPath` points at a tracked folder such as `.husky`. */
export const manualHookSnippet = (options: {
  readonly hooksPath: string
  readonly hooks: ReadonlyArray<GuardHookName>
  readonly email: string
  readonly baseBranch: string
  readonly expectedRemote: string | undefined
}): string => {
  const lines: Array<string> = [
    `core.hooksPath is set to ${options.hooksPath} (inside this repository); zwt wrote nothing.`,
    "Add the local config and paste the snippet below into your existing hook(s):",
    "",
    `git config --local zwt.guard.expectedEmail ${posixQuote(options.email)}`
  ]
  if (options.hooks.includes("pre-push")) {
    lines.push(`git config --local zwt.guard.baseBranch ${posixQuote(options.baseBranch)}`)
    if (options.expectedRemote !== undefined) {
      lines.push(`git config --local zwt.guard.expectedRemote ${posixQuote(options.expectedRemote)}`)
    }
  }
  for (const hook of options.hooks) {
    lines.push(
      "",
      `--- ${trimSlash(options.hooksPath)}/${hook} ---`,
      guardHookScript(hook).trimEnd()
    )
  }
  lines.push(
    "",
    `Bypass once with: ${guardBypassEnv}=1 git commit ... / ${guardBypassEnv}=1 git push ...`
  )
  return lines.join("\n")
}
