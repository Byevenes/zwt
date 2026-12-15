import { Console, Effect, FileSystem, Option } from "effect"
import {
  AmbiguousWorktree,
  BranchNotFound,
  CaseCollision,
  InvalidSlug,
  MainWorktree,
  PruneNeedsMerged,
  WorktreeCurrent,
  WorktreeDirty,
  WorktreeLocked,
  WorktreeMissing,
  WorktreeUnmerged
} from "../errors.ts"
import { configuredRepos } from "../repos.ts"
import { originDefaultBranch } from "../default-branch.ts"
import {
  canonicalPath,
  caseVariant,
  isValidSlug,
  resolveBase,
  resolveBaseSource,
  resolvePrefix,
  resolveWorktreePath
} from "../resolve.ts"
import { Config } from "../services/Config.ts"
import { Git } from "../services/Git.ts"
import type { GitShape, WorktreeEntry, WorktreeHead } from "../services/Git.ts"

const trimSlash = (path: string) => path.replace(/\/+$/, "")

const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1)

const dirname = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), 1))

const isInside = (path: string, root: string) => path === root || path.startsWith(`${root}/`)

/** Strictly under `root`. Equality is outside, and a sibling such as `root-extra` is outside. */
const isStrictlyInside = (path: string, root: string) => path.startsWith(`${root}/`)

const managedFolder = (options: {
  readonly config: Parameters<typeof resolveWorktreePath>[0]["config"]
  readonly repo: string
  readonly home: string
}) => dirname(resolveWorktreePath({ config: options.config, repoRoot: options.repo, home: options.home, slug: "_" }))

const pathSuffix = (path: string, segments: number): string => {
  const parts = trimSlash(path).split("/").filter((part) => part.length > 0)
  return parts.slice(-segments).join("/")
}

/**
 * After a worktree is removed, delete empty folders from its parent up through `<worktrees_dir>/<repo>`.
 * Stop at the first folder that still holds something else. Never delete the parent of that repo folder.
 * When the removal was only planned, the worktree is still on disk: that name is not counted, and each removal is only planned too.
 */
const dropEmptyRepoFolder = (options: {
  readonly config: Parameters<typeof resolveWorktreePath>[0]["config"]
  readonly repo: string
  readonly home: string
  readonly removed: string
}) =>
  Effect.gen(function*() {
    const { config, home, removed, repo } = options
    const repoFolder = managedFolder({ config, repo, home })
    const removedPath = trimSlash(removed)
    const folderCanon = canonicalPath(repoFolder)
    const removedCanon = canonicalPath(removedPath)
    if (removedCanon === folderCanon || !isInside(removedCanon, folderCanon)) {return}
    const fs = yield* FileSystem.FileSystem
    let childPath = removedPath
    let dir = dirname(childPath)
    while (isInside(canonicalPath(dir), folderCanon)) {
      const stillThere = yield* fs.exists(childPath)
      const entries = yield* fs.readDirectory(dir)
      const childName = basename(childPath)
      const occupied = stillThere ? entries.some((name) => name !== childName) : entries.length > 0
      if (occupied) {return}
      if (stillThere) {yield* fs.remove(dir)}
      else {yield* fs.remove(dir, { recursive: true })}
      if (canonicalPath(dir) === folderCanon) {return}
      childPath = dir
      dir = dirname(dir)
    }
  }).pipe(Effect.ignore)

/** Parent of `<repo>/.git`. A bare repo's common dir has no `/.git` suffix. */
export const mainWorktreePath = (commonDir: string): string | undefined => {
  const dir = commonDir.replace(/\/+$/, "")
  if (!dir.endsWith("/.git")) {return undefined}
  const parent = dir.slice(0, -"/.git".length)
  return parent.length === 0 ? "/" : parent
}

/** The main checkout that owns `here`, which may be a linked worktree. Falls back to `here` for a bare repo. */
export const mainCheckoutOf = (git: GitShape, here: string) =>
  git.commonDir(here).pipe(Effect.map((commonDir) => mainWorktreePath(commonDir) ?? here))

/** True when `here` is the main checkout, not a linked worktree. A git failure counts as no. */
export const isMainCheckout = (git: GitShape, here: string) =>
  mainCheckoutOf(git, here).pipe(
    Effect.map((main) => main === here),
    Effect.orElseSucceed(() => false)
  )

