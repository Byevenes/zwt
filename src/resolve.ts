import { realpathSync } from "node:fs"
import { Option } from "effect"
import type { ZwtConfig } from "./services/Config.ts"

export const defaults = { base_branch: "main", branch_prefix: "", worktrees_dir: "worktrees", scratch_dir: ".scratch" } as const

/** Expands a leading `~` so the same zwt.toml works on any machine. */
export const expandHome = (path: string, home: string): string =>
  path === "~" ? home : path.startsWith("~/") ? `${home}${path.slice(1)}` : path

const trimSlash = (path: string) => path.replace(/\/+$/, "")

/** `match` is a folder, optionally ending in `/**`; it matches that folder and everything under it. */
export const profileRoot = (match: string, home: string): string =>
  trimSlash(expandHome(match, home).replace(/\/\*\*$/, ""))

const isUnder = (path: string, root: string) => path === root || path.startsWith(`${root}/`)

const realPrefixes = new Map<string, string | undefined>()

/**
 * `realpath` of one absolute prefix, remembered for the rest of the process. A missing folder is remembered as missing:
 * on macOS a lookup under an automounted folder such as `/home` costs milliseconds each time.
 */
const realPrefix = (prefix: string): string | undefined => {
  if (realPrefixes.has(prefix)) {return realPrefixes.get(prefix)}
  let real: string | undefined
  try {
    real = trimSlash(realpathSync.native(prefix)) || "/"
  } catch {
    real = undefined
  }
  realPrefixes.set(prefix, real)
  return real
}

/**
 * Resolves symlinks in the longest prefix of `path` that exists, then appends the rest.
 * On macOS `/tmp` and `/var` point into `/private`, and git prints the resolved repo root,
 * so a profile written with the unresolved path has to be resolved the same way (docs/adr/0004).
 * A relative path, or one with no existing prefix besides `/`, comes back unchanged.
 */
export const canonicalPath = (path: string): string => {
  if (!path.startsWith("/")) {return path}
  const parts = path.split("/").filter((part) => part.length > 0)
  let resolved = "/"
  for (let i = 0; i < parts.length; i++) {
    const real = realPrefix(`/${parts.slice(0, i + 1).join("/")}`)
    if (real === undefined) {return [resolved === "/" ? "" : resolved, ...parts.slice(i)].join("/")}
    resolved = real
  }
  return resolved
}

export interface NewFlags {
  readonly base: Option.Option<string>
  readonly prefix: Option.Option<string>
  readonly email: Option.Option<string>
  readonly identity: Option.Option<string>
}

export interface Identity {
  readonly name: string
  readonly email: string
  readonly sshKey?: string
}

/** A resolved identity, an unknown `--identity` name, or nothing to apply. */
export type IdentityResolution =
  | { readonly _tag: "Resolved"; readonly identity: Identity }
  | { readonly _tag: "Unresolved" }
  | { readonly _tag: "Unknown"; readonly name: string }

export type BranchNameError =
  | { readonly _tag: "TicketMissing"; readonly pattern: string }
  | { readonly _tag: "Empty" }

export interface NewPlan {
  readonly branch: string
  readonly branchError?: BranchNameError
  readonly base: string
  readonly worktreePath: string
  readonly scratchDir: string
  readonly identity: IdentityResolution
}

const pick = <A>(...candidates: ReadonlyArray<A | undefined>): A | undefined => candidates.find((c) => c !== undefined)

const mailboxName = (email: string): string => {
  const local = email.slice(0, email.indexOf("@"))
  return local.length > 0 ? local : email
}

/** Both sides go through `canonicalPath`, so `/tmp/x` and `/private/tmp/x` select the same profile. */
const matchesFor = (config: ZwtConfig, repoRoot: string, home: string) => {
  const repo = canonicalPath(repoRoot)
  const project = (config.project ?? []).find((p) => {
    const path = trimSlash(expandHome(p.path, home))
    return path === repoRoot || canonicalPath(path) === repo
  })
  const profile = (config.profile ?? [])
    .map((p) => ({ p, root: profileRoot(p.match, home) }))
    .map(({ p, root }) => ({ p, root, real: canonicalPath(root) }))
    .filter(({ real, root }) => isUnder(repoRoot, root) || isUnder(repo, real))
    .sort((a, b) => b.real.length - a.real.length)[0]?.p
  return { profile, project }
}

