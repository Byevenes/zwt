import { describe, expect, it } from "@effect/vitest"
import { Option, Schema } from "effect"
import { hostile, lower, slugChars, word } from "./arbitraries.ts"
import {
  expandHome,
  formatLaunch,
  isValidSlug,
  launchArgv,
  matchingRemote,
  profileRoot,
  remoteIdentityClash,
  resolveIdentity,
  resolveNew,
  resolveWorktreePath
} from "../src/resolve.ts"
import type { ZwtConfig } from "../src/services/Config.ts"

const home = "/home/jane"
const none = {
  base: Option.none<string>(),
  prefix: Option.none<string>(),
  email: Option.none<string>(),
  identity: Option.none<string>()
}
const identities = { a: { name: "A", email: "a@example.com" }, b: { name: "B", email: "b@example.com" }, c: { name: "C", email: "c@example.com" } }

const hostileSlugs = ["", "../x", "a/../b", "/abs", "a//b", "a/", "feat/.hidden", "x.lock", "foo.", String.raw`a\b`, "a/b/c/d/e"]

describe("slug and worktree path (path traversal)", () => {
  it("rejects a slug that would leave the repo folder", () => {
    for (const slug of hostileSlugs) {expect(isValidSlug(slug)).toBe(false)}
    expect(isValidSlug("a/b/c/d")).toBe(true)
    expect(isValidSlug("fix-login_2.1")).toBe(true)
  })

  it.prop("a slug isValidSlug accepts resolves under the repo folder and has no .. segment", { slug: word(hostile, { min: 0, max: 8 }) }, ({ slug: chars }) => {
    const slug = chars.join("")
    if (!isValidSlug(slug)) {return}
    const config: ZwtConfig = { version: 1, identity: {} }
    const path = resolveWorktreePath({ config, repoRoot: "/srv/other/tool", home, slug })
    const prefix = "/srv/other/worktrees/tool/"
    expect(path.startsWith(prefix)).toBe(true)
    expect(path.slice(prefix.length)).toBe(slug)
    expect(path.split("/")).not.toContain("..")
    expect(path).not.toContain("//")
  })

  it.prop("resolveWorktreePath always ends in <repo>/<slug>, and trailing slashes on the repo do not change it", {
    repo: word(lower, { min: 1, max: 6 }),
    parents: word(lower, { min: 1, max: 4 }),
    slug: word(slugChars, { min: 1, max: 8 }),
    slashes: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
    dir: Schema.Literals(["worktrees", "wt/nested", "~/trees", "/abs/trees", "rel/"])
  }, ({ dir, parents, repo, slashes, slug: slugChars_ }) => {
    const slug = slugChars_.join("")
    const repoRoot = `/home/jane/${parents.join("")}/${repo.join("")}`
    const config: ZwtConfig = { version: 1, identity: {}, worktrees_dir: dir }
    const path = resolveWorktreePath({ config, repoRoot, home, slug })
    expect(path.endsWith(`/${repo.join("")}/${slug}`)).toBe(true)
    expect(path).not.toContain("//")
    const sloppy = resolveWorktreePath({ config, repoRoot: repoRoot + "/".repeat(slashes), home, slug })
    expect(sloppy).toBe(path)
    expect(path.startsWith("/")).toBe(true)
  })
})

describe("profile roots", () => {
  it.prop("profileRoot has no trailing slash, expands ~ once, and ignores a trailing /**", {
    segments: word(["a", "b", "c", "work", "x"], { min: 1, max: 4 }),
    tilde: Schema.Boolean,
    glob: Schema.Boolean,
    slashes: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 }))
  }, ({ glob, segments, slashes, tilde }) => {
    const folder = (tilde ? "~/" : "/srv/") + segments.join("/")
    const match = folder + "/".repeat(slashes) + (glob ? "/**" : "")
    const root = profileRoot(match, home)
    expect(root.endsWith("/")).toBe(false)
    expect(root).toBe(profileRoot(folder, home))
    expect(root).toBe(expandHome(folder, home))
    expect(profileRoot(`${root}/**`, home)).toBe(root)
    if (tilde) {expect(root.startsWith(`${home}/`)).toBe(true)}
  })

  it.prop("the deepest matching profile decides the identity, whatever the order in the file", {
    depth: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 })),
    extra: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 })),
    rotate: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })),
    reversed: Schema.Boolean,
    trailing: Schema.Boolean
  }, ({ depth, extra, reversed, rotate, trailing }) => {
    const keys = ["a", "b", "c"] as const
    const folders = Array.from({ length: depth }, (_, i) => `~/p${"/n".repeat(i)}`)
    const profiles = folders.map((folder, i) => ({ match: `${folder}/**`, identity: keys[i] ?? "a" }))
    const spun = profiles.map((_, i) => profiles[(i + rotate) % profiles.length]).filter((p) => p !== undefined)
    const ordered = reversed ? [...spun].reverse() : spun
    const config: ZwtConfig = { version: 1, identity: identities, profile: ordered }
    const repoRoot = `${home}/p${"/n".repeat(depth - 1)}${"/leaf".repeat(extra)}${trailing ? "/" : ""}`
    const resolved = resolveIdentity({ config, repoRoot, home, flags: none })
    expect(resolved).toEqual({ _tag: "Resolved", identity: identities[keys[depth - 1] ?? "a"] })
    const again = resolveIdentity({ config, repoRoot, home, flags: none })
    expect(again).toEqual(resolved)
  })

  it.prop("a repo outside every profile resolves to nothing", {
    leaf: word(lower, { min: 1, max: 5 })
  }, ({ leaf }) => {
    const config: ZwtConfig = { version: 1, identity: identities, profile: [{ match: "~/p/**", identity: "a" }] }
    const outside = `${home}/pp/${leaf.join("")}`
    expect(resolveIdentity({ config, repoRoot: outside, home, flags: none })).toEqual({ _tag: "Unresolved" })
  })
})

