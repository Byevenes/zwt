import { resolve as resolvePath } from "node:path"
import { Effect, FileSystem, Option } from "effect"
import { IdentityUnresolved, InvalidDepth, NotARepository, UnknownIdentity } from "../errors.ts"
import { configuredRepos, defaultDiscoverDepth, discoverRepos } from "../repos.ts"
import { canonicalPath, expandHome, resolveBase, resolveIdentityKey, resolveWorktreePath } from "../resolve.ts"
import { Config, parseConfig, removeProjectToml } from "../services/Config.ts"
import type { ZwtConfig } from "../services/Config.ts"
import { Git } from "../services/Git.ts"
import { mainCheckoutOf } from "./worktrees.ts"

const trimSlash = (path: string) => path.replace(/\/+$/, "")

const dirname = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), 1))

const noIdentityFlag = { identity: Option.none<string>() }

export const minDepth = 1
export const maxDepth = 8

export type ProjectSource = "project" | "profile" | "none"

export interface ProjectRow {
  readonly path: string
  readonly present: boolean
  readonly base: string
  readonly identity: string | undefined
  readonly source: ProjectSource
}

const isListed = (config: ZwtConfig, repo: string, home: string) =>
  (config.project ?? []).some((entry) => canonicalPath(trimSlash(expandHome(entry.path, home))) === canonicalPath(repo))

const describeRepo = (config: ZwtConfig, repo: string, home: string): ProjectRow => {
  const identity = resolveIdentityKey({ config, repoRoot: repo, home, flags: noIdentityFlag })
  const source: ProjectSource = isListed(config, repo, home) ? "project" : identity === undefined ? "none" : "profile"
  return { path: repo, present: true, base: resolveBase({ config, repoRoot: repo, home }), identity, source }
}

const normalizeFolder = (path: string, cwd: string, home: string) => trimSlash(resolvePath(cwd, expandHome(path, home)))

const startOf = (path: Option.Option<string>, cwd: string, home: string) =>
  Option.match(path, { onNone: () => cwd, onSome: (value) => normalizeFolder(value, cwd, home) })

/** The main checkout that owns the folder, or a NotARepository error that names the config file. */
const mainCheckout = (start: string, file: string) =>
  Effect.gen(function*() {
    const git = yield* Git
    const top = yield* git.repoRoot(start).pipe(
      Effect.catchIf((error) => error.exitCode === 128, () => new NotARepository({ path: start, file }))
    )
    return yield* mainCheckoutOf(git, trimSlash(top))
  })

export const renderProjectRows = (rows: ReadonlyArray<ProjectRow>, output: "text" | "json"): string => {
  if (output === "json") {
    return JSON.stringify(
      {
        version: 1,
        projects: rows.map((row) => ({
          path: row.path,
          present: row.present,
          base: row.present ? row.base : null,
          identity: row.identity ?? null,
          source: row.source
        }))
      },
      null,
      2
    )
  }
  const lines = rows.map((row) =>
    `${row.path} | ${row.base} | ${row.identity ?? "-"} | ${row.source}${row.present ? "" : " (not a repository)"}`
  )
  return ["path | base | identity | source", ...lines].join("\n")
}

export const listProjects = (options: { readonly home: string; readonly configFile: string }) =>
  Effect.gen(function*() {
    const config = yield* (yield* Config).load(options.configFile)
    const rows: Array<ProjectRow> = []
    for (const found of yield* configuredRepos(config, options.home)) {
      if (found._tag === "Absent") {
        rows.push({ path: found.path, present: false, base: "-", identity: listedEntry(config, found.path, options.home)?.identity, source: "project" })
        continue
      }
      rows.push(describeRepo(config, found.repo, options.home))
    }
    return rows
  })

export const showProject = (options: {
  readonly path: Option.Option<string>
  readonly cwd: string
  readonly home: string
  readonly configFile: string
  readonly output: "text" | "json"
}) =>
  Effect.gen(function*() {
    const { configFile, home } = options
    const config = yield* (yield* Config).load(configFile)
    const repo = yield* mainCheckout(startOf(options.path, options.cwd, home), configFile)
    const row = describeRepo(config, repo, home)
    const worktrees = dirname(resolveWorktreePath({ config, repoRoot: repo, home, slug: "_" }))
    if (options.output === "json") {
      return JSON.stringify(
        { version: 1, path: row.path, base: row.base, identity: row.identity ?? null, source: row.source, worktrees },
        null,
        2
      )
    }
    return [
      `path: ${row.path}`,
      `base: ${row.base}`,
      `identity: ${row.identity ?? "-"} (${row.source})`,
      `worktrees: ${worktrees}`
    ].join("\n")
  })

export type AddResult =
  | { readonly _tag: "Added"; readonly path: string; readonly identity: string }
  | { readonly _tag: "Updated"; readonly path: string; readonly identity: string; readonly previous: string | undefined }
  | { readonly _tag: "Unchanged"; readonly path: string; readonly identity: string }

const chooseIdentity = (config: ZwtConfig, repo: string, home: string, file: string, flag: Option.Option<string>) =>
  Effect.gen(function*() {
    if (Option.isSome(flag)) {
      if (config.identity[flag.value] === undefined) {return yield* new UnknownIdentity({ name: flag.value, file })}
      return flag.value
    }
    const key = resolveIdentityKey({ config, repoRoot: repo, home, flags: noIdentityFlag })
    if (key === undefined) {return yield* new IdentityUnresolved({ repo, file, reason: "non-interactive" })}
    return key
  })

