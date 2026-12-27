import { resolve as resolvePath } from "node:path"
import { Console, Effect, Option } from "effect"
import { ConfirmationRequired, IdentityMismatch, IdentityUnresolved, SshCommandMismatch, UnknownIdentity } from "../errors.ts"
import type { GitCommandFailed } from "../errors.ts"
import { canonicalPath, expandHome, resolveIdentity } from "../resolve.ts"
import type { Identity } from "../resolve.ts"
import { Config } from "../services/Config.ts"
import { Git } from "../services/Git.ts"
import type { GitShape } from "../services/Git.ts"
import { canPrompt, Prompt } from "../services/Prompt.ts"
import { sshCommand } from "../ssh-command.ts"
import { isMainCheckout, profileOwner } from "./worktrees.ts"

const trimSlash = (path: string) => path.replace(/\/+$/, "")

export const includeIfHint =
  "zwt does not write includeIf; add a gitdir include by hand if this email should apply outside the worktree"

export const includeIfSshHint =
  "zwt does not write includeIf; add a gitdir include by hand if this SSH command should apply outside the worktree"

/** The main checkout has no email of its own: zwt sets identity only inside the worktrees it creates (docs/adr/0003). */
export const mainCheckoutUnset = (expected: string) =>
  `main checkout has no email; zwt sets identity only in the worktrees it creates. expected ${expected}. ${includeIfHint}`

export const mainCheckoutSshUnset = (expected: string) =>
  `main checkout has no SSH command; zwt sets identity only in the worktrees it creates. expected ${expected}. ${includeIfSshHint}`

export const mainCheckoutSshInherited = (options: { readonly actual: string; readonly origin: string; readonly expected: string }) =>
  `main checkout uses SSH command ${options.actual} from ${options.origin}, which is outside this repo; zwt sets identity only in the worktrees it creates. expected ${options.expected}. commit from a zwt worktree, or ${includeIfSshHint}`

/** The main checkout takes its email from outside the repo (global config or an include): a warning, not a failure (docs/adr/0005). */
export const mainCheckoutInherited = (options: { readonly actual: string; readonly origin: string; readonly expected: string }) =>
  `main checkout commits as ${options.actual} from ${options.origin}, which is outside this repo; zwt sets identity only in the worktrees it creates. expected ${options.expected}. commit from a zwt worktree, or ${includeIfHint}`

/** True when git read the email from this repo's own config (`.git/config` or `.git/config.worktree`). */
export const emailFromRepoConfig = (git: GitShape, repo: string, originFile: string) =>
  git.commonDir(repo).pipe(
    Effect.map((commonDir) => {
      const file = canonicalPath(originFile.startsWith("/") ? originFile : resolvePath(repo, originFile))
      const dir = canonicalPath(trimSlash(commonDir))
      return file.startsWith(`${dir}/`)
    }),
    Effect.orElseSucceed(() => true)
  )

/**
 * Text for an email in the main checkout that differs from the expected one and is not a failure,
 * or undefined when it must stay a failure: a linked worktree, or an email set in this repo's own config.
 */
export const mainCheckoutNote = (options: {
  readonly git: GitShape
  readonly repo: string
  readonly actual: string
  readonly expected: string
  readonly originFile: Effect.Effect<string, GitCommandFailed>
}) =>
  Effect.gen(function*() {
    const { actual, expected, git, repo } = options
    if (actual === expected || !(yield* isMainCheckout(git, repo))) {return undefined}
    if (actual === "") {return mainCheckoutUnset(expected)}
    const originFile = yield* options.originFile
    if (yield* emailFromRepoConfig(git, repo, originFile)) {return undefined}
    return mainCheckoutInherited({ actual, origin: originFile, expected })
  })

/** Resolve the identity from the main checkout that owns `repo` (docs/adr/0004). */
export const resolveForCheckout = (options: {
  readonly git: GitShape
  readonly config: Parameters<typeof resolveIdentity>[0]["config"]
  readonly repo: string
  readonly home: string
}) =>
  Effect.gen(function*() {
    const { config, git, home, repo } = options
    const resolvesAt = (root: string) => resolveIdentity({ config, repoRoot: root, home, flags: blankFlags })._tag !== "Unresolved"
    const owner = yield* profileOwner(git, repo, resolvesAt)
    return { owner, resolution: resolveIdentity({ config, repoRoot: owner, home, flags: blankFlags }) }
  })

export const interactiveSession = (): boolean => canPrompt({ ci: process.env.CI, stdinIsTTY: process.stdin.isTTY === true })

