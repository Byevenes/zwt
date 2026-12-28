import { Console, Effect, FileSystem, Option } from "effect"
import { containedJoin, directoryMayHoldCopy, selectCopyFiles } from "../copy-glob.ts"
import { PostCreateFailed } from "../errors.ts"
import { resolveBootstrap, splitCommand } from "../resolve.ts"
import type { ZwtConfig } from "../services/Config.ts"
import { FileCopy } from "../services/FileSystem.ts"
import { Prompt } from "../services/Prompt.ts"
import { Git } from "../services/Git.ts"
import { Launch } from "../services/Launch.ts"

const listRegularFiles = (root: string, patterns: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const found: Array<string> = []
    const pending: Array<{ readonly dir: string; readonly relative: string }> = [{ dir: root, relative: "" }]
    const queueDirectory = (dir: string, relative: string) => {
      if (directoryMayHoldCopy(patterns, relative)) {pending.push({ dir, relative })}
    }
    while (pending.length > 0) {
      const next = pending.pop()
      if (next === undefined) {break}
      const entries = yield* fs.readDirectoryEntries(next.dir).pipe(
        Effect.catchReasons("PlatformError", {
          PermissionDenied: () => Effect.succeed<ReadonlyArray<FileSystem.DirectoryEntry>>([]),
          NotFound: () => Effect.succeed<ReadonlyArray<FileSystem.DirectoryEntry>>([])
        })
      )
      for (const entry of entries) {
        if (entry.name === "." || entry.name === ".." || entry.name === ".git") {continue}
        const relative = next.relative.length === 0 ? entry.name : `${next.relative}/${entry.name}`
        const full = `${next.dir}/${entry.name}`
        if (entry.type === "SymbolicLink") {continue}
        if (entry.type === "Directory") {
          queueDirectory(full, relative)
          continue
        }
        if (entry.type === "File") {
          found.push(relative)
          continue
        }
        const info = yield* fs.lstat(full).pipe(Effect.option)
        if (Option.isNone(info)) {continue}
        if (info.value.type === "Directory") {queueDirectory(full, relative)}
        else if (info.value.type === "File") {found.push(relative)}
      }
    }
    return found
  })

const trackedFiles = (repoRoot: string) =>
  Effect.gen(function*() {
    const listed = yield* (yield* Git).run(["ls-files", "-z"], repoRoot)
    return new Set(listed.split("\0").filter((name) => name.length > 0))
  })

const destinationExists = (path: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.lstat(path).pipe(
      Effect.as(true),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false))
    )
  })

const copySelected = (options: {
  readonly patterns: ReadonlyArray<string>
  readonly repoRoot: string
  readonly worktree: string
}) =>
  Effect.gen(function*() {
    const files = yield* listRegularFiles(options.repoRoot, options.patterns)
    const selected = selectCopyFiles(options.patterns, files)
    const tracked = yield* trackedFiles(options.repoRoot)
    const copy = yield* FileCopy
    for (const relative of selected) {
      if (tracked.has(relative)) {continue}
      const destination = containedJoin(options.worktree, relative)
      if (destination === undefined) {continue}
      if (yield* destinationExists(destination)) {continue}
      yield* copy.place({ repoRoot: options.repoRoot, worktree: options.worktree, relative })
    }
  })

/** Show the commands, then run them only after a yes: `--yes`, or a confirmation on a terminal. */
const approvePostCreate = (options: {
  readonly commands: ReadonlyArray<string>
  readonly worktree: string
  readonly yes: boolean
  readonly interactive: boolean
}) =>
  Effect.gen(function*() {
    yield* Console.log("post_create:")
    for (const command of options.commands) {
      yield* Console.log(`  ${command}`)
    }
    if (options.yes) {return true}
    if (!options.interactive) {
      yield* Console.log("skipped post_create (pass --yes to run it)")
      return false
    }
    if (yield* (yield* Prompt).confirm(`Run post_create in ${options.worktree}?`)) {return true}
    yield* Console.log("skipped post_create")
    return false
  })

const runPostCreate = (options: {
  readonly commands: ReadonlyArray<string>
  readonly worktree: string
  readonly configFile: string
  readonly planOnly: boolean
  readonly yes: boolean
  readonly interactive: boolean
}) =>
  Effect.gen(function*() {
    const launch = yield* Launch
    if (!options.planOnly && !(yield* approvePostCreate(options))) {return}
    for (const command of options.commands) {
      if (options.planOnly) {yield* Console.log(`would run ${command}`)}
      yield* launch.run({
        argv: splitCommand(command),
        cwd: options.worktree,
        display: command,
        key: "post_create",
        file: options.configFile
      }).pipe(
        Effect.catchTag("CommandFailed", (error) =>
          Effect.fail(new PostCreateFailed({
            command,
            exitCode: error.exitCode,
            worktree: options.worktree
          })))
      )
    }
  })

/** Copy and `post_create` after a worktree this call just created. An existing worktree never reaches this. */
export const applyBootstrap = (options: {
  readonly config: ZwtConfig
  readonly repoRoot: string
  readonly home: string
  readonly worktree: string
  readonly configFile: string
  readonly noBootstrap: boolean
  readonly planOnly: boolean
  readonly yes: boolean
  readonly interactive: boolean
}) =>
  Effect.gen(function*() {
    if (options.noBootstrap) {return}
    const plan = resolveBootstrap({ config: options.config, repoRoot: options.repoRoot, home: options.home })
    if (plan.copyFiles.length === 0 && plan.postCreate.length === 0) {return}
    if (plan.copyFiles.length > 0) {
      yield* copySelected({ patterns: plan.copyFiles, repoRoot: options.repoRoot, worktree: options.worktree })
    }
    if (plan.postCreate.length > 0) {
      yield* runPostCreate({
        commands: plan.postCreate,
        worktree: options.worktree,
        configFile: options.configFile,
        planOnly: options.planOnly,
        yes: options.yes,
        interactive: options.interactive
      })
    }
  })