const listedEntry = (config: ZwtConfig, repo: string, home: string) =>
  (config.project ?? []).find((entry) => canonicalPath(trimSlash(expandHome(entry.path, home))) === canonicalPath(repo))

/** Writes one [[project]] entry through Config.upsertProject, so it is a no-op when the entry is already there. */
export const addProject = (options: {
  readonly path: Option.Option<string>
  readonly identity: Option.Option<string>
  readonly cwd: string
  readonly home: string
  readonly configFile: string
}) =>
  Effect.gen(function*() {
    const { configFile, home } = options
    const service = yield* Config
    const config = yield* service.load(configFile)
    const repo = yield* mainCheckout(startOf(options.path, options.cwd, home), configFile)
    const identity = yield* chooseIdentity(config, repo, home, configFile, options.identity)
    const existing = listedEntry(config, repo, home)
    if (existing !== undefined && existing.identity === identity) {
      return { _tag: "Unchanged", path: repo, identity } satisfies AddResult
    }
    yield* service.upsertProject(configFile, { path: repo, identity, home })
    return existing === undefined
      ? { _tag: "Added", path: repo, identity } satisfies AddResult
      : { _tag: "Updated", path: repo, identity, previous: existing.identity } satisfies AddResult
  })

export type RemoveResult = { readonly _tag: "Removed"; readonly path: string } | { readonly _tag: "Absent"; readonly path: string }

/** Removes only the [[project]] block whose path is this repo. Profiles, identities and other projects stay as written. */
export const removeProject = (options: {
  readonly path: Option.Option<string>
  readonly cwd: string
  readonly home: string
  readonly configFile: string
}) =>
  Effect.gen(function*() {
    const { configFile, home } = options
    yield* (yield* Config).load(configFile)
    const git = yield* Git
    const start = startOf(options.path, options.cwd, home)
    const located = yield* git.repoRoot(start).pipe(
      Effect.catchIf((error) => error.exitCode === 128 && Option.isSome(options.path), () => Effect.succeed(start))
    )
    const target = trimSlash(located)
    const fs = yield* FileSystem.FileSystem
    const source = yield* fs.readFileString(configFile).pipe(Effect.orDie)
    const next = removeProjectToml(source, target, home)
    if (next === undefined) {return { _tag: "Absent", path: target } satisfies RemoveResult}
    yield* parseConfig(configFile, next)
    yield* fs.writeFileString(configFile, next).pipe(Effect.orDie)
    return { _tag: "Removed", path: target } satisfies RemoveResult
  })

export interface ImportResult {
  readonly added: ReadonlyArray<{ readonly path: string; readonly identity: string }>
  readonly known: number
  readonly skipped: ReadonlyArray<string>
}

/** Adds a [[project]] for every main checkout under the folder that is not listed yet. A repo with no identity is skipped and named. */
export const importProjects = (options: {
  readonly folder: string
  readonly identity: Option.Option<string>
  readonly depth: Option.Option<number>
  readonly cwd: string
  readonly home: string
  readonly configFile: string
}) =>
  Effect.gen(function*() {
    const { configFile, home } = options
    const depth = Option.getOrElse(options.depth, () => defaultDiscoverDepth)
    if (!Number.isInteger(depth) || depth < minDepth || depth > maxDepth) {return yield* new InvalidDepth({ value: depth })}
    const service = yield* Config
    const config = yield* service.load(configFile)
    if (Option.isSome(options.identity) && config.identity[options.identity.value] === undefined) {
      return yield* new UnknownIdentity({ name: options.identity.value, file: configFile })
    }
    const folder = normalizeFolder(options.folder, options.cwd, home)
    const added: Array<{ path: string; identity: string }> = []
    const skipped: Array<string> = []
    let known = 0
    for (const repo of yield* discoverRepos(folder, depth)) {
      if (isListed(config, repo, home)) {
        known++
        continue
      }
      const identity = Option.isSome(options.identity)
        ? options.identity.value
        : resolveIdentityKey({ config, repoRoot: repo, home, flags: noIdentityFlag })
      if (identity === undefined) {
        skipped.push(repo)
        continue
      }
      added.push({ path: repo, identity })
    }
    if (added.length > 0) {
      yield* service.upsertProject(configFile, added.map((entry) => ({ path: entry.path, identity: entry.identity, home })))
    }
    return { added, known, skipped } satisfies ImportResult
  })

export const renderImport = (result: ImportResult, folder: string, dry: boolean): string => {
  const verb = dry ? "would add" : "added"
  const lines = [
    ...result.added.map((entry) => `${verb} ${entry.path} (identity ${entry.identity})`),
    ...result.skipped.map((path) => `skipped ${path}: no identity; pass --identity or add a [[profile]]`)
  ]
  if (result.added.length === 0 && result.skipped.length === 0) {
    lines.push(result.known === 0 ? `no repositories under ${folder}` : `nothing new under ${folder}: ${result.known} already listed`)
  }
  return lines.join("\n")
}

export const renderAdd = (result: AddResult, dry: boolean): string => {
  switch (result._tag) {
    case "Added":
      return `${dry ? "would add" : "added"} ${result.path} (identity ${result.identity})`
    case "Updated":
      return `${dry ? "would update" : "updated"} ${result.path} (identity ${result.previous ?? "-"} to ${result.identity})`
    case "Unchanged":
      return `exists ${result.path} (identity ${result.identity})`
    default: {
      const unreachable: never = result
      return unreachable
    }
  }
}

export const renderRemove = (result: RemoveResult, dry: boolean): string =>
  result._tag === "Removed" ? `${dry ? "would remove" : "removed"} ${result.path}` : `absent ${result.path}`