/**
 * True when the repo lives on a filesystem that ignores letter case: `HEAD` is also reachable as `head`.
 * A git or filesystem failure counts as no.
 */
export const caseInsensitiveRepo = (git: GitShape, repo: string) =>
  Effect.gen(function*() {
    const dir = trimSlash(yield* git.commonDir(repo))
    const fs = yield* FileSystem.FileSystem
    return (yield* fs.exists(`${dir}/HEAD`)) && (yield* fs.exists(`${dir}/head`))
  }).pipe(Effect.orElseSucceed(() => false))

/**
 * Folder whose profile applies to `here`. A linked worktree takes the profile of the main checkout
 * that owns it, so one profile per repo also covers the worktrees zwt creates beside it (docs/adr/0004).
 * `here` itself is kept when git cannot say, or when only `here` resolves.
 */
export const profileOwner = (git: GitShape, here: string, resolvesAt: (root: string) => boolean) =>
  mainCheckoutOf(git, here).pipe(
    Effect.orElseSucceed(() => here),
    Effect.map((main) => main === here || resolvesAt(main) || !resolvesAt(here) ? main : here)
  )

export interface WorktreeRow {
  readonly path: string
  readonly branch: string
  readonly merged: "yes" | "no"
  readonly dirty: "yes" | "no" | "missing"
}

export const keepReasons = ["external", "current", "missing", "locked", "detached", "dirty", "unmerged", "new"] as const
export type KeepReason = (typeof keepReasons)[number]

export type PruneItem =
  | {
    readonly _tag: "Removed"
    readonly path: string
    readonly branch: string
    readonly branchDeleted: boolean
    readonly branchKept: "base" | undefined
  }
  | {
    readonly _tag: "Kept"
    readonly path: string
    readonly branch: string
    readonly reason: KeepReason
  }

export type RmResult =
  | {
    readonly _tag: "Removed"
    readonly path: string
    readonly branch: string | undefined
    readonly branchDeleted: boolean
    readonly branchKept: "base" | "unmerged" | undefined
  }
  | { readonly _tag: "Absent"; readonly slug: string }

export interface RemovalVerbs {
  readonly removed: string
  readonly deleted: string
}

interface Inspected {
  readonly path: string
  readonly branch: string | undefined
  readonly detached: boolean
  readonly bare: boolean
  readonly locked: boolean
  readonly missing: boolean
  readonly merged: boolean
  readonly dirty: boolean
  readonly current: boolean
  readonly main: boolean
}

const displayBranch = (worktree: Inspected): string => {
  if (worktree.bare) {return "bare"}
  if (worktree.detached || worktree.branch === undefined) {return "detached"}
  return worktree.branch
}

const toRow = (worktree: Inspected): WorktreeRow => ({
  path: worktree.path,
  branch: displayBranch(worktree),
  merged: worktree.merged ? "yes" : "no",
  dirty: worktree.missing ? "missing" : worktree.dirty ? "yes" : "no"
})

export const renderList = (rows: ReadonlyArray<WorktreeRow>): string => {
  const header = "path | branch | merged | dirty"
  if (rows.length === 0) {return `${header}\nno worktrees`}
  return [header, ...rows.map((row) => `${row.path} | ${row.branch} | ${row.merged} | ${row.dirty}`)].join("\n")
}

export const renderPrune = (items: ReadonlyArray<PruneItem>, verbs: RemovalVerbs): string => {
  const lines: Array<string> = []
  let removed = 0
  for (const item of items) {
    switch (item._tag) {
      case "Removed":
        removed++
        lines.push(`${verbs.removed} ${item.path} (branch ${item.branch})`)
        if (item.branchDeleted) {lines.push(`${verbs.deleted} ${item.branch}`)}
        if (item.branchKept === "base") {lines.push(`kept branch ${item.branch} (base)`)}
        break
      case "Kept":
        lines.push(`kept ${item.path} (${item.reason})`)
        break
      default: {
        const unreachable: never = item
        return unreachable
      }
    }
  }
  return (removed === 0 ? ["nothing to remove", ...lines] : lines).join("\n")
}

