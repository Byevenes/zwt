import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Schema } from "effect"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const root = realpathSync(mkdtempSync(join(tmpdir(), "zwt-list-")))
const home = join(root, "home")
const client = join(root, "cliente-a")
const web = join(client, "web")
const api = join(client, "api")
const webLinked = join(root, "linked", "web-feat")
const outside = join(root, "outside")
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
const zwt = (cwd: string, ...args: Array<string>) =>
  spawnSync(process.execPath, [main, ...args, "--config", config], { cwd, env: runEnv, encoding: "utf8" })
const initRepo = (path: string) => {
  mkdirSync(path, { recursive: true })
  git(path, "init", "-q", "-b", "main")
  git(path, "-c", "user.name=Jane", "-c", "user.email=jane@example.com", "commit", "-q", "--allow-empty", "-m", "init")
}

const Report = Schema.Struct({
  version: Schema.Number,
  worktrees: Schema.Array(
    Schema.Struct({
      repo: Schema.String,
      path: Schema.String,
      branch: Schema.String,
      merged: Schema.Boolean,
      dirty: Schema.Boolean,
      missing: Schema.Boolean
    })
  )
})
const decode = Schema.decodeUnknownSync(Report)

beforeAll(() => {
  mkdirSync(home, { recursive: true })
  mkdirSync(outside, { recursive: true })
  initRepo(web)
  initRepo(api)
  git(web, "worktree", "add", "-q", "-b", "feat/login", webLinked)
  writeFileSync(
    config,
    [
      "version = 1",
      "[identity.work]",
      'name = "Jane Doe"',
      'email = "jane@example.com"',
      "[[profile]]",
      `match = "${client}/**"`,
      'identity = "work"',
      "discover = true"
    ].join("\n")
  )
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("zwt list --all and --output json (real git, temp HOME)", () => {
  it("inside a repo lists that repo only, as before", () => {
    const result = zwt(web, "list")
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("path | branch | merged | dirty")
    expect(result.stdout).toContain(webLinked)
    expect(result.stdout).not.toContain(api)
  })

  it("outside any repo lists the worktrees of every configured repo, each repo once", () => {
    const result = zwt(outside, "list")
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("repo | path | branch | merged | dirty")
    expect(result.stdout).toContain(`${web} | ${web} | main`)
    expect(result.stdout).toContain(`${web} | ${webLinked} | feat/login`)
    expect(result.stdout).toContain(`${api} | ${api} | main`)
  })

  it("--all from inside a repo gives the same global view", () => {
    const inside = zwt(web, "list", "--all")
    const away = zwt(outside, "list")
    expect(inside.status).toBe(0)
    expect(inside.stdout).toBe(away.stdout)
  })

  it("prints json with a version, the repo of each row, and booleans", () => {
    const result = zwt(outside, "list", "--output", "json")
    expect(result.status).toBe(0)
    const parsed = decode(JSON.parse(result.stdout))
    expect(parsed.version).toBe(1)
    const linked = parsed.worktrees.find((row) => row.path === webLinked)
    expect(linked).toMatchObject({ repo: web, branch: "feat/login", merged: true, dirty: false, missing: false })
    expect(parsed.worktrees.filter((row) => row.repo === api).length).toBe(1)
  })

  it("json from inside a repo covers that repo's worktrees", () => {
    const result = zwt(web, "list", "--output", "json")
    const parsed = decode(JSON.parse(result.stdout))
    expect(parsed.worktrees.map((row) => row.path).sort()).toEqual([web, webLinked].sort())
    expect(parsed.worktrees.every((row) => row.repo === web)).toBe(true)
  })

  it("reports a dirty worktree in json", () => {
    writeFileSync(join(webLinked, "scratch.txt"), "x\n")
    const parsed = decode(JSON.parse(zwt(outside, "list", "--output", "json").stdout))
    expect(parsed.worktrees.find((row) => row.path === webLinked)?.dirty).toBe(true)
    rmSync(join(webLinked, "scratch.txt"))
  })
})
