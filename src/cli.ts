import { Console, Effect, Layer, Match, Option } from "effect"
import { Argument, Command, Flag, GlobalFlag } from "effect/cli"
import pkg from "../package.json" with { type: "json" }
import { runDoctor } from "./commands/doctor.ts"
import { installGuard, statusGuard, uninstallGuard } from "./commands/guard.ts"
import { checkIdentity, interactiveSession, listIdentities, setIdentity } from "./commands/identity.ts"
import { initConfig } from "./commands/init.ts"
import { finishOpen, launchInWorktree, prepareOpen } from "./commands/launch.ts"
import { showLog } from "./commands/log.ts"
import { newWorktree } from "./commands/new.ts"
import { cdNeedsShellFunction, renderShellInit, shellKinds, worktreePathForSlug } from "./commands/path.ts"
import { addProject, importProjects, listProjects, removeProject, renderAdd, renderImport, renderProjectRows, renderRemove, showProject } from "./commands/project.ts"
import type { LaunchKind } from "./resolve.ts"
import { runStatus } from "./commands/status.ts"
import { renderSyncTable, syncFailure, syncRepos } from "./commands/sync.ts"
import { listScoped, pruneMerged, removeWorktreeBySlug, renderList, renderListAll, renderListJson, renderPrune, renderRemoval } from "./commands/worktrees.ts"
import type { RemovalVerbs } from "./commands/worktrees.ts"
import { ActionLog } from "./services/ActionLog.ts"
import { Config, defaultConfigPath } from "./services/Config.ts"
import { DryRunLog, renderPlan } from "./services/DryRun.ts"
import { dryRunFileSystem, FileCopy, loggingFileSystem } from "./services/FileSystem.ts"
import { Git } from "./services/Git.ts"
import { RuntimeVersions } from "./runtime.ts"
import { Launch } from "./services/Launch.ts"
import { Prompt } from "./services/Prompt.ts"

export const DryRun = GlobalFlag.Setting("dry-run")({
  flag: Flag.Boolean("dry-run").pipe(Flag.withDescription("print planned writes instead of running them"), Flag.withDefault(false))
})

const liveServices = Layer.mergeAll(Git.logging, Config.live, Prompt.live, Launch.live, DryRunLog.layer, FileCopy.live, RuntimeVersions.live).pipe(
  Layer.provideMerge(loggingFileSystem),
  Layer.provideMerge(ActionLog.live)
)

const dryRunServices = Layer.mergeAll(Git.dryRun, Config.live, Prompt.live, Launch.dryRun, FileCopy.dryRun, RuntimeVersions.live).pipe(
  Layer.provideMerge(dryRunFileSystem),
  Layer.provideMerge(DryRunLog.layer),
  Layer.provideMerge(ActionLog.live)
)

export const services = Layer.unwrap(
  Effect.gen(function*() {
    return (yield* DryRun) ? dryRunServices : liveServices
  })
)

const reportPlan = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  Effect.gen(function*() {
    const result = yield* self
    if (yield* DryRun) {
      const log = yield* DryRunLog
      yield* Console.log(renderPlan(yield* log.planned))
    }
    return result
  })

const configFlag = Flag.String("config").pipe(Flag.withDescription("path to zwt.toml"), Flag.optional)

const configFile = (config: Option.Option<string>) => Option.getOrElse(config, () => defaultConfigPath(process.env))

const launchVerb = (kind: LaunchKind, dry: boolean): string => {
  switch (kind) {
    case "open":
      return dry ? "would open" : "opened"
    case "agent":
      return dry ? "would start" : "started"
    default: {
      const exhaustive: never = kind
      return exhaustive
    }
  }
}

const launchDescription = (kind: LaunchKind): string => {
  switch (kind) {
    case "open":
      return "run the profile open_command with the worktree path"
    case "agent":
      return "run the profile agent_command in the worktree"
    default: {
      const exhaustive: never = kind
      return exhaustive
    }
  }
}

const configCheck = Command.make(
  "check",
  {
    config: configFlag
  },
  ({ config }) =>
    Effect.gen(function*() {
      const file = configFile(config)
      const loaded = yield* (yield* Config).load(file)
      const identities = Object.keys(loaded.identity).length
      const profiles = loaded.profile?.length ?? 0
      yield* Console.log(`ok ${file}: ${identities} identities, ${profiles} profiles`)
    }).pipe(reportPlan)
).pipe(Command.withDescription("validate zwt.toml"), Command.provide(services))