export const renderRemoval = (result: RmResult, verbs: RemovalVerbs): string => {
  switch (result._tag) {
    case "Absent":
      return `absent ${result.slug}`
    case "Removed": {
      const noun = result.branch === undefined ? "detached" : `branch ${result.branch}`
      const lines = [`${verbs.removed} ${result.path} (${noun})`]
      if (result.branchDeleted && result.branch !== undefined) {lines.push(`${verbs.deleted} ${result.branch}`)}
      if (result.branchKept === "unmerged" && result.branch !== undefined) {lines.push(`kept branch ${result.branch} (unmerged)`)}
      if (result.branchKept === "base" && result.branch !== undefined) {lines.push(`kept branch ${result.branch} (base)`)}
      return lines.join("\n")
    }
    default: {
      const unreachable: never = result
      return unreachable
    }
  }
}

const keepReason = (worktree: Inspected): KeepReason | undefined => {
  if (worktree.current) {return "current"}
  if (worktree.missing) {return "missing"}
  if (worktree.locked) {return "locked"}
  if (worktree.detached || worktree.branch === undefined) {return "detached"}
  if (worktree.dirty) {return "dirty"}
  if (!worktree.merged) {return "unmerged"}
  return undefined
}

const keptItem = (worktree: Inspected, reason: KeepReason): PruneItem => ({
  _tag: "Kept",
  path: worktree.path,
  branch: displayBranch(worktree),
  reason
})

/**
 * A merged branch that never left the commit it was created on.
 * An empty or failed reflog falls back to the tip equaling the base tip.
 */
const branchIsNew = (git: GitShape, branch: string, base: string, repo: string) =>
  Effect.gen(function*() {
    const oldest = yield* git.oldestReflog(branch, repo)
    const tip = yield* git.commitOf(branch, repo)
    if (Option.isSome(oldest)) {return Option.isSome(tip) && oldest.value === tip.value}
    const baseTip = yield* git.commitOf(base, repo)
    return Option.isSome(tip) && Option.isSome(baseTip) && tip.value === baseTip.value
  })

const branchOf = (head: WorktreeHead): string | undefined => {
  switch (head._tag) {
    case "Branch":
      return head.name
    case "Detached":
    case "Bare":
      return undefined
    default: {
      const unreachable: never = head
      return unreachable
    }
  }
}

const inspectOne = (options: {
  readonly git: GitShape
  readonly worktree: WorktreeEntry
  readonly base: string
  readonly repo: string
  readonly current: string
}) =>
  Effect.gen(function*() {
    const { base, current, git, repo, worktree } = options
    const path = trimSlash(worktree.path)
    const branch = branchOf(worktree.head)
    const detached = worktree.head._tag === "Detached"
    const bare = worktree.head._tag === "Bare"
    const merged = branch === undefined ? false : yield* git.isAncestor(branch, base, repo)
    const missing = worktree.prunable
    const dirty = missing ? false : (yield* git.statusPorcelain(path)).length > 0
    return {
      path,
      branch,
      detached,
      bare,
      locked: worktree.locked,
      missing,
      merged,
      dirty,
      current: path === current,
      main: path === repo
    } satisfies Inspected
  })

/**
 * Profiles match the main checkout. A command started inside a linked worktree
 * still resolves the base from that checkout, not from the worktree path.
 */
const loadRepo = (options: { readonly cwd: string; readonly home: string; readonly configFile: string }) =>
  Effect.gen(function*() {
    const git = yield* Git
    const here = trimSlash(yield* git.repoRoot(options.cwd))
    const main = yield* mainCheckoutOf(git, here)
    const config = yield* (yield* Config).load(options.configFile)
    const base = resolveBase({ config, repoRoot: main, home: options.home })
    if (!(yield* git.refExists(base, main))) {
      return yield* new BranchNotFound({
        branch: base,
        repo: main,
        source: resolveBaseSource({ config, repoRoot: main, home: options.home }),
        originDefault: originDefaultBranch(main)
      })
    }
    const listed = yield* git.listWorktrees(main)
    const inspected: Array<Inspected> = []
    for (const worktree of listed) {
      inspected.push(yield* inspectOne({ git, worktree, base, repo: main, current: here }))
    }
    return {
      git,
      config,
      base,
      prefix: resolvePrefix({ config, repoRoot: main, home: options.home }),
      repo: main,
      inspected
    }
  })

