import { resolve as resolvePath } from "node:path"
import { Effect, FileSystem, Match, Option } from "effect"
import { ConfirmationRequired, IdentityUnresolved, UnknownIdentity } from "../errors.ts"
import {
  chainedHookPath,
  classifyHook,
  guardBypassEnv,
  guardHookScript,
  isTrackedHooksPath,
  manualHookSnippet
} from "../guard-hook.ts"
import { defaultGuards, expandHome, resolveBase, resolveExpectRemote, resolveGuards } from "../resolve.ts"
import type { GuardHookName } from "../resolve.ts"
import { Config } from "../services/Config.ts"
import { Git } from "../services/Git.ts"
import { Prompt } from "../services/Prompt.ts"
import { resolveForCheckout } from "./identity.ts"

const trimSlash = (path: string) => path.replace(/\/+$/, "")

const normalizeFolder = (path: string, cwd: string, home: string) =>
  trimSlash(resolvePath(cwd, expandHome(path, home)))

const hooksDirFor = (repoRoot: string, gitPath: string) =>
  trimSlash(gitPath.startsWith("/") ? gitPath : `${repoRoot}/${gitPath}`)

const readOptionalFile = (path: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.readFileString(path).pipe(
      Effect.map(Option.some),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(Option.none<string>()))
    )
  })

export interface InstalledHookInfo {
  readonly name: GuardHookName
  readonly path: string
  readonly chained: boolean
}

export type GuardInstallResult =
  | {
      readonly _tag: "Installed"
      readonly dir: string
      readonly hooks: ReadonlyArray<InstalledHookInfo>
      readonly email: string
      readonly baseBranch: string
      readonly expectedRemote: string | undefined
    }
  | {
      readonly _tag: "ManualSnippet"
      readonly hooksPath: string
      readonly hooks: ReadonlyArray<GuardHookName>
      readonly snippet: string
    }
  | {
      readonly _tag: "Declined"
      readonly dir: string
      readonly hooks: ReadonlyArray<GuardHookName>
    }

export const installGuard = (options: {
  readonly path: Option.Option<string>
  readonly hooks?: ReadonlyArray<GuardHookName> | undefined
  readonly cwd: string
  readonly home: string
  readonly configFile: string
  readonly interactive: boolean
  readonly yes: boolean
  readonly planOnly?: boolean | undefined
}) =>
  Effect.gen(function*() {
    const { configFile, cwd, home, interactive, yes } = options
    const git = yield* Git
    const start = Option.match(options.path, {
      onNone: () => cwd,
      onSome: (path) => normalizeFolder(path, cwd, home)
    })
    const repoRoot = trimSlash(yield* git.repoRoot(start))
    const loaded = yield* (yield* Config).load(configFile)
    const { owner, resolution } = yield* resolveForCheckout({ git, config: loaded, repo: repoRoot, home })
    const identity = yield* Match.valueTags(resolution, {
      Resolved: ({ identity }) => Effect.succeed(identity),
      Unresolved: () => new IdentityUnresolved({ repo: repoRoot, file: configFile, reason: "non-interactive" }),
      Unknown: ({ name }) => new UnknownIdentity({ name, file: configFile })
    })
    const targetHooks = options.hooks !== undefined && options.hooks.length > 0
      ? options.hooks
      : resolveGuards({ config: loaded, repoRoot: owner, home })
    const baseBranch = resolveBase({ config: loaded, repoRoot: owner, home })
    const expectedRemote = resolveExpectRemote({ config: loaded, repoRoot: owner, home })
    const configuredHooksPath = yield* git.configGet("core.hooksPath", repoRoot)
    const commonDir = trimSlash(yield* git.commonDir(repoRoot))
    if (
      Option.isSome(configuredHooksPath) &&
      isTrackedHooksPath({ hooksPath: configuredHooksPath.value, repoRoot, commonDir, home })
    ) {
      const snippet = manualHookSnippet({
        hooksPath: configuredHooksPath.value,
        hooks: targetHooks,
        email: identity.email,
        baseBranch,
        expectedRemote
      })
      return {
        _tag: "ManualSnippet",
        hooksPath: configuredHooksPath.value,
        hooks: targetHooks,
        snippet
      } satisfies GuardInstallResult
    }
    const located = yield* git.gitPath("hooks", repoRoot)
    const dir = hooksDirFor(repoRoot, located)
    if (options.planOnly !== true && !yes) {
      if (!interactive) {return yield* new ConfirmationRequired({ action: "guard install" })}
      const ok = yield* (yield* Prompt).confirm(
        `Install local zwt guard (${targetHooks.join(", ")}) in ${dir}?`
      )
      if (!ok) {return { _tag: "Declined", dir, hooks: targetHooks } satisfies GuardInstallResult}
    }
    const fs = yield* FileSystem.FileSystem
    yield* fs.makeDirectory(dir, { recursive: true })
    const installed: Array<InstalledHookInfo> = []
    for (const name of targetHooks) {
      const hook = `${dir}/${name}`
      const current = yield* readOptionalFile(hook)
      const slot = classifyHook(Option.getOrUndefined(current))
      const chainedPath = chainedHookPath(hook)
      let chained = false
      if (slot._tag === "Foreign" && Option.isSome(current)) {
        yield* fs.writeFileString(chainedPath, current.value)
        yield* fs.chmod(chainedPath, 0o755)
        chained = true
      } else if (slot._tag === "Managed") {
        chained = yield* fs.exists(chainedPath)
      }
      yield* fs.writeFileString(hook, guardHookScript(name))
      yield* fs.chmod(hook, 0o755)
      installed.push({ name, path: hook, chained })
    }
    yield* git.configSet("zwt.guard.expectedEmail", identity.email, repoRoot, "local")
    if (targetHooks.includes("pre-push")) {
      yield* git.configSet("zwt.guard.baseBranch", baseBranch, repoRoot, "local")
      if (expectedRemote !== undefined) {
        yield* git.configSet("zwt.guard.expectedRemote", expectedRemote, repoRoot, "local")
      } else {
        yield* git.configUnset("zwt.guard.expectedRemote", repoRoot, "local")
      }
    }
    return {
      _tag: "Installed",
      dir,
      hooks: installed,
      email: identity.email,
      baseBranch,
      expectedRemote
    } satisfies GuardInstallResult
  })