const configCommand = Command.make("config").pipe(
  Command.withDescription("inspect zwt configuration"),
  Command.withSubcommands([configCheck])
)

const newCommand = Command.make(
  "new",
  {
    slug: Argument.String("slug").pipe(
      Argument.withDescription("task slug; a leading ticket key fills {ticket} when branch_template is set")
    ),
    base: Flag.String("base").pipe(Flag.withDescription("base branch (overrides zwt.toml)"), Flag.optional),
    prefix: Flag.String("prefix").pipe(
      Flag.withDescription("branch prefix; skips branch_template and overrides zwt.toml"),
      Flag.optional
    ),
    email: Flag.String("email").pipe(Flag.withDescription("git email for this worktree (overrides zwt.toml)"), Flag.optional),
    identity: Flag.String("identity").pipe(Flag.withDescription("identity key from zwt.toml"), Flag.optional),
    strict: Flag.Boolean("strict").pipe(
      Flag.withDescription("fail when origin requires a different identity"),
      Flag.withDefault(false)
    ),
    open: Flag.Boolean("open").pipe(
      Flag.withDescription("run the profile open_command in the worktree"),
      Flag.withDefault(false)
    ),
    noBootstrap: Flag.Boolean("no-bootstrap").pipe(
      Flag.withDescription("skip copy_files and post_create"),
      Flag.withDefault(false)
    ),
    yes: Flag.Boolean("yes").pipe(
      Flag.withDescription("run post_create without asking for confirmation"),
      Flag.withDefault(false)
    ),
    config: configFlag
  },
  ({ base, config, email, identity, noBootstrap, open, prefix, slug, strict, yes }) =>
    Effect.gen(function*() {
      const dry = yield* DryRun
      const cwd = process.cwd()
      const home = process.env.HOME ?? "~"
      const file = configFile(config)
      if (open) {yield* prepareOpen({ slug, cwd, home, configFile: file })}
      const result = yield* newWorktree({
        slug,
        cwd,
        home,
        configFile: file,
        interactive: interactiveSession(),
        flags: { base, prefix, email, identity },
        strict,
        noBootstrap,
        planOnly: dry,
        yes
      })
      yield* Console.log(
        result._tag === "Exists"
          ? `exists ${result.path} (branch ${result.branch})`
          : `${dry ? "would create" : "created"} ${result.path}\n  branch ${result.branch} from ${result.base}, identity ${result.email}`
      )
      if (!open) {return}
      yield* finishOpen({ cwd, home, configFile: file, worktreePath: result.path })
      yield* Console.log(`${launchVerb("open", dry)} ${result.path}`)
    }).pipe(reportPlan)
).pipe(Command.withDescription("create a worktree for <slug> from the profile's base branch"), Command.provide(services))

const worktreeLaunch = (kind: LaunchKind) =>
  Command.make(
    kind,
    {
      slug: Argument.String("slug").pipe(Argument.withDescription("task slug; the branch matches zwt new without flags")),
      config: configFlag
    },
    ({ config, slug }) =>
      Effect.gen(function*() {
        const result = yield* launchInWorktree({
          kind,
          slug,
          cwd: process.cwd(),
          home: process.env.HOME ?? "~",
          configFile: configFile(config)
        })
        yield* Console.log(`${launchVerb(kind, yield* DryRun)} ${result.path}`)
      }).pipe(reportPlan)
  ).pipe(Command.withDescription(launchDescription(kind)), Command.provide(services))

const openCommand = worktreeLaunch("open")
const agentCommand = worktreeLaunch("agent")

const identityList = Command.make("list", { config: configFlag }, ({ config }) =>
  listIdentities(configFile(config)).pipe(reportPlan)).pipe(
  Command.withDescription("list configured identities"),
  Command.provide(services)
)

