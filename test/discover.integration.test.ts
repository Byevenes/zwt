import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { discoverRepos } from "../src/repos.ts"

const root = realpathSync(mkdtempSync(join(tmpdir(), "zwt-discover-")))
const home = join(root, "home")
const client = join(root, "clients", "cliente-a")
const backend = join(client, "backends", "repos", "app-backend")
const loose = join(client, "app-guidelines")
const vendored = join(client, "node_modules", "pkg")
const hidden = join(client, ".cache", "tool")
const deep = join(client, "a", "b", "c", "d", "deep-repo")
const linked = join(client, "backends", "worktrees", "app-backend", "feat-x")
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
const zwt = (...args: Array<string>) => spawnSync(process.execPath, [main, ...args], { cwd: root, env: runEnv, encoding: "utf8" })

const initRepo = (path: string) => {
  mkdirSync(path, { recursive: true })
  git(path, "init", "-q", "-b", "main")
  git(path, "-c", "user.name=Jane", "-c", "user.email=jane@example.com", "commit", "-q", "--allow-empty", "-m", "init")
}

const writeConfig = (file: string, extra: ReadonlyArray<string>) =>
  writeFileSync(
    file,
    [
      "version = 1",
      "[identity.work]",
      'name = "Jane Doe"',
      'email = "jane@example.com"',
      "[[profile]]",
      `match = "${client}/**"`,
      'identity = "work"',
      ...extra
    ].join("\n")
  )

const discovering = join(root, "discover.toml")
const plain = join(root, "plain.toml")
const tooDeep = join(root, "too-deep.toml")

beforeAll(() => {
  mkdirSync(home, { recursive: true })
  for (const repo of [backend, loose, vendored, hidden, deep]) {initRepo(repo)}
  mkdirSync(join(client, "backends", "worktrees", "app-backend"), { recursive: true })
  git(backend, "worktree", "add", "-q", "-b", "feat-x", linked)
  symlinkSync(client, join(client, "backends", "loop"))
  writeConfig(discovering, ["discover = true"])
  writeConfig(plain, [])
  writeConfig(tooDeep, ["discover = true", "discover_depth = 0"])
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("discoverRepos", () => {
  it("finds main checkouts and skips linked worktrees, node_modules, hidden folders and symlink loops", () => {
    expect(Effect.runSync(discoverRepos(client, 4))).toEqual([loose, backend])
  })

  it("walks deeper only when asked", () => {
    expect(Effect.runSync(discoverRepos(client, 5))).toEqual([deep, loose, backend])
  })

  it("does not enter a repo it found", () => {
    expect(Effect.runSync(discoverRepos(backend, 4))).toEqual([backend])
  })
})

describe("discover = true on a profile (real git, temp HOME)", () => {
  it("status --all lists the repos below the profile root without [[project]] entries", () => {
    const result = zwt("status", "--all", "--output", "json", "--config", discovering)
    expect(result.stderr).toBe("")
    expect(result.stdout).toContain(backend)
    expect(result.stdout).toContain(loose)
    expect(result.stdout).not.toContain(vendored)
    expect(result.stdout).not.toContain(hidden)
  })

  it("doctor --all audits the same repos", () => {
    const result = zwt("doctor", "--all", "--output", "json", "--config", discovering)
    expect(result.stdout).toContain(backend)
    expect(result.stdout).toContain(loose)
    expect(result.stdout).not.toContain(vendored)
  })

  it("leaves the default unchanged: without discover the profile finds no nested repo", () => {
    const result = zwt("status", "--all", "--output", "json", "--config", plain)
    expect(result.stdout).not.toContain(backend)
    expect(result.stdout).not.toContain(loose)
  })

  it("config check rejects a discover_depth outside 1..8", () => {
    const result = zwt("config", "check", "--config", tooDeep)
    expect(result.status).not.toBe(0)
    expect(`${result.stdout}\n${result.stderr}`).toContain("discover_depth")
  })
})