export type GuardUninstallResult =
  | {
      readonly _tag: "Uninstalled"
      readonly dir: string
      readonly removed: ReadonlyArray<string>
      readonly restored: ReadonlyArray<string>
    }
  | {
      readonly _tag: "NothingInstalled"
      readonly dir: string
    }
  | {
      readonly _tag: "TrackedHooksPath"
      readonly hooksPath: string
    }
  | {
      readonly _tag: "Declined"
      readonly dir: string
      readonly hooks: ReadonlyArray<GuardHookName>
    }

export const uninstallGuard = (options: {
  readonly path: Option.Option<string>
  readonly hooks?: ReadonlyArray<GuardHookName> | undefined
  readonly cwd: string
  readonly home: string
  readonly interactive: boolean
  readonly yes: boolean
  readonly planOnly?: boolean | undefined
}) =>
  Effect.gen(function*() {
    const { cwd, home, interactive, yes } = options
    const git = yield* Git
    const start = Option.match(options.path, {
      onNone: () => cwd,
      onSome: (path) => normalizeFolder(path, cwd, home)
    })
    const repoRoot = trimSlash(yield* git.repoRoot(start))
    const configuredHooksPath = yield* git.configGet("core.hooksPath", repoRoot)
    const commonDir = trimSlash(yield* git.commonDir(repoRoot))
    if (
      Option.isSome(configuredHooksPath) &&
      isTrackedHooksPath({ hooksPath: configuredHooksPath.value, repoRoot, commonDir, home })
    ) {
      return { _tag: "TrackedHooksPath", hooksPath: configuredHooksPath.value } satisfies GuardUninstallResult
    }
    const located = yield* git.gitPath("hooks", repoRoot)
    const dir = hooksDirFor(repoRoot, located)
    const targetHooks = options.hooks !== undefined && options.hooks.length > 0 ? options.hooks : defaultGuards
    const managedTargets: Array<{
      readonly name: GuardHookName
      readonly hook: string
      readonly chained: Option.Option<string>
      readonly chainedPath: string
    }> = []
    for (const name of targetHooks) {
      const hook = `${dir}/${name}`
      const current = yield* readOptionalFile(hook)
      if (classifyHook(Option.getOrUndefined(current))._tag === "Managed") {
        const chainedPath = chainedHookPath(hook)
        const chained = yield* readOptionalFile(chainedPath)
        managedTargets.push({ name, hook, chained, chainedPath })
      }
    }
    if (managedTargets.length === 0) {
      return { _tag: "NothingInstalled", dir } satisfies GuardUninstallResult
    }
    if (options.planOnly !== true && !yes) {
      if (!interactive) {return yield* new ConfirmationRequired({ action: "guard uninstall" })}
      const names = managedTargets.map((entry) => entry.name)
      const ok = yield* (yield* Prompt).confirm(
        `Uninstall local zwt guard (${names.join(", ")}) from ${dir}?`
      )
      if (!ok) {return { _tag: "Declined", dir, hooks: names } satisfies GuardUninstallResult}
    }
    const fs = yield* FileSystem.FileSystem
    const removed: Array<string> = []
    const restored: Array<string> = []
    for (const entry of managedTargets) {
      if (Option.isSome(entry.chained)) {
        yield* fs.writeFileString(entry.hook, entry.chained.value)
        yield* fs.chmod(entry.hook, 0o755)
        yield* fs.remove(entry.chainedPath)
        restored.push(entry.hook)
      } else {
        yield* fs.remove(entry.hook)
        removed.push(entry.hook)
      }
    }
    let anyRemaining = false
    for (const name of defaultGuards) {
      if (managedTargets.some((entry) => entry.name === name)) {continue}
      const current = yield* readOptionalFile(`${dir}/${name}`)
      if (classifyHook(Option.getOrUndefined(current))._tag === "Managed") {
        anyRemaining = true
      }
    }
    if (!anyRemaining) {
      yield* git.configUnset("zwt.guard.expectedEmail", repoRoot, "local")
      yield* git.configUnset("zwt.guard.baseBranch", repoRoot, "local")
      yield* git.configUnset("zwt.guard.expectedRemote", repoRoot, "local")
    } else if (managedTargets.some((entry) => entry.name === "pre-push")) {
      yield* git.configUnset("zwt.guard.baseBranch", repoRoot, "local")
      yield* git.configUnset("zwt.guard.expectedRemote", repoRoot, "local")
    }
    return { _tag: "Uninstalled", dir, removed, restored } satisfies GuardUninstallResult
  })