const identitySet = Command.make(
  "set",
  {
    name: Argument.String("name").pipe(Argument.withDescription("identity key from zwt.toml")),
    path: Argument.String("path").pipe(Argument.withDescription("folder to map; default is this repo"), Argument.optional),
    config: configFlag
  },
  ({ config, name, path }) =>
    Effect.gen(function*() {
      const result = yield* setIdentity({
        name,
        path,
        cwd: process.cwd(),
        home: process.env.HOME ?? "~",
        configFile: configFile(config),
        interactive: interactiveSession(),
        planOnly: yield* DryRun
      })
      const verb = result._tag === "Declined" ? "not saved" : `${(yield* DryRun) ? "would save" : "saved"} identity ${result.identity} for ${result.path}`
      yield* Console.log(verb)
    }).pipe(reportPlan)
).pipe(Command.withDescription("map a folder to an identity"), Command.provide(services))

const identityCheck = Command.make(
  "check",
  {
    path: Argument.String("path").pipe(Argument.withDescription("repo to inspect; default is this repo"), Argument.optional),
    config: configFlag
  },
  ({ config, path }) =>
    checkIdentity({
      path,
      cwd: process.cwd(),
      home: process.env.HOME ?? "~",
      configFile: configFile(config)
    }).pipe(reportPlan)
).pipe(Command.withDescription("print effective, origin and expected email and SSH command"), Command.provide(services))

const identityCommand = Command.make("identity").pipe(
  Command.withDescription("git identity for a folder"),
  Command.withSubcommands([identityList, identitySet, identityCheck])
)

const guardYesFlag = Flag.Boolean("yes").pipe(
  Flag.withAlias("y"),
  Flag.withDescription("confirm without prompting"),
  Flag.withDefault(false)
)

const guardHookFlag = Flag.Literals("hook", ["pre-commit", "pre-push"]).pipe(
  Flag.withDescription("limit to one hook (pre-commit or pre-push)"),
  Flag.optional
)

const guardInstall = Command.make(
  "install",
  {
    path: Argument.String("path").pipe(Argument.withDescription("repo to use; default is this repo"), Argument.optional),
    hook: guardHookFlag,
    yes: guardYesFlag,
    config: configFlag
  },
  ({ config, hook, path, yes }) =>
    Effect.gen(function*() {
      const dry = yield* DryRun
      const hooks = Option.match(hook, { onNone: () => undefined, onSome: (name) => [name] })
      const result = yield* installGuard({
        path,
        hooks,
        cwd: process.cwd(),
        home: process.env.HOME ?? "~",
        configFile: configFile(config),
        interactive: interactiveSession(),
        yes,
        planOnly: dry
      })
      yield* Match.valueTags(result, {
        Installed: ({ hooks }) =>
          Effect.forEach(hooks, (entry) => {
            const verb = dry ? "would install" : "installed"
            const suffix = entry.chained ? " (chaining existing hook)" : ""
            return Console.log(`${verb} ${entry.path}${suffix}`)
          }, { discard: true }),
        ManualSnippet: ({ snippet }) => Console.log(snippet),
        Declined: () => Console.log("cancelled; no hooks written")
      })
    }).pipe(reportPlan)
).pipe(
  Command.withDescription("install local POSIX pre-commit/pre-push guards under .git/hooks"),
  Command.provide(services)
)

const guardUninstall = Command.make(
  "uninstall",
  {
    path: Argument.String("path").pipe(Argument.withDescription("repo to use; default is this repo"), Argument.optional),
    hook: guardHookFlag,
    yes: guardYesFlag
  },
  ({ hook, path, yes }) =>
    Effect.gen(function*() {
      const dry = yield* DryRun
      const hooks = Option.match(hook, { onNone: () => undefined, onSome: (name) => [name] })
      const result = yield* uninstallGuard({
        path,
        hooks,
        cwd: process.cwd(),
        home: process.env.HOME ?? "~",
        interactive: interactiveSession(),
        yes,
        planOnly: dry
      })
      yield* Match.valueTags(result, {
        Uninstalled: ({ removed, restored }) =>
          Effect.gen(function*() {
            const removeVerb = dry ? "would remove" : "removed"
            const restoreVerb = dry ? "would restore" : "restored"
            for (const file of removed) {yield* Console.log(`${removeVerb} ${file}`)}
            for (const file of restored) {yield* Console.log(`${restoreVerb} ${file}`)}
          }),
        NothingInstalled: ({ dir }) => Console.log(`no zwt guard hooks installed in ${dir}`),
        TrackedHooksPath: ({ hooksPath }) =>
          Console.log(`core.hooksPath is set to ${hooksPath} (inside this repository); zwt touched nothing`),
        Declined: () => Console.log("cancelled; no hooks removed")
      })
    }).pipe(reportPlan)
).pipe(
  Command.withDescription("remove local zwt guard hooks and restore any chained hooks"),
  Command.provide(services)
)