const deleteIfAsked = (options: {
  readonly git: GitShape
  readonly repo: string
  readonly branch: string | undefined
  readonly base: string
  readonly merged: boolean
  readonly deleteBranch: boolean
}) =>
  Effect.gen(function*() {
    const { base, branch, deleteBranch, git, merged, repo } = options
    if (!deleteBranch || branch === undefined) {return { branchDeleted: false, branchKept: undefined }}
    if (branch === base) {return { branchDeleted: false, branchKept: "base" as const }}
    if (!merged) {return { branchDeleted: false, branchKept: "unmerged" as const }}
    /** `-d` only looks at HEAD. A branch that is in the base but not in HEAD still has to go. */
    const inHead = yield* git.isAncestor(branch, "HEAD", repo)
    yield* git.deleteLocalBranch(branch, repo, inHead ? "merged-head" : "merged-base")
    return { branchDeleted: true, branchKept: undefined }
  })

export const listWorktrees = (options: { readonly cwd: string; readonly home: string; readonly configFile: string }) =>
  Effect.gen(function*() {
    const loaded = yield* loadRepo(options)
    return loaded.inspected.map(toRow)
  })


export interface RepoWorktreeRow extends WorktreeRow {
  readonly repo: string
}

/**
 * Every worktree of every configured repo: the same repos as `status --all`, each listed once.
 * A repo whose base branch is missing is skipped with a warning, so one bad entry does not hide the rest.
 */
export const listAllWorktrees = (options: { readonly home: string; readonly configFile: string }) =>
  Effect.gen(function*() {
    const git = yield* Git
    const config = yield* (yield* Config).load(options.configFile)
    const seen = new Set<string>()
    const rows: Array<RepoWorktreeRow> = []
    for (const found of yield* configuredRepos(config, options.home)) {
      if (found._tag === "Absent") {continue}
      const common = trimSlash(yield* git.commonDir(found.repo))
      if (seen.has(common)) {continue}
      seen.add(common)
      const listed = yield* listWorktrees({ cwd: found.repo, home: options.home, configFile: options.configFile }).pipe(
        Effect.catchTag("BranchNotFound", (error) =>
          Console.error(`warning: ${error.message}; skipped ${found.repo}`).pipe(Effect.as([] as ReadonlyArray<WorktreeRow>)))
      )
      for (const row of listed) {rows.push({ ...row, repo: found.repo })}
    }
    return rows
  })

/** Inside a repo, that repo's worktrees; outside any repo, or with `all`, the worktrees of every configured repo. */
export const listScoped = (options: {
  readonly cwd: string
  readonly home: string
  readonly configFile: string
  readonly all: boolean
}) =>
  Effect.gen(function*() {
    const inRepo = options.all
      ? false
      : yield* (yield* Git).repoRoot(options.cwd).pipe(
        Effect.as(true),
        Effect.catchIf((error) => error.exitCode === 128, () => Effect.succeed(false))
      )
    if (inRepo) {
      const git = yield* Git
      const main = trimSlash(yield* mainCheckoutOf(git, trimSlash(yield* git.repoRoot(options.cwd))))
      const rows = yield* listWorktrees(options)
      return { scope: "repo" as const, rows: rows.map((row): RepoWorktreeRow => ({ ...row, repo: main })) }
    }
    return { scope: "all" as const, rows: yield* listAllWorktrees(options) }
  })

export const renderListAll = (rows: ReadonlyArray<RepoWorktreeRow>): string => {
  const header = "repo | path | branch | merged | dirty"
  if (rows.length === 0) {return `${header}\nno worktrees`}
  return [header, ...rows.map((row) => `${row.repo} | ${row.path} | ${row.branch} | ${row.merged} | ${row.dirty}`)].join("\n")
}

export const renderListJson = (rows: ReadonlyArray<RepoWorktreeRow>): string =>
  JSON.stringify(
    {
      version: 1,
      worktrees: rows.map((row) => ({
        repo: row.repo,
        path: row.path,
        branch: row.branch,
        merged: row.merged === "yes",
        dirty: row.dirty === "yes",
        missing: row.dirty === "missing"
      }))
    },
    null,
    2
  )

