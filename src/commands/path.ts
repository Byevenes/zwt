import { Effect, FileSystem, Option } from "effect"
import { InvalidSlug, WorktreeNotFound } from "../errors.ts"
import { isValidSlug, resolveNew } from "../resolve.ts"
import type { NewFlags } from "../resolve.ts"
import { Config } from "../services/Config.ts"
import { Git } from "../services/Git.ts"
import { mainCheckoutOf } from "./worktrees.ts"

const emptyFlags: NewFlags = {
  base: Option.none(),
  prefix: Option.none(),
  email: Option.none(),
  identity: Option.none()
}

export const shellKinds = ["zsh", "bash"] as const
export type ShellKind = (typeof shellKinds)[number]

/**
 * Resolves the worktree `zwt open <slug>` would use and returns its absolute path.
 * Fails with `WorktreeNotFound` when the branch has no worktree or its folder is gone,
 * so a caller never receives an empty or stale path.
 */
export const worktreePathForSlug = (options: {
  readonly slug: string
  readonly cwd: string
  readonly configFile: string
}) =>
  Effect.gen(function*() {
    const { configFile, cwd, slug } = options
    if (!isValidSlug(slug)) {return yield* new InvalidSlug({ slug })}
    const loaded = yield* (yield* Config).load(configFile)
    const git = yield* Git
    const here = yield* git.repoRoot(cwd)
    const repoRoot = yield* mainCheckoutOf(git, here).pipe(Effect.orElseSucceed(() => here))
    const plan = resolveNew({ config: loaded, repoRoot, slug, home: process.env.HOME ?? "~", flags: emptyFlags })
    const existing = yield* git.worktreeForBranch(plan.branch, repoRoot)
    if (Option.isNone(existing)) {return yield* new WorktreeNotFound({ branch: plan.branch, repo: repoRoot, slug })}
    const fs = yield* FileSystem.FileSystem
    const present = yield* fs.exists(existing.value).pipe(Effect.orElseSucceed(() => false))
    if (!present) {return yield* new WorktreeNotFound({ branch: plan.branch, repo: repoRoot, slug })}
    return existing.value
  })

const wrapper = [
  "zwt() {",
  "  if [ \"$#\" -gt 0 ] && [ \"$1\" = \"cd\" ]; then",
  "    shift",
  "    local zwt_target zwt_status",
  "    zwt_target=\"$(command zwt path \"$@\")\"",
  "    zwt_status=$?",
  "    if [ \"$zwt_status\" -ne 0 ]; then",
  "      return \"$zwt_status\"",
  "    fi",
  "    if [ -z \"$zwt_target\" ] || [ ! -d \"$zwt_target\" ]; then",
  String.raw`      printf 'zwt cd: no worktree path for %s\n' "$*" >&2`,
  "      return 1",
  "    fi",
  "    cd -- \"$zwt_target\" || return",
  "  else",
  "    command zwt \"$@\"",
  "  fi",
  "}"
]

/**
 * Shell function that adds `zwt cd <slug>` on top of the `zwt` binary.
 * A child process cannot change the parent shell directory, so the function
 * intercepts `cd`, asks `zwt path` for the folder and runs `cd` itself.
 * The same POSIX body works in zsh and bash.
 */
export const renderShellInit = (shell: ShellKind): string =>
  [
    `# zwt shell integration for ${shell}. Load it with: eval "$(zwt shell-init ${shell})"`,
    "# Adds: zwt cd <slug>  (changes the current shell directory to that worktree)",
    ...wrapper,
    ""
  ].join("\n")

export const cdNeedsShellFunction = [
  "zwt cd runs inside your shell, not in the zwt binary",
  "fix: load the shell function once, for example add this to ~/.zshrc or ~/.bashrc:",
  "  eval \"$(zwt shell-init zsh)\"    # or: eval \"$(zwt shell-init bash)\""
].join("\n")