const guardStatus = Command.make(
  "status",
  {
    path: Argument.String("path").pipe(Argument.withDescription("repo to use; default is this repo"), Argument.optional)
  },
  ({ path }) =>
    Effect.gen(function*() {
      const status = yield* statusGuard({
        path,
        cwd: process.cwd(),
        home: process.env.HOME ?? "~"
      })
      const hooksPathLine = Option.match(status.hooksPath, {
        onNone: () => "git default",
        onSome: (value) => status.trackedHooksPath ? `${value} (tracked; manual snippet only)` : value
      })
      yield* Console.log(`hooks path: ${hooksPathLine}`)
      for (const entry of status.hooks) {
        const label = Match.valueTags(entry.state, {
          Installed: ({ byteIdentical, chained }) => {
            const parts = ["installed"]
            if (chained) {parts.push("chaining existing hook")}
            if (!byteIdentical) {parts.push("modified")}
            return parts.join(", ")
          },
          Foreign: () => "foreign (not managed by zwt)",
          Absent: () => "absent"
        })
        yield* Console.log(`${entry.name}: ${label} (${entry.path})`)
      }
      if (Option.isSome(status.expectedEmail)) {
        yield* Console.log(`expected email: ${status.expectedEmail.value}`)
      }
      if (Option.isSome(status.baseBranch)) {
        yield* Console.log(`base branch: ${status.baseBranch.value}`)
      }
      if (Option.isSome(status.expectedRemote)) {
        yield* Console.log(`expected remote: ${status.expectedRemote.value}`)
      }
      yield* Console.log(`bypass env: ${status.bypassEnv}=1`)
    })
).pipe(
  Command.withDescription("show local zwt guard hook status and bypass env var"),
  Command.provide(services)
)

const guardCommand = Command.make("guard").pipe(
  Command.withDescription("optional local pre-commit and pre-push guards"),
  Command.withSubcommands([guardInstall, guardUninstall, guardStatus])
)

const doctorCommand = Command.make(
  "doctor",
  {
    all: Flag.Boolean("all").pipe(Flag.withDescription("audit every configured repo"), Flag.withDefault(false)),
    output: Flag.Literals("output", ["text", "json"]).pipe(
      Flag.withDescription("report format"),
      Flag.withDefault("text" as const)
    ),
    path: Argument.String("path").pipe(Argument.withDescription("repo to inspect; default is this repo"), Argument.optional),
    config: configFlag
  },
  ({ all, config, output, path }) =>
    runDoctor({
      all,
      output,
      path,
      cwd: process.cwd(),
      home: process.env.HOME ?? "~",
      configFile: configFile(config)
    }).pipe(reportPlan)
).pipe(Command.withDescription("audit identity, origin, hooks path and SSH command"), Command.provide(services))

const syncCommand = Command.make("sync", { config: configFlag }, ({ config }) =>
  Effect.gen(function*() {
    const rows = yield* Effect.gen(function*() {
      const found = yield* syncRepos({
        home: process.env.HOME ?? "~",
        configFile: configFile(config)
      })
      yield* Console.log(renderSyncTable(found))
      return found
    }).pipe(reportPlan)
    const failure = syncFailure(rows)
    if (failure !== undefined) {return yield* failure}
  })).pipe(
  Command.withDescription("fetch and fast-forward the base branch of every configured repo"),
  Command.provide(services)
)