describe("origin remote rules", () => {
  const originParts = ["github.com", ":", "/", "acme", "app", ".git", "other-org", "x"] as const

  it.prop("matchingRemote returns the longest substring match, the earliest among equals, and nothing otherwise", {
    origin: word(originParts, { min: 1, max: 6 }),
    patterns: Schema.Array(word(originParts, { min: 0, max: 4 })).check(Schema.isMaxLength(5))
  }, ({ origin: originParts_, patterns }) => {
    const origin = originParts_.join("")
    const remotes = patterns.map((pattern, i) => ({ pattern: pattern.join(""), identity: `id${i}`}))
    const winner = matchingRemote(remotes, origin)
    const hits = remotes.filter((r) => r.pattern.length > 0 && origin.includes(r.pattern))
    if (hits.length === 0) {
      expect(winner).toBeUndefined()
      return
    }
    const longest = Math.max(...hits.map((r) => r.pattern.length))
    expect(winner).toBe(hits.find((r) => r.pattern.length === longest))
  })

  it.prop("remoteIdentityClash is empty when the resolved identity is the required one, and names both otherwise", {
    pick: Schema.Literals(["a", "b", "c"]),
    required: Schema.Literals(["a", "b", "c"])
  }, ({ pick, required }) => {
    const config: ZwtConfig = { version: 1, identity: identities, remote: [{ pattern: "github.com/acme/", identity: required }] }
    const origin = "https://github.com/acme/app.git"
    const clash = remoteIdentityClash({ config, origin, identityKey: pick, email: undefined })
    if (pick === required) {
      expect(clash).toBeUndefined()
    } else {
      expect(clash).toEqual({ pattern: "github.com/acme/", required, actual: pick })
    }
    expect(remoteIdentityClash({ config, origin: undefined, identityKey: pick, email: undefined })).toBeUndefined()
    expect(remoteIdentityClash({ config, origin: "https://example.com/x.git", identityKey: pick, email: undefined })).toBeUndefined()
  })
})

describe("zwt new plan", () => {
  it.prop("without a template the branch is prefix + slug, and the plan is deterministic", {
    prefix: word(["f", "e", "a", "t", "/"], { min: 0, max: 5 }),
    slug: word(slugChars, { min: 1, max: 8 }),
    flagged: Schema.Boolean
  }, ({ flagged, prefix: prefixChars, slug: slugParts }) => {
    const prefix = prefixChars.join("")
    const slug = slugParts.join("")
    const config: ZwtConfig = {
      version: 1,
      identity: identities,
      profile: [{ match: "~/p/**", identity: "a", branch_prefix: "profile/" }]
    }
    const flags = flagged ? { ...none, prefix: Option.some(prefix) } : none
    const options = { config, repoRoot: `${home}/p/app`, slug, home, flags }
    const plan = resolveNew(options)
    expect(plan.branch).toBe(`${flagged ? prefix : "profile/"}${slug}`)
    expect(plan.branchError).toBeUndefined()
    expect(resolveNew(options)).toEqual(plan)
  })

  it.prop("a ticket-first template keeps the ticket and never leaves a dangling joiner", {
    key: word(["A", "B", "E", "N", "G"], { min: 1, max: 4 }),
    number: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 9999 })),
    rest: word(["f", "i", "x", "-", "_"], { min: 0, max: 6 }),
    joiner: Schema.Literals(["-", "_", "/"])
  }, ({ joiner, key, number, rest }) => {
    const ticket = `${key.join("")}-${number}`
    const tail = rest.join("").replace(/^[-_]+/, "")
    const slug = tail.length === 0 ? ticket : `${ticket}-${tail}`
    const config: ZwtConfig = {
      version: 1,
      identity: identities,
      profile: [{ match: "~/p/**", identity: "a", ticket_pattern: String.raw`[A-Z]+-\d+`, branch_template: `{ticket}${joiner}{slug}` }]
    }
    const plan = resolveNew({ config, repoRoot: `${home}/p/app`, slug, home, flags: none })
    expect(plan.branchError).toBeUndefined()
    expect(plan.branch.startsWith(ticket)).toBe(true)
    if (tail.length === 0) {expect(plan.branch).toBe(ticket)}
    else {expect(plan.branch).toBe(`${ticket}${joiner}${tail}`)}
  })
})

describe("launch command", () => {
  it.prop("argv parts are never empty or spaced, open appends the path last, agent does not", {
    command: word(["code", "-n", "  ", "\t", "--wait", "x"], { min: 1, max: 6 }),
    path: word(["a", "b", " ", "/", "\""], { min: 1, max: 5 })
  }, ({ command: commandParts, path: pathParts }) => {
    const command = commandParts.join("")
    if (command.trim().length === 0) {return}
    const path = pathParts.join("")
    const open = launchArgv(command, "open", path)
    const agent = launchArgv(command, "agent", path)
    expect(open.at(-1)).toBe(path)
    expect(open.slice(0, -1)).toEqual(agent)
    for (const part of agent) {
      expect(part.length).toBeGreaterThan(0)
      expect(/\s/.test(part)).toBe(false)
    }
    expect(formatLaunch("open", open, path)).toContain(agent.join(" "))
  })
})
