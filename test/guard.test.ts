import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem, Layer, Option, PlatformError } from "effect"
import { installGuard, statusGuard, uninstallGuard } from "../src/commands/guard.ts"
import {
  chainedHookPath,
  classifyHook,
  guardBypassEnv,
  guardHookScript,
  guardMarker,
  isTrackedHooksPath,
  legacyIdentityGuardMarker
} from "../src/guard-hook.ts"
import { GitCommandFailed } from "../src/errors.ts"
import { Config } from "../src/services/Config.ts"
import { DryRunLog } from "../src/services/DryRun.ts"
import { dryRunFileSystem } from "../src/services/FileSystem.ts"
import { Git } from "../src/services/Git.ts"
import { Prompt } from "../src/services/Prompt.ts"

const source = readFileSync(new URL("./fixtures/valid.toml", import.meta.url), "utf8")
const shippedPreCommit = readFileSync(new URL("../hooks/pre-commit.sh", import.meta.url), "utf8")
const shippedPrePush = readFileSync(new URL("../hooks/pre-push.sh", import.meta.url), "utf8")
const repo = "/home/jane/work/acme/web"
const hooksDir = `${repo}/.git/hooks`
const preCommitPath = `${hooksDir}/pre-commit`
const prePushPath = `${hooksDir}/pre-push`
const configFile = "/cfg/zwt.toml"

const configLayer = Config.live.pipe(Layer.provide(FileSystem.layerNoop({ readFileString: () => Effect.succeed(source) })))

const gitMissing = (args: ReadonlyArray<string>) =>
  new GitCommandFailed({ args, exitCode: 1, stderr: "" })

const gitFor = (hooks: string, extra: Readonly<Record<string, string | GitCommandFailed>> = {}) =>
  Git.fake({
    "rev-parse --show-toplevel": repo,
    "rev-parse --path-format=absolute --git-common-dir": `${repo}/.git`,
    "rev-parse --git-path hooks": hooks,
    "config --get core.hooksPath": gitMissing(["config", "--get", "core.hooksPath"]),
    "config --local --get zwt.guard.expectedEmail": gitMissing(["config", "--local", "--get", "zwt.guard.expectedEmail"]),
    "config --local --get zwt.guard.baseBranch": gitMissing(["config", "--local", "--get", "zwt.guard.baseBranch"]),
    "config --local --get zwt.guard.expectedRemote": gitMissing(["config", "--local", "--get", "zwt.guard.expectedRemote"]),
    "config --local zwt.guard.expectedEmail jane.doe@example.com": "",
    "config --local zwt.guard.baseBranch develop": "",
    "config --local zwt.guard.expectedRemote gitlab.com:acme/": "",
    "config --local --unset-all zwt.guard.expectedEmail": "",
    "config --local --unset-all zwt.guard.baseBranch": "",
    "config --local --unset-all zwt.guard.expectedRemote": "",
    ...extra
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
    }),
    remove: (path) => Effect.sync(() => {
      files.delete(path)
      modes.delete(path)
    })
  })
  return { files, dirs, modes, layer }
}

const install = (overrides: {
  readonly path?: Option.Option<string>
  readonly hooks?: ReadonlyArray<"pre-commit" | "pre-push">
  readonly interactive?: boolean
  readonly yes?: boolean
  readonly planOnly?: boolean
} = {}) =>
  installGuard({
    path: overrides.path ?? Option.none(),
    hooks: overrides.hooks,
    cwd: repo,
    home: "/home/jane",
    configFile,
    interactive: overrides.interactive ?? false,
    yes: overrides.yes ?? true,
    planOnly: overrides.planOnly
  })