/** `--email` / `--identity` > `[[project]]` > deepest `[[profile]]`. */
export const resolveIdentity = (options: {
  readonly config: ZwtConfig
  readonly repoRoot: string
  readonly home: string
  readonly flags: Pick<NewFlags, "email" | "identity">
}): IdentityResolution => {
  const { config, flags, home } = options
  const repoRoot = trimSlash(options.repoRoot)
  const { profile, project } = matchesFor(config, repoRoot, home)
  const flagIdentity = Option.getOrUndefined(flags.identity)
  const flagEmail = Option.getOrUndefined(flags.email)
  if (flagIdentity !== undefined && config.identity[flagIdentity] === undefined) {
    return { _tag: "Unknown", name: flagIdentity }
  }

  const identityKey = pick(flagIdentity, project?.identity, profile?.identity)
  const named = identityKey === undefined ? undefined : config.identity[identityKey]
  if (named !== undefined) {
    const email = flagIdentity !== undefined ? (flagEmail ?? named.email) : pick(flagEmail, project?.email, named.email)
    const identity: Identity = named.ssh_key === undefined
      ? { name: named.name, email: email ?? named.email }
      : { name: named.name, email: email ?? named.email, sshKey: named.ssh_key }
    return { _tag: "Resolved", identity }
  }
  if (flagEmail !== undefined) {return { _tag: "Resolved", identity: { name: mailboxName(flagEmail), email: flagEmail } }}
  return { _tag: "Unresolved" }
}

/** Deepest matching profile's `expect_remote`, or nothing. The project table has no such key. */
export const resolveExpectRemote = (options: {
  readonly config: ZwtConfig
  readonly repoRoot: string
  readonly home: string
}): string | undefined => matchesFor(options.config, trimSlash(options.repoRoot), options.home).profile?.expect_remote

/** A known `--identity`, else `[[project]]`, else the deepest profile. An unknown `--identity`, or an email-only resolution, has none. */
export const resolveIdentityKey = (options: {
  readonly config: ZwtConfig
  readonly repoRoot: string
  readonly home: string
  readonly flags: Pick<NewFlags, "identity">
}): string | undefined => {
  const { config, flags, home } = options
  const repoRoot = trimSlash(options.repoRoot)
  const flagIdentity = Option.getOrUndefined(flags.identity)
  if (flagIdentity !== undefined) {return config.identity[flagIdentity] === undefined ? undefined : flagIdentity}
  const { profile, project } = matchesFor(config, repoRoot, home)
  const identityKey = pick(project?.identity, profile?.identity)
  return identityKey !== undefined && config.identity[identityKey] !== undefined ? identityKey : undefined
}

export interface RemoteIdentityClash {
  readonly pattern: string
  readonly required: string
  readonly actual: string
}

/**
 * `pattern` is a case-sensitive substring of the origin URL, not a glob (`*` is literal).
 * `github.com/other-org/` matches `https://github.com/other-org/app.git` and does not match
 * `git@github.com:other-org/app.git` (the colon is a different character). The longest match
 * wins. Equal lengths keep the earlier `[[remote]]`.
 */
export const matchingRemote = (
  remotes: ZwtConfig["remote"],
  origin: string
): { readonly pattern: string; readonly identity: string } | undefined => {
  let best: { readonly pattern: string; readonly identity: string } | undefined
  for (const remote of remotes ?? []) {
    if (remote.pattern.length === 0 || !origin.includes(remote.pattern)) {continue}
    if (best === undefined || remote.pattern.length > best.pattern.length) {best = remote}
  }
  return best
}

/**
 * A clash is the winning `[[remote]]` requiring a different identity than the resolved one.
 * Named resolutions compare keys. Email-only resolutions compare that email with the
 * required identity's email; a required identity without an email is not a clash.
 * An unresolved identity clashes with any matching rule. No origin, no rules, or no match is not a clash.
 */
export const remoteIdentityClash = (options: {
  readonly config: ZwtConfig
  readonly origin: string | undefined
  readonly identityKey: string | undefined
  readonly email: string | undefined
}): RemoteIdentityClash | undefined => {
  if (options.origin === undefined) {return undefined}
  const match = matchingRemote(options.config.remote, options.origin)
  if (match === undefined) {return undefined}
  if (options.identityKey !== undefined) {
    if (options.identityKey === match.identity) {return undefined}
    return { pattern: match.pattern, required: match.identity, actual: options.identityKey }
  }
  if (options.email !== undefined) {
    const requiredEmail = options.config.identity[match.identity]?.email
    if (requiredEmail === undefined || requiredEmail === options.email) {return undefined}
    return { pattern: match.pattern, required: match.identity, actual: options.email }
  }
  return { pattern: match.pattern, required: match.identity, actual: "(unresolved)" }
}

