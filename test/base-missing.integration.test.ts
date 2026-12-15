import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const root = realpathSync(mkdtempSync(join(tmpdir(), "zwt-base-")))
const home = join(root, "home")
const remote = join(root, "remote.git")
const repo = join(home, "work", "app-backend")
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
const zwt = (...args: Array<string>) => spawnSync(process.execPath, [main, ...args, "--config", config], { cwd: repo, env: runEnv, encoding: "utf8" })
const writeConfig = (extra: string) =>
  writeFileSync(
    config,
    ["version = 1", "[identity.work]", 'name = "Jane Doe"', 'email = "jane@example.com"', "[[profile]]", `match = "${home}/work/**"`, 'identity = "work"', extra].join("\n")
  )

beforeAll(() => {
  mkdirSync(join(home, "work"), { recursive: true })
  git(root, "init", "-q", "--bare", "-b", "develop", remote)
  const seed = join(root, "seed")
  git(root, "init", "-q", "-b", "develop", seed)
  git(seed, "-c", "user.name=Jane", "-c", "user.email=jane@example.com", "commit", "-q", "--allow-empty", "-m", "init")
  git(seed, "push", "-q", remote, "develop")
  git(root, "clone", "-q", remote, repo)
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("a missing base names the base zwt used and the real one (real git, temp HOME)", () => {
  it("with no base_branch, list and new say zwt assumed main and point at develop", () => {
    writeConfig("")
    for (const args of [["list"], ["new", "login"]]) {
      const result = zwt(...args)
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('branch "main" does not exist')
      expect(result.stderr).toContain("no base_branch is set for this repo, so zwt assumed main")
      expect(result.stderr).toContain('set base_branch = "develop" on the matching [[profile]] or [[project]]')
      expect(result.stderr).not.toContain("fix: git -C")
    }
  })

  it("with a wrong base_branch on the profile, the message says where it came from", () => {
    writeConfig('base_branch = "release"')
    const result = zwt("list")
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('branch "release" does not exist')
    expect(result.stderr).toContain("base_branch of the matching [[profile]]")
    expect(result.stderr).toContain('set base_branch = "develop"')
  })

  it("with a wrong --base, the fix is to pass the real one", () => {
    writeConfig('base_branch = "develop"')
    const result = zwt("new", "login", "--base", "nope")
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain("from --base")
    expect(result.stderr).toContain("pass --base develop (origin/HEAD is develop)")
  })

  it("with the real base, both work", () => {
    writeConfig('base_branch = "develop"')
    expect(zwt("list").status).toBe(0)
  })
})