const blankFlags = { email: Option.none<string>(), identity: Option.none<string>() }

const normalizeFolder = (path: string, cwd: string, home: string) => trimSlash(resolvePath(cwd, expandHome(path, home)))

export const expectedSshCommand = (identity: Identity, home: string): string | undefined =>
  identity.sshKey === undefined ? undefined : sshCommand(expandHome(identity.sshKey, home))

/**
 * A linked worktree inherits the common local email, so a matching value is not proof
 * that this worktree's config.worktree was written.
 */
export const applyWorktreeIdentity = (options: {
  readonly git: GitShape
  readonly repoRoot: string
  readonly worktreePath: string
  readonly identity: Identity
  readonly home: string
}) =>
  Effect.gen(function*() {
    const { git, home, identity, repoRoot, worktreePath } = options
    const enabled = yield* git.configGetLocal("extensions.worktreeConfig", repoRoot)
    if (Option.getOrElse(enabled, () => "") !== "true") {
      yield* git.configSet("extensions.worktreeConfig", "true", repoRoot, "local")
    }
    yield* git.configSet("user.name", identity.name, worktreePath, "worktree")
    yield* git.configSet("user.email", identity.email, worktreePath, "worktree")

    const got = Option.getOrElse(yield* git.configGet("user.email", worktreePath), () => "")
    const shown = yield* git.configShowOrigin("user.email", worktreePath)
    const originFile = Option.match(shown, { onNone: () => "", onSome: (origin) => origin.file })
    const originValue = Option.match(shown, { onNone: () => "", onSome: (origin) => origin.value })
    const fromWorktree = originFile.includes("config.worktree")
    if (got !== identity.email || originValue !== identity.email || !fromWorktree) {
      const actual = got === identity.email ? `${got} from ${originFile || "(unset)"}` : (got || "(unset)")
      return yield* new IdentityMismatch({ repo: worktreePath, expected: identity.email, actual })
    }

    const expectedSsh = expectedSshCommand(identity, home)
    if (expectedSsh === undefined) {return}
    yield* git.configSet("core.sshCommand", expectedSsh, worktreePath, "worktree")
    const gotSsh = Option.getOrElse(yield* git.configGet("core.sshCommand", worktreePath), () => "")
    const shownSsh = yield* git.configShowOrigin("core.sshCommand", worktreePath)
    const sshOriginFile = Option.match(shownSsh, { onNone: () => "", onSome: (origin) => origin.file })
    const sshOriginValue = Option.match(shownSsh, { onNone: () => "", onSome: (origin) => origin.value })
    const sshFromWorktree = sshOriginFile.includes("config.worktree")
    if (gotSsh !== expectedSsh || sshOriginValue !== expectedSsh || !sshFromWorktree) {
      const actual = gotSsh === expectedSsh ? `${gotSsh} from ${sshOriginFile || "(unset)"}` : (gotSsh || "(unset)")
      return yield* new SshCommandMismatch({ repo: worktreePath, expected: expectedSsh, actual })
    }
  })

export const listIdentities = (file: string) =>
  Effect.gen(function*() {
    const config = yield* (yield* Config).load(file)
    const lines = Object.entries(config.identity).map(([key, identity]) =>
      identity.ssh_key === undefined
        ? `${key}\t${identity.name}\t${identity.email}`
        : `${key}\t${identity.name}\t${identity.email}\t${identity.ssh_key}`
    )
    yield* Console.log(lines.length === 0 ? "no identities" : lines.join("\n"))
  })

export type SetResult =
  | { readonly _tag: "Saved"; readonly path: string; readonly identity: string }
  | { readonly _tag: "Declined"; readonly path: string; readonly identity: string }

export const setIdentity = (options: {
  readonly name: string
  readonly path: Option.Option<string>
  readonly cwd: string
  readonly home: string
  readonly configFile: string
  readonly interactive: boolean
  /** Nothing is written in this run, so there is nothing to confirm: print the plan even without a terminal. */
  readonly planOnly?: boolean
}) =>
  Effect.gen(function*() {
    const { configFile, cwd, home, interactive, name } = options
    const config = yield* Config
    const loaded = yield* config.load(configFile)
    if (loaded.identity[name] === undefined) {return yield* new UnknownIdentity({ name, file: configFile })}
    const start = Option.isSome(options.path) ? normalizeFolder(options.path.value, cwd, home) : cwd
    const path = trimSlash(yield* (yield* Git).repoRoot(start).pipe(
      Effect.catchIf(
        (error) => error.exitCode === 128 && Option.isSome(options.path),
        () => Effect.succeed(start)
      )
    ))
    if (options.planOnly === true) {
      yield* Console.log(`planned entry in ${configFile}:
[[project]]
path = ${JSON.stringify(path)}
identity = ${JSON.stringify(name)}`)
      yield* config.upsertProject(configFile, { path, identity: name, home })
      return { _tag: "Saved", path, identity: name } satisfies SetResult
    }
    if (!interactive) {return yield* new ConfirmationRequired({ action: "identity set" })}
    const save = yield* (yield* Prompt).confirm(`Save identity "${name}" for ${path}?`)
    if (!save) {return { _tag: "Declined", path, identity: name } satisfies SetResult}
    yield* config.upsertProject(configFile, { path, identity: name, home })
    return { _tag: "Saved", path, identity: name } satisfies SetResult
  })