/** `[[project]]` > deepest `[[profile]]` > `main`. Same base `zwt new` uses when `--base` is absent. */
export const resolveBase = (options: {
  readonly config: ZwtConfig
  readonly repoRoot: string
  readonly home: string
}): string => {
  const repoRoot = trimSlash(options.repoRoot)
  const { profile, project } = matchesFor(options.config, repoRoot, options.home)
  return pick(project?.base_branch, profile?.base_branch) ?? defaults.base_branch
}

/** Where `resolveBase` got its answer: the `[[project]]`, the deepest `[[profile]]`, or the built-in default. */
export const resolveBaseSource = (options: {
  readonly config: ZwtConfig
  readonly repoRoot: string
  readonly home: string
}): "project" | "profile" | "default" => {
  const { profile, project } = matchesFor(options.config, trimSlash(options.repoRoot), options.home)
  return project?.base_branch !== undefined ? "project" : profile?.base_branch !== undefined ? "profile" : "default"
}

/** Deepest matching profile's prefix, or none. The project table has no prefix. */
export const resolvePrefix = (options: {
  readonly config: ZwtConfig
  readonly repoRoot: string
  readonly home: string
}): string => {
  const { profile } = matchesFor(options.config, trimSlash(options.repoRoot), options.home)
  return profile?.branch_prefix ?? defaults.branch_prefix
}

export type GuardHookName = "pre-commit" | "pre-push"

export const defaultGuards: ReadonlyArray<GuardHookName> = ["pre-commit", "pre-push"]

export const resolveGuards = (options: {
  readonly config: ZwtConfig
  readonly repoRoot: string
  readonly home: string
}): ReadonlyArray<GuardHookName> => {
  const { profile } = matchesFor(options.config, trimSlash(options.repoRoot), options.home)
  if (profile?.guards === undefined || profile.guards.length === 0) {return defaultGuards}
  const seen = new Set<GuardHookName>()
  const unique: Array<GuardHookName> = []
  for (const name of profile.guards) {
    if (!seen.has(name)) {
      seen.add(name)
      unique.push(name)
    }
  }
  return unique
}

/**
 * Walk `relative` from `start`. Skip empty segments and `.`.
 * Drop a `..` whose canonical result would leave `limit`. Other segments append.
 */
const clampRelative = (start: string, relative: string, limit: string): string => {
  let current = start
  for (const segment of relative.split("/")) {
    if (segment.length === 0 || segment === ".") {continue}
    if (segment === "..") {
      const next = current.slice(0, current.lastIndexOf("/")) || "/"
      if (!isUnder(canonicalPath(next), limit)) {continue}
      current = next
      continue
    }
    current = current === "/" ? `/${segment}` : `${current}/${segment}`
  }
  return current
}

/**
 * `<worktrees_dir>/<repo>/<slug>`, the folder `zwt new` creates.
 * The directory is `[[project]]`, then the deepest matching profile, then the global key, then `worktrees`.
 * A broader profile does not fill a missing key.
 * A relative value is joined under the repo parent. When a profile matches, `..` that would leave that profile's root is dropped.
 * An absolute path, or a leading `~`, is used as written after `~` expansion.
 */
export const resolveWorktreePath = (options: {
  readonly config: ZwtConfig
  readonly repoRoot: string
  readonly home: string
  readonly slug: string
}): string => {
  const repoRoot = trimSlash(options.repoRoot)
  const { profile, project } = matchesFor(options.config, repoRoot, options.home)
  const raw = pick(project?.worktrees_dir, profile?.worktrees_dir, options.config.worktrees_dir) ?? defaults.worktrees_dir
  const dir = expandHome(raw, options.home)
  const parent = repoRoot.slice(0, repoRoot.lastIndexOf("/")) || "/"
  const repoName = repoRoot.slice(repoRoot.lastIndexOf("/") + 1)
  let root: string
  if (dir.startsWith("/")) {
    root = trimSlash(dir)
  } else if (profile === undefined) {
    root = `${parent === "/" ? "" : parent}/${trimSlash(dir)}`
  } else {
    const limited = clampRelative(parent, dir, canonicalPath(profileRoot(profile.match, options.home)))
    root = limited === "/" ? "" : trimSlash(limited)
  }
  return `${root}/${repoName}/${options.slug}`
}