export const pruneMerged = (options: {
  readonly cwd: string
  readonly home: string
  readonly configFile: string
  readonly merged: boolean
  readonly deleteBranch: boolean
}) =>
  Effect.gen(function*() {
    if (!options.merged) {return yield* new PruneNeedsMerged()}
    const loaded = yield* loadRepo(options)
    const { base, config, git, inspected, repo } = loaded
    const { deleteBranch } = options
    const folder = canonicalPath(managedFolder({ config, repo, home: options.home }))
    const items: Array<PruneItem> = []
    for (const worktree of inspected) {
      if (worktree.main || worktree.bare) {continue}
      const path = worktree.path
      if (!isStrictlyInside(canonicalPath(path), folder)) {
        items.push(keptItem(worktree, "external"))
        continue
      }
      const reason = keepReason(worktree)
      if (reason !== undefined || worktree.branch === undefined) {
        items.push(keptItem(worktree, reason ?? "detached"))
        continue
      }
      if (yield* branchIsNew(git, worktree.branch, base, repo)) {
        items.push(keptItem(worktree, "new"))
        continue
      }
      yield* git.removeWorktree(repo, path, false)
      yield* dropEmptyRepoFolder({ config, repo, home: options.home, removed: path })
      const deleted = yield* deleteIfAsked({
        git,
        repo,
        branch: worktree.branch,
        base,
        merged: true,
        deleteBranch
      })
      items.push({
        _tag: "Removed",
        path: worktree.path,
        branch: worktree.branch,
        branchDeleted: deleted.branchDeleted,
        branchKept: deleted.branchKept === "base" ? "base" : undefined
      })
    }
    return items
  })

const matchesSlug = (worktree: Inspected, slug: string, expectedPath: string, expectedBranch: string): boolean =>
  !worktree.bare &&
  (worktree.path === expectedPath || trimSlash(worktree.path).endsWith(`/${slug}`) || worktree.branch === expectedBranch)

export const removeWorktreeBySlug = (options: {
  readonly slug: string
  readonly cwd: string
  readonly home: string
  readonly configFile: string
  readonly force: boolean
  readonly deleteBranch: boolean
}) =>
  Effect.gen(function*() {
    const { deleteBranch, force, slug } = options
    if (!isValidSlug(slug)) {return yield* new InvalidSlug({ slug })}
    const loaded = yield* loadRepo(options)
    const { base, config, git, inspected, prefix, repo } = loaded
    const expectedPath = resolveWorktreePath({ config, repoRoot: repo, home: options.home, slug })
    const expectedBranch = `${prefix}${slug}`
    const matches = inspected.filter((worktree) => matchesSlug(worktree, slug, expectedPath, expectedBranch))
    const linked = matches.filter((worktree) => !worktree.main)
    const exact = linked.find((worktree) => worktree.path === expectedPath)
    const only = linked.length === 1 ? linked[0] : undefined
    const target = exact ?? only
    if (target === undefined) {
      if (linked.length > 1) {return yield* new AmbiguousWorktree({ slug, paths: linked.map((worktree) => worktree.path) })}
      const mainHit = matches.find((worktree) => worktree.main)
      if (mainHit !== undefined) {return yield* new MainWorktree({ path: mainHit.path })}
      const segments = slug.split("/").length
      const near = (yield* caseInsensitiveRepo(git, repo))
        ? inspected.find((worktree) =>
          !worktree.main && !worktree.bare &&
          (caseVariant(slug, [pathSuffix(worktree.path, segments)]) !== undefined ||
            (worktree.branch !== undefined && caseVariant(expectedBranch, [worktree.branch]) !== undefined))
        )
        : undefined
      if (near !== undefined) {
        const suffix = pathSuffix(near.path, segments)
        const existing = caseVariant(slug, [suffix]) ?? near.branch ?? suffix
        return yield* new CaseCollision({ asked: slug, existing, kind: "worktree", repo })
      }
      return { _tag: "Absent", slug } satisfies RmResult
    }
    if (target.current) {return yield* new WorktreeCurrent({ path: target.path })}
    if (target.locked) {return yield* new WorktreeLocked({ path: target.path })}
    if (!force) {
      if (target.missing) {return yield* new WorktreeMissing({ path: target.path })}
      if (target.dirty) {return yield* new WorktreeDirty({ path: target.path, slug })}
      if (target.detached || target.branch === undefined || !target.merged) {
        return yield* new WorktreeUnmerged({
          path: target.path,
          branch: target.branch ?? "detached",
          base,
          slug
        })
      }
    }
    yield* git.removeWorktree(repo, target.path, force)
    yield* dropEmptyRepoFolder({ config, repo, home: options.home, removed: target.path })
    const deleted = yield* deleteIfAsked({
      git,
      repo,
      branch: target.branch,
      base,
      merged: target.merged && !target.detached,
      deleteBranch
    })
    return {
      _tag: "Removed",
      path: target.path,
      branch: target.detached ? undefined : target.branch,
      branchDeleted: deleted.branchDeleted,
      branchKept: deleted.branchKept
    } satisfies RmResult
  })