export type HookState =
  | { readonly _tag: "Installed"; readonly chained: boolean; readonly byteIdentical: boolean }
  | { readonly _tag: "Foreign" }
  | { readonly _tag: "Absent" }

export interface GuardStatusResult {
  readonly repoRoot: string
  readonly dir: string
  readonly hooksPath: Option.Option<string>
  readonly trackedHooksPath: boolean
  readonly hooks: ReadonlyArray<{ readonly name: GuardHookName; readonly path: string; readonly state: HookState }>
  readonly expectedEmail: Option.Option<string>
  readonly baseBranch: Option.Option<string>
  readonly expectedRemote: Option.Option<string>
  readonly bypassEnv: string
}

export const statusGuard = (options: {
  readonly path: Option.Option<string>
  readonly cwd: string
  readonly home: string
}) =>
  Effect.gen(function*() {
    const { cwd, home } = options
    const git = yield* Git
    const fs = yield* FileSystem.FileSystem
    const start = Option.match(options.path, {
      onNone: () => cwd,
      onSome: (path) => normalizeFolder(path, cwd, home)
    })
    const repoRoot = trimSlash(yield* git.repoRoot(start))
    const hooksPath = yield* git.configGet("core.hooksPath", repoRoot)
    const commonDir = trimSlash(yield* git.commonDir(repoRoot))
    const trackedHooksPath = Option.isSome(hooksPath) &&
      isTrackedHooksPath({ hooksPath: hooksPath.value, repoRoot, commonDir, home })
    const located = yield* git.gitPath("hooks", repoRoot)
    const dir = hooksDirFor(repoRoot, located)
    const hooks: Array<{ readonly name: GuardHookName; readonly path: string; readonly state: HookState }> = []
    for (const name of defaultGuards) {
      const hook = `${dir}/${name}`
      const current = yield* readOptionalFile(hook)
      const slot = classifyHook(Option.getOrUndefined(current))
      const state: HookState = yield* Match.valueTags(slot, {
        Absent: () => Effect.succeed<HookState>({ _tag: "Absent" }),
        Foreign: () => Effect.succeed<HookState>({ _tag: "Foreign" }),
        Managed: () =>
          fs.exists(chainedHookPath(hook)).pipe(
            Effect.map((chained): HookState => ({
              _tag: "Installed",
              chained,
              byteIdentical: Option.getOrUndefined(current) === guardHookScript(name)
            }))
          )
      })
      hooks.push({ name, path: hook, state })
    }
    const expectedEmail = yield* git.configGetLocal("zwt.guard.expectedEmail", repoRoot)
    const baseBranch = yield* git.configGetLocal("zwt.guard.baseBranch", repoRoot)
    const expectedRemote = yield* git.configGetLocal("zwt.guard.expectedRemote", repoRoot)
    return {
      repoRoot,
      dir,
      hooksPath,
      trackedHooksPath,
      hooks,
      expectedEmail,
      baseBranch,
      expectedRemote,
      bypassEnv: guardBypassEnv
    } satisfies GuardStatusResult
  })
