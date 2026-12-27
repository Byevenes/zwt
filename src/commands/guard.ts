import { resolve as resolvePath } from "node:path"
import { Effect, FileSystem, Match, Option } from "effect"
import { ForeignPreCommitHook, IdentityUnresolved, UnknownIdentity } from "../errors.ts"
import { classifyPreCommit, identityGuardHook } from "../guard-hook.ts"
import { expandHome } from "../resolve.ts"
import { Config } from "../services/Config.ts"
import { Git } from "../services/Git.ts"
import { resolveForCheckout } from "./identity.ts"

const trimSlash = (path: string) => path.replace(/\/+$/, "")

const normalizeFolder = (path: string, cwd: string, home: string) => trimSlash(resolvePath(cwd, expandHome(path, home)))

const hooksFile = (repoRoot: string, gitPath: string) => {
  const dir = gitPath.startsWith("/") ? gitPath : `${repoRoot}/${gitPath}`
  return { dir: trimSlash(dir), hook: `${trimSlash(dir)}/pre-commit` }
}

const readHook = (path: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.readFileString(path).pipe(
      Effect.map(Option.some),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(Option.none<string>()))
    )
  })

export const installGuard = (options: {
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
    const identity = yield* Match.valueTags(resolution, {
      Resolved: ({ identity }) => Effect.succeed(identity),
      Unresolved: () => new IdentityUnresolved({ repo: repoRoot, file: configFile, reason: "non-interactive" }),
      Unknown: ({ name }) => new UnknownIdentity({ name, file: configFile })
    })
    const located = yield* git.gitPath("hooks", repoRoot)
    const { dir, hook } = hooksFile(repoRoot, located)
    const current = yield* readHook(hook)
    const slot = classifyPreCommit(Option.getOrUndefined(current))
    yield* Match.valueTags(slot, {
      Foreign: () => new ForeignPreCommitHook({ hook }),
      Absent: () => Effect.void,
      Managed: () => Effect.void
    })
    const fs = yield* FileSystem.FileSystem
    yield* fs.makeDirectory(dir, { recursive: true })
    yield* fs.writeFileString(hook, identityGuardHook(identity.email))
    yield* fs.chmod(hook, 0o755)
    return { hook, email: identity.email }
  })
