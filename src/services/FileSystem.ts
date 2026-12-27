import { open, link, lstat, mkdir, rm } from "node:fs/promises"
import { constants } from "node:fs"
import { Console, Context, Effect, FileSystem, Layer } from "effect"
import { actionResult } from "../action-log.ts"
import { containedJoin } from "../copy-glob.ts"
import { CopyFailed } from "../errors.ts"
import { ActionLog } from "./ActionLog.ts"
import { DryRunLog } from "./DryRun.ts"

export const dryRunFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const log = yield* DryRunLog
    const plan = (description: string) => log.record({ kind: "fs", description })
    return {
      ...fs,
      writeFileString: (path: string) => plan(`write ${path}`),
      writeFile: (path: string) => plan(`write ${path}`),
      makeDirectory: (path: string) => plan(`mkdir ${path}`),
      chmod: (path: string) => plan(`chmod ${path}`),
      remove: (path: string) => plan(`remove ${path}`)
    }
  })
)

/** Same writes dry-run plans. Each one that really runs is appended to the local action log. */
export const loggingFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const actions = yield* ActionLog
    const tracked = <A, E>(command: string, effect: Effect.Effect<A, E>) =>
      effect.pipe(
        Effect.tap(() => actions.record({ command, result: "ok" })),
        Effect.tapError((error) => actions.record({ command, result: actionResult(error) }))
      )
    return {
      ...fs,
      writeFileString: (...args: Parameters<typeof fs.writeFileString>) =>
        tracked(`write ${args[0]}`, fs.writeFileString(...args)),
      writeFile: (...args: Parameters<typeof fs.writeFile>) => tracked(`write ${args[0]}`, fs.writeFile(...args)),
      makeDirectory: (...args: Parameters<typeof fs.makeDirectory>) => tracked(`mkdir ${args[0]}`, fs.makeDirectory(...args)),
      chmod: (...args: Parameters<typeof fs.chmod>) => tracked(`chmod ${args[0]}`, fs.chmod(...args)),
      remove: (...args: Parameters<typeof fs.remove>) => tracked(`remove ${args[0]}`, fs.remove(...args))
    }
  })
)

export interface CopyRequest {
  readonly repoRoot: string
  readonly worktree: string
  readonly relative: string
}

const errnoOf = (error: unknown): string =>
  typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "EIO"

const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0

const ensureParents = async (root: string, relative: string): Promise<boolean> => {
  const segments = relative.split("/").slice(0, -1)
  let current = root
  for (const segment of segments) {
    current = `${current}/${segment}`
    try {
      const info = await lstat(current)
      if (info.isSymbolicLink() || !info.isDirectory()) {return false}
    } catch (error) {
      if (errnoOf(error) !== "ENOENT") {return false}
      try {
        await mkdir(current)
      } catch (mkdirError) {
        if (errnoOf(mkdirError) !== "EEXIST") {return false}
        const info = await lstat(current)
        if (info.isSymbolicLink() || !info.isDirectory()) {return false}
      }
    }
  }
  return true
}

const writeCopy = async (request: CopyRequest): Promise<"copied" | "skipped"> => {
  if (noFollow === 0) {return "skipped"}
  const from = containedJoin(request.repoRoot, request.relative)
  const to = containedJoin(request.worktree, request.relative)
  if (from === undefined || to === undefined) {return "skipped"}
  let sourceStat
  try {
    sourceStat = await lstat(from)
  } catch (error) {
    if (errnoOf(error) === "ENOENT") {return "skipped"}
    throw error
  }
  if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) {return "skipped"}
  if (!(await ensureParents(request.worktree, request.relative))) {return "skipped"}
  try {
    await lstat(to)
    return "skipped"
  } catch (error) {
    if (errnoOf(error) !== "ENOENT") {return "skipped"}
  }
  const temp = `${to}.${process.pid}.${Date.now()}.tmp`
  const source = await open(from, constants.O_RDONLY | noFollow)
  try {
    const info = await source.stat()
    if (!info.isFile()) {return "skipped"}
    const data = await source.readFile()
    const mode = info.mode & 0o7777
    const dest = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow, 0o600)
    try {
      await dest.writeFile(data)
      await dest.chmod(mode)
    } finally {
      await dest.close()
    }
  } catch (error) {
    await rm(temp, { force: true })
    if (errnoOf(error) === "ELOOP" || errnoOf(error) === "ENOENT") {return "skipped"}
    throw error
  } finally {
    await source.close()
  }
  try {
    await link(temp, to)
  } catch (error) {
    await rm(temp, { force: true })
    if (errnoOf(error) === "EEXIST" || errnoOf(error) === "ELOOP") {return "skipped"}
    throw error
  }
  await rm(temp, { force: true })
  return "copied"
}

const safePlace = (request: CopyRequest) =>
  Effect.tryPromise({
    try: () => writeCopy(request),
    catch: (error: unknown) =>
      new CopyFailed({
        relative: request.relative,
        errno: errnoOf(error),
        worktree: request.worktree
      })
  })

/**
 * Copies one regular file from the main checkout into the new worktree.
 * Live records `copy <relative>` and prints `copied <relative>`.
 * Dry-run records the same relative path and prints `would copy <relative>`.
 */
export class FileCopy extends Context.Service<FileCopy, {
  readonly place: (request: CopyRequest) => Effect.Effect<void, CopyFailed>
}>()("zwt/FileCopy") {
  static readonly live = Layer.effect(
    FileCopy,
    Effect.gen(function*() {
      const actions = yield* ActionLog
      return {
        place: (request: CopyRequest) =>
          Effect.gen(function*() {
            const outcome = yield* safePlace(request)
            if (outcome === "skipped") {return}
            yield* actions.record({ command: `copy ${request.relative}`, result: "ok" })
            yield* Console.log(`copied ${request.relative}`)
          })
      }
    })
  )

  static readonly dryRun = Layer.effect(
    FileCopy,
    Effect.gen(function*() {
      const log = yield* DryRunLog
      return {
        place: (request: CopyRequest) =>
          Effect.gen(function*() {
            if (containedJoin(request.repoRoot, request.relative) === undefined) {return}
            if (containedJoin(request.worktree, request.relative) === undefined) {return}
            yield* log.record({ kind: "fs", description: `copy ${request.relative}` })
            yield* Console.log(`would copy ${request.relative}`)
          })
      }
    })
  )
}