describe("shipped POSIX guard hooks", () => {
  it("are byte-identical to hooks/pre-commit.sh and hooks/pre-push.sh and need no Bun or Node", () => {
    expect(guardHookScript("pre-commit")).toBe(shippedPreCommit)
    expect(guardHookScript("pre-push")).toBe(shippedPrePush)
    for (const name of ["pre-commit", "pre-push"] as const) {
      const script = guardHookScript(name)
      expect(script.startsWith("#!/bin/sh\n")).toBe(true)
      expect(script).toContain("set -eu")
      expect(script).toContain(guardMarker)
      expect(script).toContain(guardBypassEnv)
      expect(script).not.toContain("bun")
      expect(script).not.toContain("node")
    }
  })

  it("pass POSIX sh -n syntax check", () => {
    const dir = mkdtempSync(join(tmpdir(), "zwt-guard-sh-"))
    try {
      for (const name of ["pre-commit", "pre-push"] as const) {
        const file = join(dir, name)
        writeFileSync(file, guardHookScript(name))
        const checked = spawnSync("sh", ["-n", file], { encoding: "utf8" })
        expect(checked.status, checked.stderr).toBe(0)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("classifies absent, managed (current and legacy), and foreign hooks", () => {
    expect(classifyHook(undefined)._tag).toBe("Absent")
    expect(classifyHook(shippedPreCommit)._tag).toBe("Managed")
    expect(classifyHook(`#!/bin/sh\n${legacyIdentityGuardMarker}\n`)._tag).toBe("Managed")
    expect(classifyHook("#!/bin/sh\necho custom\n")._tag).toBe("Foreign")
  })

  it("detects tracked core.hooksPath inside the repo while allowing .git/hooks and external paths", () => {
    expect(isTrackedHooksPath({ hooksPath: ".husky", repoRoot: repo, commonDir: `${repo}/.git`, home: "/home/jane" })).toBe(true)
    expect(isTrackedHooksPath({ hooksPath: ".githooks", repoRoot: repo, commonDir: `${repo}/.git`, home: "/home/jane" })).toBe(true)
    expect(isTrackedHooksPath({ hooksPath: ".git/hooks", repoRoot: repo, commonDir: `${repo}/.git`, home: "/home/jane" })).toBe(false)
    expect(isTrackedHooksPath({ hooksPath: "/custom/hooks", repoRoot: repo, commonDir: `${repo}/.git`, home: "/home/jane" })).toBe(false)
  })
})

describe("zwt guard install", () => {
  it.effect("writes byte-identical executable pre-commit and pre-push hooks plus local git config", () => {
    const fs = memoryFs()
    const fake = gitFor(".git/hooks")
    return Effect.gen(function*() {
      const result = yield* install()
      expect(result._tag).toBe("Installed")
      if (result._tag === "Installed") {
        expect(result.hooks.map((entry) => entry.path)).toEqual([preCommitPath, prePushPath])
        expect(result.hooks.every((entry) => !entry.chained)).toBe(true)
      }
      expect(fs.files.get(preCommitPath)).toBe(shippedPreCommit)
      expect(fs.files.get(prePushPath)).toBe(shippedPrePush)
      expect(fs.modes.get(preCommitPath)).toBe(0o755)
      expect(fs.modes.get(prePushPath)).toBe(0o755)
      expect(fs.dirs.has(hooksDir)).toBe(true)
      expect(fake.calls).toContainEqual(["config", "--local", "zwt.guard.expectedEmail", "jane.doe@example.com"])
      expect(fake.calls).toContainEqual(["config", "--local", "zwt.guard.baseBranch", "develop"])
      expect(fake.calls).toContainEqual(["config", "--local", "zwt.guard.expectedRemote", "gitlab.com:acme/"])
    }).pipe(Effect.provide(Layer.mergeAll(fake.layer, configLayer, fs.layer, Prompt.scripted({ confirm: true }))))
  })

  it.effect("requires confirmation when non-interactive without --yes", () => {
    const fs = memoryFs()
    const fake = gitFor(".git/hooks")
    return Effect.gen(function*() {
      const error = yield* Effect.flip(install({ interactive: false, yes: false }))
      expect(error._tag).toBe("ConfirmationRequired")
      expect(fs.files.size).toBe(0)
    }).pipe(Effect.provide(Layer.mergeAll(fake.layer, configLayer, fs.layer, Prompt.scripted({ confirm: false }))))
  })

  it.effect("writes nothing when interactive prompt is declined", () => {
    const fs = memoryFs()
    const fake = gitFor(".git/hooks")
    return Effect.gen(function*() {
      const result = yield* install({ interactive: true, yes: false })
      expect(result._tag).toBe("Declined")
      expect(fs.files.size).toBe(0)
    }).pipe(Effect.provide(Layer.mergeAll(fake.layer, configLayer, fs.layer, Prompt.scripted({ confirm: false }))))
  })

  it.effect("writes when interactive prompt is confirmed", () => {
    const fs = memoryFs()
    const fake = gitFor(".git/hooks")
    return Effect.gen(function*() {
      const result = yield* install({ interactive: true, yes: false })
      expect(result._tag).toBe("Installed")
      expect(fs.files.get(preCommitPath)).toBe(shippedPreCommit)
    }).pipe(Effect.provide(Layer.mergeAll(fake.layer, configLayer, fs.layer, Prompt.scripted({ confirm: true }))))
  })

  it.effect("prints manual snippet and writes nothing when core.hooksPath points to a tracked folder (.husky)", () => {
    const fs = memoryFs()
    const fake = gitFor(".husky", { "config --get core.hooksPath": ".husky" })
    return Effect.gen(function*() {
      const result = yield* install()
      expect(result._tag).toBe("ManualSnippet")
      if (result._tag === "ManualSnippet") {
        expect(result.hooksPath).toBe(".husky")
        expect(result.snippet).toContain(".husky/pre-commit")
        expect(result.snippet).toContain(".husky/pre-push")
        expect(result.snippet).toContain(guardBypassEnv)
        expect(result.snippet).toContain("jane.doe@example.com")
      }
      expect(fs.files.size).toBe(0)
      expect(fake.calls.some((args) => args[0] === "config" && args[1] === "--local")).toBe(false)
    }).pipe(Effect.provide(Layer.mergeAll(fake.layer, configLayer, fs.layer, Prompt.scripted({ confirm: true }))))
  })

  it.effect("writes an absolute external hooks path as git printed it", () => {
    const custom = "/custom/hooks"
    const fs = memoryFs()
    const fake = gitFor(custom, { "config --get core.hooksPath": custom })
    return Effect.gen(function*() {
      const result = yield* install()
      expect(result._tag).toBe("Installed")
      expect(fs.files.get(`${custom}/pre-commit`)).toBe(shippedPreCommit)
      expect(fs.files.get(`${custom}/pre-push`)).toBe(shippedPrePush)
    }).pipe(Effect.provide(Layer.mergeAll(fake.layer, configLayer, fs.layer, Prompt.scripted({ confirm: true }))))
  })

  it.effect("chains an existing foreign hook instead of overwriting it and stays idempotent on reinstall", () => {
    const foreign = "#!/bin/sh\necho keep-me\n"
    const fs = memoryFs({ [preCommitPath]: foreign })
    const fake = gitFor(".git/hooks")
    return Effect.gen(function*() {
      const first = yield* install()
      expect(first._tag).toBe("Installed")
      if (first._tag === "Installed") {
        expect(first.hooks[0]?.chained).toBe(true)
        expect(first.hooks[1]?.chained).toBe(false)
      }
      expect(fs.files.get(preCommitPath)).toBe(shippedPreCommit)
      expect(fs.files.get(chainedHookPath(preCommitPath))).toBe(foreign)
      expect(fs.modes.get(chainedHookPath(preCommitPath))).toBe(0o755)

      const second = yield* install()
      expect(second._tag).toBe("Installed")
      if (second._tag === "Installed") {
        expect(second.hooks[0]?.chained).toBe(true)
      }
      expect(fs.files.get(chainedHookPath(preCommitPath))).toBe(foreign)
    }).pipe(Effect.provide(Layer.mergeAll(fake.layer, configLayer, fs.layer, Prompt.scripted({ confirm: true }))))
  })

  it.effect("upgrades a legacy # zwt-identity-guard hook without chaining it", () => {
    const legacy = `#!/bin/sh\n${legacyIdentityGuardMarker}\nexit 0\n`
    const fs = memoryFs({ [preCommitPath]: legacy })
    const fake = gitFor(".git/hooks")
    return Effect.gen(function*() {
      const result = yield* install()
      expect(result._tag).toBe("Installed")
      expect(fs.files.get(preCommitPath)).toBe(shippedPreCommit)
      expect(fs.files.has(chainedHookPath(preCommitPath))).toBe(false)
    }).pipe(Effect.provide(Layer.mergeAll(fake.layer, configLayer, fs.layer, Prompt.scripted({ confirm: true }))))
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
      const error = yield* Effect.flip(install({ path: Option.some(other) }))
      expect(error._tag).toBe("IdentityUnresolved")
      expect(fs.files.size).toBe(0)
    }).pipe(Effect.provide(Layer.mergeAll(fake.layer, configLayer, fs.layer, Prompt.scripted({ confirm: true }))))
  })

  it.effect("dry-run plans writes without prompting and leaves files missing", () => {
    const backing = FileSystem.layerNoop({
      exists: () => Effect.succeed(false),
      readFileString: (path) =>
        path === configFile ? Effect.succeed(source) : Effect.fail(missing(path, "readFileString")),
      writeFileString: () => Effect.die("real write during dry-run"),
      makeDirectory: () => Effect.die("real mkdir during dry-run"),
      chmod: () => Effect.die("real chmod during dry-run")
    })
    const layer = Layer.mergeAll(
      gitFor(".git/hooks").layer,
      Config.live,
      dryRunFileSystem,
      Prompt.scripted({ confirm: false })
    ).pipe(
      Layer.provideMerge(DryRunLog.layer),
      Layer.provide(backing)
    )
    return Effect.gen(function*() {
      const result = yield* install({ interactive: false, yes: false, planOnly: true })
      expect(result._tag).toBe("Installed")
      const planned = yield* (yield* DryRunLog).planned
      expect(planned).toContainEqual({ kind: "fs", description: `mkdir ${hooksDir}` })
      expect(planned).toContainEqual({ kind: "fs", description: `write ${preCommitPath}` })
      expect(planned).toContainEqual({ kind: "fs", description: `chmod ${preCommitPath}` })
      expect(planned).toContainEqual({ kind: "fs", description: `write ${prePushPath}` })
      expect(planned).toContainEqual({ kind: "fs", description: `chmod ${prePushPath}` })
    }).pipe(Effect.provide(layer))
  })
})

describe("zwt guard uninstall and status", () => {
  it.effect("removes managed hooks, restores chained foreign hooks, and unsets local config", () => {
    const foreign = "#!/bin/sh\necho original-pre-commit\n"
    const fs = memoryFs({
      [preCommitPath]: shippedPreCommit,
      [chainedHookPath(preCommitPath)]: foreign,
      [prePushPath]: shippedPrePush
    })
    const fake = gitFor(".git/hooks")
    return Effect.gen(function*() {
      const result = yield* uninstallGuard({
        path: Option.none(),
        cwd: repo,
        home: "/home/jane",
        interactive: false,
        yes: true
      })
      expect(result._tag).toBe("Uninstalled")
      if (result._tag === "Uninstalled") {
        expect(result.restored).toEqual([preCommitPath])
        expect(result.removed).toEqual([prePushPath])
      }
      expect(fs.files.get(preCommitPath)).toBe(foreign)
      expect(fs.files.has(chainedHookPath(preCommitPath))).toBe(false)
      expect(fs.files.has(prePushPath)).toBe(false)
      expect(fake.calls).toContainEqual(["config", "--local", "--unset-all", "zwt.guard.expectedEmail"])
      expect(fake.calls).toContainEqual(["config", "--local", "--unset-all", "zwt.guard.baseBranch"])
      expect(fake.calls).toContainEqual(["config", "--local", "--unset-all", "zwt.guard.expectedRemote"])
    }).pipe(Effect.provide(Layer.mergeAll(fake.layer, fs.layer, Prompt.scripted({ confirm: true }))))
  })

  it.effect("uninstall is idempotent and leaves untouched foreign hooks alone", () => {
    const foreign = "#!/bin/sh\necho keep-foreign\n"
    const fs = memoryFs({ [preCommitPath]: foreign })
    const fake = gitFor(".git/hooks")
    return Effect.gen(function*() {
      const result = yield* uninstallGuard({
        path: Option.none(),
        cwd: repo,
        home: "/home/jane",
        interactive: false,
        yes: false
      })
      expect(result._tag).toBe("NothingInstalled")
      expect(fs.files.get(preCommitPath)).toBe(foreign)
    }).pipe(Effect.provide(Layer.mergeAll(fake.layer, fs.layer, Prompt.scripted({ confirm: false }))))
  })

  it.effect("status reports installed, chained, foreign, and absent hooks", () => {
    const fs = memoryFs({
      [preCommitPath]: shippedPreCommit,
      [chainedHookPath(preCommitPath)]: "#!/bin/sh\nexit 0\n",
      [prePushPath]: "#!/bin/sh\necho foreign\n"
    })
    const fake = gitFor(".git/hooks", {
      "config --local --get zwt.guard.expectedEmail": "jane.doe@example.com",
      "config --local --get zwt.guard.baseBranch": "develop"
    })
    return Effect.gen(function*() {
      const status = yield* statusGuard({ path: Option.none(), cwd: repo, home: "/home/jane" })
      expect(status.trackedHooksPath).toBe(false)
      expect(status.hooks[0]?.state).toEqual({ _tag: "Installed", chained: true, byteIdentical: true })
      expect(status.hooks[1]?.state).toEqual({ _tag: "Foreign" })
      expect(Option.getOrUndefined(status.expectedEmail)).toBe("jane.doe@example.com")
      expect(Option.getOrUndefined(status.baseBranch)).toBe("develop")
      expect(status.bypassEnv).toBe(guardBypassEnv)
    }).pipe(Effect.provide(Layer.mergeAll(fake.layer, fs.layer)))
  })
})