const statusCommand = Command.make(
  "status",
  {
    all: Flag.Boolean("all").pipe(Flag.withDescription("list worktrees of every configured repo"), Flag.withDefault(false)),
    output: Flag.Literals("output", ["text", "json"]).pipe(
      Flag.withDescription("report format"),
      Flag.withDefault("text" as const)
    ),
    path: Argument.String("path").pipe(Argument.withDescription("repo to inspect; default is this repo"), Argument.optional),
    config: configFlag
  },
  ({ all, config, output, path }) =>
    runStatus({
      all,
      output,
      path,
      cwd: process.cwd(),
      home: process.env.HOME ?? "~",
      configFile: configFile(config),
      nowMs: Date.now()
    }).pipe(reportPlan)
).pipe(
  Command.withDescription("show branch, ahead/behind base, dirty state, and days since activity"),
  Command.provide(services)
)

const removalVerbs = (dry: boolean): RemovalVerbs => ({
  removed: dry ? "would remove" : "removed",
  deleted: dry ? "would delete branch" : "deleted branch"
})

const listCommand = Command.make(
  "list",
  {
    all: Flag.Boolean("all").pipe(
      Flag.withDescription("list worktrees of every configured repo; also the default outside a repo"),
      Flag.withDefault(false)
    ),
    output: Flag.Literals("output", ["text", "json"]).pipe(
      Flag.withDescription("report format"),
      Flag.withDefault("text" as const)
    ),
    config: configFlag
  },
  ({ all, config, output }) =>
    Effect.gen(function*() {
      const listed = yield* listScoped({
        cwd: process.cwd(),
        home: process.env.HOME ?? "~",
        configFile: configFile(config),
        all
      })
      if (output === "json") {
        yield* Console.log(renderListJson(listed.rows))
        return
      }
      yield* Console.log(listed.scope === "repo" ? renderList(listed.rows) : renderListAll(listed.rows))
    }).pipe(reportPlan)
).pipe(
  Command.withDescription("list worktrees with branch, merged and dirty"),
  Command.provide(services)
)

const pruneCommand = Command.make(
  "prune",
  {
    merged: Flag.Boolean("merged").pipe(
      Flag.withDescription("remove clean worktrees whose branch is merged into the base"),
      Flag.withDefault(false)
    ),
    deleteBranch: Flag.Boolean("delete-branch").pipe(
      Flag.withDescription("delete the local branch after removing its worktree"),
      Flag.withDefault(false)
    ),
    config: configFlag
  },
  ({ config, deleteBranch, merged }) =>
    Effect.gen(function*() {
      const items = yield* pruneMerged({
        cwd: process.cwd(),
        home: process.env.HOME ?? "~",
        configFile: configFile(config),
        merged,
        deleteBranch
      })
      yield* Console.log(renderPrune(items, removalVerbs(yield* DryRun)))
    }).pipe(reportPlan)
).pipe(Command.withDescription("remove clean worktrees merged into the base"), Command.provide(services))

const rmCommand = Command.make(
  "rm",
  {
    slug: Argument.String("slug").pipe(Argument.withDescription("task slug of the worktree to remove")),
    force: Flag.Boolean("force").pipe(
      Flag.withDescription("remove a dirty or unmerged worktree"),
      Flag.withDefault(false)
    ),
    deleteBranch: Flag.Boolean("delete-branch").pipe(
      Flag.withDescription("delete the local branch after removing its worktree"),
      Flag.withDefault(false)
    ),
    config: configFlag
  },
  ({ config, deleteBranch, force, slug }) =>
    Effect.gen(function*() {
      const result = yield* removeWorktreeBySlug({
        slug,
        cwd: process.cwd(),
        home: process.env.HOME ?? "~",
        configFile: configFile(config),
        force,
        deleteBranch
      })
      yield* Console.log(renderRemoval(result, removalVerbs(yield* DryRun)))
    }).pipe(reportPlan)
).pipe(Command.withDescription("remove one linked worktree by slug"), Command.provide(services))