export const checkIdentity = (options: {
  readonly path: Option.Option<string>
  readonly cwd: string
  readonly home: string
  readonly configFile: string
}) =>
  Effect.gen(function*() {
    const { configFile, cwd, home } = options
    const git = yield* Git
    const start = Option.match(options.path, {
      onNone: () => cwd,
      onSome: (path) => normalizeFolder(path, cwd, home)
    })
    const repoRoot = trimSlash(yield* git.repoRoot(start))
    const loaded = yield* (yield* Config).load(configFile)
    const { resolution } = yield* resolveForCheckout({ git, config: loaded, repo: repoRoot, home })
    const got = Option.getOrElse(yield* git.configGet("user.email", repoRoot), () => "")
    const shown = yield* git.configShowOrigin("user.email", repoRoot)
    const originFile = Option.match(shown, { onNone: () => "(unset)", onSome: (origin) => origin.file })
    const expected = resolution._tag === "Resolved" ? resolution.identity.email : "(unresolved)"
    yield* Console.log(`effective: ${got || "(unset)"}\norigin: ${originFile}\nexpected: ${expected}`)
    const expectedSsh = resolution._tag === "Resolved" ? expectedSshCommand(resolution.identity, home) : undefined
    const gotSsh = expectedSsh === undefined
      ? undefined
      : Option.getOrElse(yield* git.configGet("core.sshCommand", repoRoot), () => "")
    if (expectedSsh !== undefined && gotSsh !== undefined) {
      yield* Console.log(`effective ssh: ${gotSsh || "(unset)"}\nexpected ssh: ${expectedSsh}`)
    }
    if (resolution._tag === "Unresolved") {
      return yield* new IdentityUnresolved({ repo: repoRoot, file: configFile, reason: "non-interactive" })
    }
    const note = yield* mainCheckoutNote({ git, repo: repoRoot, actual: got, expected, originFile: Effect.succeed(originFile) })
    if (note !== undefined) {
      yield* Console.log(`note: ${note}`)
    } else if (got !== expected) {
      return yield* new IdentityMismatch({
        repo: repoRoot,
        expected,
        actual: got || "(unset)",
        hint: includeIfHint
      })
    }
    if (expectedSsh === undefined || gotSsh === undefined) {return}
    if (gotSsh === expectedSsh) {return}
    const sshShown = yield* git.configShowOrigin("core.sshCommand", repoRoot)
    const sshOrigin = Option.match(sshShown, { onNone: () => "(unset)", onSome: (origin) => origin.file })
    const sshNote = yield* mainCheckoutSshNote({
      git,
      repo: repoRoot,
      actual: gotSsh,
      expected: expectedSsh,
      originFile: Effect.succeed(sshOrigin)
    })
    if (sshNote !== undefined) {
      yield* Console.log(`note: ${sshNote}`)
      return
    }
    return yield* new SshCommandMismatch({
      repo: repoRoot,
      expected: expectedSsh,
      actual: gotSsh || "(unset)",
      hint: includeIfSshHint
    })
  })

export const mainCheckoutSshNote = (options: {
  readonly git: GitShape
  readonly repo: string
  readonly actual: string
  readonly expected: string
  readonly originFile: Effect.Effect<string, GitCommandFailed>
}) =>
  Effect.gen(function*() {
    const { actual, expected, git, repo } = options
    if (actual === expected || !(yield* isMainCheckout(git, repo))) {return undefined}
    if (actual === "") {return mainCheckoutSshUnset(expected)}
    const originFile = yield* options.originFile
    if (yield* emailFromRepoConfig(git, repo, originFile)) {return undefined}
    return mainCheckoutSshInherited({ actual, origin: originFile, expected })
  })
