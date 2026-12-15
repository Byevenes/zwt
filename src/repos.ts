import { readdirSync, realpathSync, statSync } from "node:fs"
import { Effect } from "effect"
import { canonicalPath, expandHome, profileRoot } from "./resolve.ts"
import type { ZwtConfig } from "./services/Config.ts"
import { Git } from "./services/Git.ts"

const trimSlash = (path: string) => path.replace(/\/+$/, "")

export const defaultDiscoverDepth = 4

/**
 * Main checkouts under `root`, at most `depth` folder levels below it, sorted by path.
 * A folder with a `.git` directory is a repo and is not entered. A `.git` file marks a linked worktree and is skipped.
 * Hidden folders and `node_modules` are not entered, and a folder reached twice through a symlink is walked once.
 * Read-only: no git process runs here.
 */
const kindOf = (path: string): "dir" | "file" | undefined => {
  try {
    return statSync(path).isDirectory() ? "dir" : "file"
  } catch {
    return undefined
  }
}

const realOf = (path: string): string | undefined => {
  try {
    return realpathSync.native(path)
  } catch {
    return undefined
  }
}

const entriesOf = (path: string): ReadonlyArray<string> => {
  try {
    return [...readdirSync(path)].sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

export const discoverRepos = (root: string, depth: number): Effect.Effect<ReadonlyArray<string>> =>
  Effect.sync(() => {
    const found: Array<string> = []
    const visited = new Set<string>()
    const walk = (dir: string, level: number): void => {
      const real = realOf(dir)
      if (real === undefined || visited.has(real)) {return}
      visited.add(real)
      const marker = kindOf(`${dir}/.git`)
      if (marker !== undefined) {
        if (marker === "dir") {found.push(dir)}
        return
      }
      if (level >= depth) {return}
      for (const name of entriesOf(dir)) {
        if (name.startsWith(".") || name === "node_modules") {continue}
        const child = `${dir}/${name}`
        if (kindOf(child) === "dir") {walk(child, level + 1)}
      }
    }
    walk(trimSlash(root), 0)
    return found
  })

export type ConfiguredRepo =
  | { readonly _tag: "Present"; readonly repo: string }
  | { readonly _tag: "Absent"; readonly path: string }

/**
 * Same roots as `zwt doctor --all`.
 * A `[[project]]` path is always a row: its git toplevel, or `Absent` when it is not a repository.
 * A profile match root is a row only when `rev-parse --show-toplevel` is that path itself.
 */
export const configuredRepos = (config: ZwtConfig, home: string) =>
  Effect.gen(function*() {
    const git = yield* Git
    const seen = new Set<string>()
    const repos: Array<ConfiguredRepo> = []
    const remember = (path: string) => {
      const key = canonicalPath(path)
      if (seen.has(key)) {return false}
      seen.add(key)
      return true
    }

    for (const project of config.project ?? []) {
      const path = trimSlash(expandHome(project.path, home))
      const located = yield* git.repoRoot(path).pipe(
        Effect.map((root) => trimSlash(root)),
        Effect.catchIf((error) => error.exitCode === 128 || (error.exitCode === -1 && kindOf(path) === undefined), () => Effect.succeed(undefined))
      )
      if (located === undefined) {
        if (remember(path)) {repos.push({ _tag: "Absent", path })}
        continue
      }
      if (!remember(located)) {continue}
      repos.push({ _tag: "Present", repo: located })
    }

    for (const profile of config.profile ?? []) {
      const root = profileRoot(profile.match, home)
      if (!seen.has(canonicalPath(root))) {
        const toplevel = yield* git.repoRoot(root).pipe(
          Effect.map((found) => trimSlash(found)),
          Effect.catchIf((error) => error.exitCode === 128, () => Effect.succeed(undefined))
        )
        if (toplevel !== undefined && canonicalPath(toplevel) === canonicalPath(root) && remember(root)) {
          repos.push({ _tag: "Present", repo: root })
        }
      }
      if (profile.discover !== true) {continue}
      for (const found of yield* discoverRepos(root, profile.discover_depth ?? defaultDiscoverDepth)) {
        if (remember(found)) {repos.push({ _tag: "Present", repo: found })}
      }
    }

    return repos
  })