const initCommand = Command.make(
  "init",
  {
    yes: Flag.Boolean("yes").pipe(
      Flag.withDescription("write zwt.toml without prompting, including an existing file"),
      Flag.withDefault(false)
    ),
    importIncludeIf: Flag.Boolean("import-includeif").pipe(
      Flag.withDescription("import the includeIf gitdir identities of your git config instead of the personal starter"),
      Flag.withDefault(false)
    ),
    name: Flag.String("name").pipe(
      Flag.withDescription("name for the starter identity when git config has no user.name"),
      Flag.optional
    ),
    email: Flag.String("email").pipe(
      Flag.withDescription("email for the starter identity when git config has no user.email"),
      Flag.optional
    ),
    config: configFlag
  },
  ({ config, email, importIncludeIf, name, yes }) =>
    Effect.gen(function*() {
      const file = configFile(config)
      const dry = yield* DryRun
      const result = yield* initConfig({
        file,
        home: process.env.HOME ?? "~",
        xdgConfigHome: process.env.XDG_CONFIG_HOME,
        yes,
        interactive: interactiveSession(),
        importIncludeIf,
        name: Option.getOrUndefined(name),
        email: Option.getOrUndefined(email)
      })
      const verb = dry ? "would write" : "wrote"
      const line = Match.valueTags(result, {
        Declined: ({ file }) => `not written ${file}`,
        Imported: ({ count, file, projects, withoutBase }) =>
          [
            `${verb} ${file} (${count} ${count === 1 ? "identity" : "identities"})`,
            ...(projects === 0 ? [] : [`note: ${projects} repo${projects === 1 ? "" : "s"} with another base got a [[project]] with its own base_branch`]),
            ...withoutBase.map((match) =>
              `note: no base_branch for ${match}: no repo there has an origin/HEAD. zwt assumes main; set base_branch if the base is another branch`
            )
          ].join("\n"),
        Starter: ({ email, file, skipped }) =>
          skipped === 0
            ? `${verb} starter ${file} (identity ${email})`
            : `${verb} starter ${file} (identity ${email})
note: ${skipped} includeIf ${skipped === 1 ? "identity" : "identities"} in your git config ${skipped === 1 ? "was" : "were"} not imported; re-run with --import-includeif to import them`
      })
      yield* Console.log(line)
      if (dry && result._tag !== "Declined") {yield* Console.log(`--- ${result.file}
${result.source.trimEnd()}
---`)}
    }).pipe(reportPlan)
).pipe(
  Command.withDescription("write zwt.toml with a personal starter, or from includeIf gitdir identities with --import-includeif"),
  Command.provide(services)
)

const pathArgument = Argument.String("path").pipe(
  Argument.withDescription("repo to use; default is this repo"),
  Argument.optional
)

const outputFlag = Flag.Literals("output", ["text", "json"]).pipe(
  Flag.withDescription("report format"),
  Flag.withDefault("text" as const)
)

const projectList = Command.make("list", { output: outputFlag, config: configFlag }, ({ config, output }) =>
  Effect.gen(function*() {
    const rows = yield* listProjects({ home: process.env.HOME ?? "~", configFile: configFile(config) })
    yield* Console.log(renderProjectRows(rows, output))
  }).pipe(reportPlan)).pipe(
  Command.withDescription("list the repos zwt knows: [[project]] entries and discovered profile repos"),
  Command.provide(services)
)

const projectShow = Command.make(
  "show",
  { path: pathArgument, output: outputFlag, config: configFlag },
  ({ config, output, path }) =>
    Effect.gen(function*() {
      yield* Console.log(
        yield* showProject({
          path,
          cwd: process.cwd(),
          home: process.env.HOME ?? "~",
          configFile: configFile(config),
          output
        })
      )
    }).pipe(reportPlan)
).pipe(Command.withDescription("show base, identity and worktrees folder of a repo"), Command.provide(services))

const projectAdd = Command.make(
  "add",
  {
    path: pathArgument,
    identity: Flag.String("identity").pipe(
      Flag.withDescription("identity key from zwt.toml; default is the one the profile gives"),
      Flag.optional
    ),
    config: configFlag
  },
  ({ config, identity, path }) =>
    Effect.gen(function*() {
      const result = yield* addProject({
        path,
        identity,
        cwd: process.cwd(),
        home: process.env.HOME ?? "~",
        configFile: configFile(config)
      })
      yield* Console.log(renderAdd(result, yield* DryRun))
    }).pipe(reportPlan)
).pipe(Command.withDescription("add a repo as a [[project]] entry"), Command.provide(services))

