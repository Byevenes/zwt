import { readFileSync } from "node:fs"

const prefix = "ref: refs/remotes/origin/"

/**
 * The branch `origin/HEAD` points at in a main checkout, read from the repo's own files: no git process runs.
 * `undefined` when the repo has no `origin/HEAD` (never set, or a linked worktree whose `.git` is a file).
 */
export const originDefaultBranch = (repo: string): string | undefined => {
  try {
    const text = readFileSync(`${repo}/.git/refs/remotes/origin/HEAD`, "utf8").trim()
    return text.startsWith(prefix) && text.length > prefix.length ? text.slice(prefix.length) : undefined
  } catch {
    return undefined
  }
}
