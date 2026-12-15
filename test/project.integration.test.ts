import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Schema } from "effect"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const root = realpathSync(mkdtempSync(join(tmpdir(), "zwt-project-")))
const home = join(root, "home")
const client = join(root, "clients", "cliente-a")
const web = join(client, "backends", "repos", "web")
const loose = join(client, "guides")
const stray = join(root, "elsewhere", "stray")
const config = join(root, "zwt.toml")
const main = new URL("../src/main.ts", import.meta.url).pathname
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")))
const runEnv = {
  ...env,
  HOME: home,
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_STATE_HOME: join(home, ".local", "state"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: join(home, ".gitconfig")
}
const git = (cwd: string, ...args: Array<string>) => execFileSync("git", args, { cwd, env: runEnv, encoding: "utf8" }).trim()
const zwt = (...args: Array<string>) => spawnSync(process.execPath, [main, ...args, "--config", config], { cwd: root, env: runEnv, encoding: "utf8" })
const initRepo = (path: string) => {
  mkdirSync(path, { recursive: true })
  git(path, "init", "-q", "-b", "main")
  git(path, "-c", "user.name=Jane", "-c", "user.email=jane@example.com", "commit", "-q", "--allow-empty", "-m", "init")
}
const Listing = Schema.Struct({
  version: Schema.Number,
  projects: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      present: Schema.Boolean,
      base: Schema.NullOr(Schema.String),
      identity: Schema.NullOr(Schema.String),
      source: Schema.String
    })
  )
})
const Shown = Schema.Struct({
  version: Schema.Number,
  path: Schema.String,
  base: Schema.String,
  identity: Schema.NullOr(Schema.String),
  source: Schema.String,
  worktrees: Schema.String
})
const decodeListing = Schema.decodeUnknownSync(Listing)
const decodeShown = Schema.decodeUnknownSync(Shown)
const baseConfig = [
  "version = 1",
  "[identity.work]",
  'name = "Jane Doe"',
  'email = "jane@example.com"',
  "[[profile]]",
  `match = "${client}/**"`,
  'identity = "work"',
  'base_branch = "main"'
].join("\n")
const reset = () => writeFileSync(config, `${baseConfig}\n`)
const text = () => readFileSync(config, "utf8")