/**
 * Regular expression anchored at the start of the slug.
 * `*` is a quantifier here, not a glob. `[[remote]].pattern` stays a substring.
 * Undefined when `pattern` is not a valid RegExp.
 */
export const compileTicketPattern = (pattern: string): RegExp | undefined => {
  try {
    return new RegExp(`^(?:${pattern})`)
  } catch {
    return undefined
  }
}

const splitTicket = (slug: string, pattern: string): { readonly ticket: string; readonly rest: string } | undefined => {
  const compiled = compileTicketPattern(pattern)
  if (compiled === undefined) {return undefined}
  const match = compiled.exec(slug)
  if (match === null || match[0].length === 0) {return undefined}
  return { ticket: match[0], rest: slug.slice(match[0].length).replace(/^[-_]/, "") }
}

const isJoiner = (text: string) => text === "-" || text === "_" || text === "/"

type TemplatePiece =
  | { readonly _tag: "lit"; readonly text: string }
  | { readonly _tag: "ph"; readonly name: "ticket" | "slug" | "prefix" }

/** Drops an empty placeholder and one adjacent literal that is exactly `-`, `_`, or `/`. */
const fillTemplate = (
  template: string,
  values: { readonly ticket: string; readonly slug: string; readonly prefix: string }
): string => {
  const pieces: Array<TemplatePiece> = []
  const pattern = /\{(ticket|slug|prefix)\}/g
  let last = 0
  for (const match of template.matchAll(pattern)) {
    const index = match.index
    if (index === undefined) {continue}
    if (index > last) {pieces.push({ _tag: "lit", text: template.slice(last, index) })}
    const name = match[1]
    if (name === "ticket" || name === "slug" || name === "prefix") {pieces.push({ _tag: "ph", name })}
    last = index + match[0].length
  }
  if (last < template.length) {pieces.push({ _tag: "lit", text: template.slice(last) })}

  const drop = new Set<number>()
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i]
    if (piece === undefined || piece._tag !== "ph" || values[piece.name] !== "") {continue}
    drop.add(i)
    const prev = pieces[i - 1]
    const next = pieces[i + 1]
    if (prev?._tag === "lit" && isJoiner(prev.text)) {drop.add(i - 1)}
    else if (next?._tag === "lit" && isJoiner(next.text)) {drop.add(i + 1)}
  }

  let branch = ""
  for (let i = 0; i < pieces.length; i++) {
    if (drop.has(i)) {continue}
    const piece = pieces[i]
    if (piece === undefined) {continue}
    branch += piece._tag === "lit" ? piece.text : values[piece.name]
  }
  return branch
}

const nameBranch = (options: {
  readonly slug: string
  readonly prefix: string
  readonly template: string | undefined
  readonly pattern: string | undefined
}): { readonly _tag: "Ready"; readonly branch: string } | BranchNameError => {
  const { pattern, prefix, slug, template } = options
  if (template === undefined) {return { _tag: "Ready", branch: `${prefix}${slug}` }}
  if (!template.includes("{ticket}")) {
    const branch = fillTemplate(template, { ticket: "", slug, prefix })
    return branch.length === 0 ? { _tag: "Empty" } : { _tag: "Ready", branch }
  }
  if (pattern === undefined || pattern.length === 0) {return { _tag: "TicketMissing", pattern: "" }}
  const split = splitTicket(slug, pattern)
  if (split === undefined) {return { _tag: "TicketMissing", pattern }}
  const branch = fillTemplate(template, { ticket: split.ticket, slug: split.rest, prefix })
  return branch.length === 0 ? { _tag: "Empty" } : { _tag: "Ready", branch }
}

export type LaunchKind = "open" | "agent"

export const launchCommandKey = (kind: LaunchKind): "open_command" | "agent_command" => {
  switch (kind) {
    case "open":
      return "open_command"
    case "agent":
      return "agent_command"
    default: {
      const exhaustive: never = kind
      return exhaustive
    }
  }
}

/**
 * Only the deepest matching profile is consulted, same as `branch_prefix`:
 * a broader profile does not fill a missing `open_command` or `agent_command`.
 */
export const resolveLaunchCommand = (options: {
  readonly config: ZwtConfig
  readonly repoRoot: string
  readonly home: string
  readonly kind: LaunchKind
}): string | undefined => {
  const profile = matchesFor(options.config, trimSlash(options.repoRoot), options.home).profile
  if (profile === undefined) {return undefined}
  switch (options.kind) {
    case "open":
      return profile.open_command
    case "agent":
      return profile.agent_command
    default: {
      const exhaustive: never = options.kind
      return exhaustive
    }
  }
}