const projectRemove = Command.make("remove", { path: pathArgument, config: configFlag }, ({ config, path }) =>
  Effect.gen(function*() {
    const result = yield* removeProject({
      path,
      cwd: process.cwd(),
      home: process.env.HOME ?? "~",
      configFile: configFile(config)
    })
    yield* Console.log(renderRemove(result, yield* DryRun))
  }).pipe(reportPlan)).pipe(Command.withDescription("remove a repo's [[project]] entry"), Command.provide(services))

const projectImport = Command.make(
  "import",
  {
    folder: Argument.String("folder").pipe(Argument.withDescription("folder to scan for git repos")),
    identity: Flag.String("identity").pipe(
      Flag.withDescription("identity key for every repo found; default is the one each profile gives"),
      Flag.optional
    ),
    depth: Flag.Int("depth").pipe(Flag.withDescription("folder levels to scan, 1 to 8 (default 4)"), Flag.optional),
    config: configFlag
  },
  ({ config, depth, folder, identity }) =>
    Effect.gen(function*() {
      const result = yield* importProjects({
        folder,
        identity,
        depth,
        cwd: process.cwd(),
        home: process.env.HOME ?? "~",
        configFile: configFile(config)
      })
      yield* Console.log(renderImport(result, folder, yield* DryRun))
    }).pipe(reportPlan)
).pipe(
  Command.withDescription("add a [[project]] for every git repo found under a folder"),
  Command.provide(services)
)

const projectCommand = Command.make("project").pipe(
  Command.withDescription("repos zwt manages"),
  Command.withSubcommands([projectList, projectShow, projectAdd, projectRemove, projectImport])
)


const pathCommand = Command.make(
  "path",
  {
    slug: Argument.String("slug").pipe(Argument.withDescription("task slug of an existing worktree")),
    config: configFlag
  },
  ({ config, slug }) =>
    worktreePathForSlug({
      slug,
      cwd: process.cwd(),
      configFile: configFile(config)
    }).pipe(Effect.flatMap((path) => Console.log(path)))
).pipe(
  Command.withDescription("print the absolute path of the worktree for <slug>"),
  Command.provide(services)
)

const shellInitCommand = Command.make(
  "shell-init",
  {
    shell: Argument.Literals("shell", shellKinds).pipe(
      Argument.withDescription("shell that will load the function: zsh or bash")
    )
  },
  ({ shell }) => Console.log(renderShellInit(shell).trimEnd())
).pipe(Command.withDescription("print the shell function that adds zwt cd <slug>"))

const cdCommand = Command.make(
  "cd",
  {
    slug: Argument.String("slug").pipe(
      Argument.withDescription("task slug of the worktree; needs the shell function from zwt shell-init"),
      Argument.optional
    )
  },
  () =>
    Console.error(cdNeedsShellFunction).pipe(Effect.andThen(Effect.sync(() => {
      process.exitCode = 1
    })))
).pipe(Command.withDescription("change directory to a worktree; needs the shell function from zwt shell-init"))

const logCommand = Command.make("log", { config: configFlag }, () => showLog.pipe(reportPlan)).pipe(
  Command.withDescription("show recent local write actions"),
  Command.provide(services)
)

export interface UserCommand {
  readonly command: string
  readonly description: string
}

export const walkUserCommands = (root: Command.Command.Any): ReadonlyArray<UserCommand> => {
  const walk = (current: Command.Command.Any, prefix: string): ReadonlyArray<UserCommand> =>
    current.subcommands.flatMap((group) =>
      group.commands.flatMap((child) => {
        if (child.unlisted) {return []}
        const command = prefix.length === 0 ? child.name : `${prefix} ${child.name}`
        return [{ command, description: child.description ?? "" }, ...walk(child, command)]
      })
    )
  return walk(root, "")
}

export const zwt = Command.make("zwt").pipe(
  Command.withDescription("git worktree helper"),
  Command.withSubcommands([
    configCommand,
    newCommand,
    openCommand,
    agentCommand,
    identityCommand,
    guardCommand,
    doctorCommand,
    syncCommand,
    statusCommand,
    initCommand,
    listCommand,
    pruneCommand,
    rmCommand,
    pathCommand,
    cdCommand,
    shellInitCommand,
    projectCommand,
    logCommand
  ]),
  Command.withGlobalFlags([DryRun])
)

export const run = Command.run(zwt, { version: pkg.version })