beforeAll(() => {
  mkdirSync(home, { recursive: true })
  for (const repo of [web, loose, stray]) {initRepo(repo)}
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("zwt project add / remove (real git, temp HOME)", () => {
  it("adds a repo with the identity its profile gives, and a second add changes nothing", () => {
    reset()
    const first = zwt("project", "add", web)
    expect(first.status).toBe(0)
    expect(first.stdout).toContain(`added ${web} (identity work)`)
    expect(text()).toContain("[[project]]")
    expect(text()).toContain(`path = "${web}"`)
    const saved = text()
    const second = zwt("project", "add", web)
    expect(second.status).toBe(0)
    expect(second.stdout).toContain(`exists ${web} (identity work)`)
    expect(text()).toBe(saved)
  })

  it("changes the identity of an existing entry only when asked", () => {
    reset()
    writeFileSync(config, `${baseConfig}\n[identity.other]\nname = "Jane"\nemail = "jane@example.org"\n`)
    expect(zwt("project", "add", web).status).toBe(0)
    const result = zwt("project", "add", web, "--identity", "other")
    expect(result.stdout).toContain(`updated ${web} (identity work to other)`)
    expect(text().match(/\[\[project\]\]/g)?.length).toBe(1)
    expect(text()).toContain('identity = "other"')
  })

  it("refuses an unknown identity and a repo that no profile covers, and leaves the file alone", () => {
    reset()
    const before = text()
    const unknown = zwt("project", "add", web, "--identity", "missing")
    expect(unknown.status).not.toBe(0)
    expect(unknown.stderr).toContain("unknown identity")
    const uncovered = zwt("project", "add", stray)
    expect(uncovered.status).not.toBe(0)
    expect(uncovered.stderr).toContain("no git identity")
    const notRepo = zwt("project", "add", join(root, "nowhere"))
    expect(notRepo.status).not.toBe(0)
    expect(text()).toBe(before)
  })

  it("adds a repo outside any profile when an identity is given", () => {
    reset()
    const result = zwt("project", "add", stray, "--identity", "work")
    expect(result.status).toBe(0)
    expect(text()).toContain(`path = "${stray}"`)
  })

  it("--dry-run prints the plan and writes nothing", () => {
    reset()
    const before = text()
    const result = zwt("--dry-run", "project", "add", web)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(`would add ${web} (identity work)`)
    expect(text()).toBe(before)
  })

  it("removes one entry, leaves the others, and a second remove says absent", () => {
    reset()
    expect(zwt("project", "add", web).status).toBe(0)
    expect(zwt("project", "add", loose).status).toBe(0)
    const dry = zwt("--dry-run", "project", "remove", web)
    expect(dry.stdout).toContain(`would remove ${web}`)
    expect(text()).toContain(`path = "${web}"`)
    const removed = zwt("project", "remove", web)
    expect(removed.status).toBe(0)
    expect(removed.stdout).toContain(`removed ${web}`)
    expect(text()).not.toContain(`path = "${web}"`)
    expect(text()).toContain(`path = "${loose}"`)
    expect(text()).toContain("[[profile]]")
    const again = zwt("project", "remove", web)
    expect(again.status).toBe(0)
    expect(again.stdout).toContain(`absent ${web}`)
  })
})

describe("zwt project list / show / import (real git, temp HOME)", () => {
  it("lists listed repos and discovered profile repos with their source, in text and json", () => {
    reset()
    writeFileSync(config, `${baseConfig}\ndiscover = true\n`)
    expect(zwt("project", "add", web).status).toBe(0)
    const json = zwt("project", "list", "--output", "json")
    expect(json.status).toBe(0)
    const parsed = decodeListing(JSON.parse(json.stdout))
    expect(parsed.version).toBe(1)
    const byPath = new Map(parsed.projects.map((row) => [row.path, row]))
    expect(byPath.get(web)).toMatchObject({ source: "project", identity: "work", present: true, base: "main" })
    expect(byPath.get(loose)).toMatchObject({ source: "profile", identity: "work", present: true })
    const plain = zwt("project", "list")
    expect(plain.stdout).toContain("path | base | identity | source")
    expect(plain.stdout).toContain(`${loose} | main | work | profile`)
  })

  it("marks a listed path that is not a repository", () => {
    reset()
    const gone = join(root, "gone")
    mkdirSync(gone, { recursive: true })
    writeFileSync(config, `${baseConfig}\n[[project]]\npath = "${gone}"\nidentity = "work"\n`)
    const result = zwt("project", "list")
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(`${gone} | - | work | project (not a repository)`)
  })

  it("show prints base, identity and the worktrees folder as json", () => {
    reset()
    const result = zwt("project", "show", web, "--output", "json")
    expect(result.status).toBe(0)
    const parsed = decodeShown(JSON.parse(result.stdout))
    expect(parsed).toMatchObject({ version: 1, path: web, base: "main", identity: "work", source: "profile" })
    expect(parsed.worktrees.startsWith(client)).toBe(true)
  })

  it("imports every repo under a folder, skips listed ones, and is idempotent", () => {
    reset()
    const dry = zwt("--dry-run", "project", "import", client)
    expect(dry.status).toBe(0)
    expect(dry.stdout).toContain(`would add ${web} (identity work)`)
    expect(dry.stdout).toContain(`would add ${loose} (identity work)`)
    expect(dry.stdout.match(/\[fs\] write/g)).toHaveLength(1)
    expect(text()).toBe(`${baseConfig}\n`)
    const first = zwt("project", "import", client)
    expect(first.status).toBe(0)
    expect(first.stdout).toContain(`added ${web} (identity work)`)
    expect(first.stdout).toContain(`added ${loose} (identity work)`)
    expect(text().match(/\[\[project\]\]/g)?.length).toBe(2)
    const saved = text()
    const second = zwt("project", "import", client)
    expect(second.status).toBe(0)
    expect(second.stdout).toContain("nothing new")
    expect(text()).toBe(saved)
  })

  it("names a repo it skips for lack of an identity, imports it with --identity, and checks --depth", () => {
    reset()
    const skipped = zwt("project", "import", join(root, "elsewhere"))
    expect(skipped.status).toBe(0)
    expect(skipped.stdout).toContain(`skipped ${stray}: no identity`)
    expect(text()).toBe(`${baseConfig}\n`)
    const forced = zwt("project", "import", join(root, "elsewhere"), "--identity", "work")
    expect(forced.stdout).toContain(`added ${stray} (identity work)`)
    const tooDeep = zwt("project", "import", client, "--depth", "9")
    expect(tooDeep.status).not.toBe(0)
    expect(tooDeep.stderr).toContain("invalid depth 9")
  })
})
