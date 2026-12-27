import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem, Layer, Option, PlatformError } from "effect"
import { installGuard } from "../src/commands/guard.ts"
import { identityGuardHook, identityGuardMarker } from "../src/guard-hook.ts"
import { Config } from "../src/services/Config.ts"
import { DryRunLog } from "../src/services/DryRun.ts"
import { dryRunFileSystem } from "../src/services/FileSystem.ts"
import { Git } from "../src/services/Git.ts"

const source = readFileSync(new URL("./fixtures/valid.toml", import.meta.url), "utf8")
const repo = "/home/jane/work/acme/web"
const hooksDir = `${repo}/.git/hooks`
const hookPath = `${hooksDir}/pre-commit`
const configFile = "/cfg/zwt.toml"

const configLayer = Config.live.pipe(Layer.provide(FileSystem.layerNoop({ readFileString: () => Effect.succeed(source) })))

const gitFor = (hooks: string) =>
  Git.fake({
    "rev-parse --show-toplevel": repo,
    "rev-parse --path-format=absolute --git-common-dir": `${repo}/.git`,
    "rev-parse --git-path hooks": hooks
  })

const missing = (path: string, method: string) =>
  PlatformError.systemError({
    _tag: "NotFound",
    module: "FileSystem",
    method,
    pathOrDescriptor: path
  })

const memoryFs = (initial: Readonly<Record<string, string>> = {}) => {
  const files = new Map(Object.entries(initial))
  const dirs = new Set<string>([repo, `${repo}/.git`])
  const modes = new Map<string, number>()
  const layer = FileSystem.layerNoop({
    exists: (path) => Effect.succeed(files.has(path) || dirs.has(path)),
    readFileString: (path) => {
      const text = files.get(path)
      return text === undefined ? Effect.fail(missing(path, "readFileString")) : Effect.succeed(text)
    },
    writeFileString: (path, data) => Effect.sync(() => {
      files.set(path, data)
    }),
    makeDirectory: (path) => Effect.sync(() => {
      dirs.add(path)
    }),
    chmod: (path, mode) => Effect.sync(() => {
      modes.set(path, mode)
    })
  })
  return { files, dirs, modes, layer }
}

const install = (path: Option.Option<string> = Option.none()) =>
  installGuard({
    path,
    cwd: repo,
    home: "/home/jane",
    configFile
  })

describe("identity guard hook", () => {
  it("starts with POSIX sh, bakes the quoted email, and names the marker", () => {
    const script = identityGuardHook("jane.doe@example.com")
    expect(script.startsWith("#!/bin/sh\n")).toBe(true)
    expect(script).toContain("set -eu")
    expect(script).toContain(identityGuardMarker)
    expect(script).toContain("expected='jane.doe@example.com'")
    expect(script).toContain("git var GIT_AUTHOR_IDENT")
    expect(script).not.toContain("bun")
    expect(
      script.split("\n").some((line) =>
        line.includes("zwt") && !line.includes(identityGuardMarker) && !line.includes("zwt guard install")
      )
    ).toBe(false)
  })

  it("quotes an email that contains a single quote", () => {
    expect(identityGuardHook("o'hara@example.com")).toContain(String.raw`expected='o'\''hara@example.com'`)
  })

  it("is valid POSIX sh", () => {
    const dir = mkdtempSync(join(tmpdir(), "zwt-guard-sh-"))
    const file = join(dir, "pre-commit")
    writeFileSync(file, identityGuardHook("jane@example.com"))
    const checked = spawnSync("sh", ["-n", file], { encoding: "utf8" })
    rmSync(dir, { recursive: true, force: true })
    expect(checked.status, checked.stderr).toBe(0)
  })
})