/** Executable plus whitespace-separated arguments. No quotes and no shell. */
export const splitCommand = (command: string): ReadonlyArray<string> =>
  command.trim().split(/\s+/).filter((part) => part.length > 0)

/** Split on whitespace. No quotes and no shell. `open` appends the worktree path; `agent` does not. */
export const launchArgv = (command: string, kind: LaunchKind, worktreePath: string): ReadonlyArray<string> => {
  const argv = splitCommand(command)
  switch (kind) {
    case "open":
      return [...argv, worktreePath]
    case "agent":
      return argv
    default: {
      const exhaustive: never = kind
      return exhaustive
    }
  }
}

const quoteArg = (arg: string): string => /[\s"]/.test(arg) ? JSON.stringify(arg) : arg

/** Text shown before the process runs. `agent` includes the working directory because it is not an argument. */
export const formatLaunch = (kind: LaunchKind, argv: ReadonlyArray<string>, cwd: string): string => {
  const command = argv.map(quoteArg).join(" ")
  switch (kind) {
    case "open":
      return command
    case "agent":
      return `(cwd ${quoteArg(cwd)}) ${command}`
    default: {
      const exhaustive: never = kind
      return exhaustive
    }
  }
}

export interface BootstrapPlan {
  readonly copyFiles: ReadonlyArray<string>
  readonly postCreate: ReadonlyArray<string>
}

/**
 * `copy_files` and `post_create` use the same pick as the other keys.
 * A present `[[project]]` array replaces the deepest profile, including `[]`.
 * Absent on both copies nothing and runs nothing.
 */
export const resolveBootstrap = (options: {
  readonly config: ZwtConfig
  readonly repoRoot: string
  readonly home: string
}): BootstrapPlan => {
  const { profile, project } = matchesFor(options.config, trimSlash(options.repoRoot), options.home)
  return {
    copyFiles: pick(project?.copy_files, profile?.copy_files) ?? [],
    postCreate: pick(project?.post_create, profile?.post_create) ?? []
  }
}

/** Pure resolution for `zwt new`: `--flag` > `[[project]]` > `[[profile]]` (deepest match) > defaults. */
export const resolveNew = (options: {
  readonly config: ZwtConfig
  readonly repoRoot: string
  readonly slug: string
  readonly home: string
  readonly flags: NewFlags
}): NewPlan => {
  const { config, flags, home, slug } = options
  const repoRoot = trimSlash(options.repoRoot)
  const { profile } = matchesFor(config, repoRoot, home)
  const flaggedBase = Option.getOrUndefined(flags.base)
  const flagPrefix = Option.getOrUndefined(flags.prefix)
  const base = flaggedBase !== undefined ? flaggedBase : resolveBase({ config, repoRoot, home })
  const prefix = flagPrefix !== undefined ? flagPrefix : resolvePrefix({ config, repoRoot, home })
  const identity = resolveIdentity({ config, repoRoot, home, flags })
  const named = nameBranch({
    slug,
    prefix,
    template: flagPrefix === undefined ? profile?.branch_template : undefined,
    pattern: profile?.ticket_pattern
  })

  const plan: NewPlan = {
    branch: named._tag === "Ready" ? named.branch : "",
    base,
    worktreePath: resolveWorktreePath({ config, repoRoot, home, slug }),
    scratchDir: config.scratch_dir ?? defaults.scratch_dir,
    identity
  }
  if (named._tag === "Ready") {return plan}
  return { ...plan, branchError: named }
}

/** A name in `candidates` that equals `name` ignoring letter case but is not `name` itself. */
export const caseVariant = (name: string, candidates: ReadonlyArray<string>): string | undefined =>
  candidates.find((candidate) => candidate !== name && candidate.toLowerCase() === name.toLowerCase())

const slugSegment = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/

/** One to four `/` segments. Each segment starts with a letter, digit, or `_`, and does not contain `..` or end in `.` or `.lock`. */
export const isValidSlug = (slug: string): boolean => {
  if (slug.length === 0 || slug.startsWith("/") || slug.endsWith("/") || slug.includes("\\") || slug.includes("//")) {
    return false
  }
  const segments = slug.split("/")
  return segments.length <= 4 && segments.every((segment) =>
    slugSegment.test(segment) && !segment.includes("..") && !segment.endsWith(".") && !segment.endsWith(".lock")
  )
}