describe("zwt guard install", () => {
  it.effect("writes an executable hook with the resolved email", () => {
    const fs = memoryFs()
    const fake = gitFor(".git/hooks")
    return Effect.gen(function*() {
      const result = yield* install()
      expect(result.hook).toBe(hookPath)
      expect(fs.files.get(hookPath)).toBe(identityGuardHook("jane.doe@example.com"))
      expect(fs.modes.get(hookPath)).toBe(0o755)
      expect(fs.dirs.has(hooksDir)).toBe(true)
    }).pipe(Effect.provide(Layer.mergeAll(fake.layer, configLayer, fs.layer)))
  })

  it.effect("joins a relative hooks path to the checkout", () => {
    const fs = memoryFs()
    const fake = gitFor(".git/hooks")
    return Effect.gen(function*() {
      yield* install()
      expect(fs.files.has(`${repo}/.git/hooks/pre-commit`)).toBe(true)
    }).pipe(Effect.provide(Layer.mergeAll(fake.layer, configLayer, fs.layer)))
  })

  it.effect("writes an absolute hooks path as git printed it", () => {
    const custom = "/custom/hooks"
    const fs = memoryFs()
    const fake = gitFor(custom)
    return Effect.gen(function*() {
      const result = yield* install()
      expect(result.hook).toBe(`${custom}/pre-commit`)
      expect(fs.files.get(`${custom}/pre-commit`)).toContain(identityGuardMarker)
    }).pipe(Effect.provide(Layer.mergeAll(fake.layer, configLayer, fs.layer)))
  })

  it.effect("reinstall refreshes a managed hook and stays idempotent", () => {
    const stale = identityGuardHook("old@example.com")
    const fs = memoryFs({ [hookPath]: stale })
    const fake = gitFor(".git/hooks")
    return Effect.gen(function*() {
      yield* install()
      expect(fs.files.get(hookPath)).toBe(identityGuardHook("jane.doe@example.com"))
      yield* install()
      expect(fs.files.get(hookPath)).toBe(identityGuardHook("jane.doe@example.com"))
      expect(fs.modes.get(hookPath)).toBe(0o755)
    }).pipe(Effect.provide(Layer.mergeAll(fake.layer, configLayer, fs.layer)))
  })

  it.effect("refuses a foreign pre-commit hook and names the file", () => {
    const foreign = "#!/bin/sh\necho keep-me\n"
    const fs = memoryFs({ [hookPath]: foreign })
    const fake = gitFor(".git/hooks")
    return Effect.gen(function*() {
      const error = yield* Effect.flip(install())
      expect(error._tag).toBe("ForeignPreCommitHook")
      if (error._tag === "ForeignPreCommitHook") {
        expect(error.hook).toBe(hookPath)
        expect(error.fix).toContain(hookPath)
        expect(error.fix).toContain("zwt guard install")
      }
      expect(fs.files.get(hookPath)).toBe(foreign)
    }).pipe(Effect.provide(Layer.mergeAll(fake.layer, configLayer, fs.layer)))
  })

  it.effect("fails with IdentityUnresolved when no profile matches", () => {
    const other = "/home/jane/elsewhere/repo"
    const fs = memoryFs()
    const fake = Git.fake({
      [`${other}\0rev-parse --show-toplevel`]: other,
      [`${other}\0rev-parse --path-format=absolute --git-common-dir`]: `${other}/.git`,
      [`${other}\0rev-parse --git-path hooks`]: ".git/hooks"
    })
    return Effect.gen(function*() {
      const error = yield* Effect.flip(installGuard({
        path: Option.some(other),
        cwd: repo,
        home: "/home/jane",
        configFile
      }))
      expect(error._tag).toBe("IdentityUnresolved")
      expect(fs.files.has(`${other}/.git/hooks/pre-commit`)).toBe(false)
    }).pipe(Effect.provide(Layer.mergeAll(fake.layer, configLayer, fs.layer)))
  })

  it.effect("dry-run records the hook write and chmod and leaves the file missing", () => {
    const backing = FileSystem.layerNoop({
      exists: () => Effect.succeed(false),
      readFileString: (path) =>
        path === configFile ? Effect.succeed(source) : Effect.fail(missing(path, "readFileString")),
      writeFileString: () => Effect.die("real write during dry-run"),
      makeDirectory: () => Effect.die("real mkdir during dry-run"),
      chmod: () => Effect.die("real chmod during dry-run")
    })
    const layer = Layer.mergeAll(gitFor(".git/hooks").layer, Config.live, dryRunFileSystem).pipe(
      Layer.provideMerge(DryRunLog.layer),
      Layer.provide(backing)
    )
    return Effect.gen(function*() {
      yield* install()
      const planned = yield* (yield* DryRunLog).planned
      expect(planned).toContainEqual({ kind: "fs", description: `mkdir ${hooksDir}` })
      expect(planned).toContainEqual({ kind: "fs", description: `write ${hookPath}` })
      expect(planned).toContainEqual({ kind: "fs", description: `chmod ${hookPath}` })
    }).pipe(Effect.provide(layer))
  })
})
