import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"

const entry = new URL("../src/main.ts", import.meta.url).pathname
const roots: Array<string> = []
const isRoot = typeof process.getuid === "function" && process.getuid() === 0

afterAll(() => {
  for (const root of roots) {
    if (existsSync(join(root, "ro"))) {chmodSync(join(root, "ro"), 0o755)}
    rmSync(root, { recursive: true, force: true })
  }
})

const noTrace = (text: string) => !/^\s+at .*\(/m.test(text) && !text.includes("PlatformError")

/** One personal repo under HOME, a profile that names only that repo, and no includeIf (the #51 setup on a real Mac). */
const setup = (options: { readonly linkedHome?: boolean; readonly globalEmail?: string } = {}) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "zwt-51-")))
  roots.push(root)
  const realHome = join(root, "real-home")
  mkdirSync(realHome, { recursive: true })
  const home = options.linkedHome === true ? join(root, "link-home") : realHome
  if (options.linkedHome === true) {symlinkSync(realHome, home)}
  const repo = join(home, "personal", "play")
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")))
  const runEnv = {
    ...env,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_STATE_HOME: join(home, ".state"),
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1"
  }
  mkdirSync(join(home, ".config", "zwt"), { recursive: true })
  if (options.globalEmail !== undefined) {
    writeFileSync(join(home, ".gitconfig"), `[user]\n\tname = Someone Else\n\temail = ${options.globalEmail}\n`)
  }
  const configFile = join(home, ".config", "zwt", "zwt.toml")
  writeFileSync(configFile, [
    "version = 1",
    "[identity.personal]",
    'name = "Jane Doe"',
    'email = "jane@example.com"',
    "[[profile]]",
    'match = "~/personal/play"',
    'identity = "personal"'
  ].join("\n"))
  const git = (cwd: string, ...args: Array<string>) => execFileSync("git", args, { cwd, env: runEnv, encoding: "utf8" }).trim()
  mkdirSync(join(home, "personal"), { recursive: true })
  git(join(home, "personal"), "init", "-q", "-b", "main", repo)
  git(repo, "-c", "user.name=Setup", "-c", "user.email=setup@example.com", "commit", "-q", "--allow-empty", "-m", "init")
  const zwt = (args: Array<string>, cwd = repo) => spawnSync(process.execPath, [entry, ...args], { cwd, env: runEnv, encoding: "utf8" })
  const worktreesOfRepo = join(home, "personal", "worktrees", "play")
  return { configFile, git, home, repo, root, runEnv, worktreesOfRepo, zwt }
}

describe("one profile per repo covers the worktrees zwt creates (F21, docs/adr/0004)", () => {
  it("identity check and doctor pass inside the worktree, and the commit author is the profile identity", () => {
    const { git, worktreesOfRepo, zwt } = setup()
    expect(zwt(["new", "task"]).status).toBe(0)
    const worktree = join(worktreesOfRepo, "task")
    const check = zwt(["identity", "check"], worktree)
    expect(check.stdout).toContain("expected: jane@example.com")
    expect(check.status).toBe(0)
    const doctor = zwt(["doctor"], worktree)
    expect(doctor.stdout).toContain("identity ok")
    expect(doctor.status).toBe(0)
    git(worktree, "commit", "-q", "--allow-empty", "-m", "work")
    expect(git(worktree, "log", "-1", "--format=%ae")).toBe("jane@example.com")
  })
})

describe("a global email that differs is a warning in the main checkout (F22, docs/adr/0005)", () => {
  it("doctor warns, identity check notes it, and both exit 0", () => {
    const { zwt } = setup({ globalEmail: "someone@example.org" })
    const doctor = zwt(["doctor"])
    expect(doctor.status).toBe(0)
    expect(doctor.stdout).toContain("identity warn")
    expect(doctor.stdout).toContain("someone@example.org")
    expect(doctor.stdout).toContain("expected jane@example.com")
    const all = zwt(["doctor", "--all"])
    expect(all.status).toBe(0)
    expect(all.stdout).toContain("| warn")
    const check = zwt(["identity", "check"])
    expect(check.status).toBe(0)
    expect(check.stdout).toContain("note: main checkout commits as someone@example.org")
  })

  it("an email set in the repo's own config that differs still fails", () => {
    const { git, repo, zwt } = setup({ globalEmail: "someone@example.org" })
    git(repo, "config", "user.email", "local@example.org")
    expect(zwt(["doctor"]).status).toBe(1)
    expect(zwt(["identity", "check"]).status).toBe(1)
  })

  it("inside a zwt worktree the global email cannot hide a wrong worktree email", () => {
    const { git, worktreesOfRepo, zwt } = setup({ globalEmail: "someone@example.org" })
    expect(zwt(["new", "task"]).status).toBe(0)
    const worktree = join(worktreesOfRepo, "task")
    git(worktree, "config", "--worktree", "user.email", "wrong@example.org")
    expect(zwt(["doctor"], worktree).status).toBe(1)
  })
})

describe("profile paths through a symlink (F15, docs/adr/0004)", () => {
  it("a profile written under a symlinked HOME matches the resolved repo path git prints", () => {
    const { repo, worktreesOfRepo, zwt } = setup({ linkedHome: true })
    const check = zwt(["identity", "check"], repo)
    expect(check.stdout).toContain("expected: jane@example.com")
    expect(check.status).toBe(0)
    const created = zwt(["new", "task"], repo)
    expect(created.stderr).toBe("")
    expect(created.status).toBe(0)
    expect(existsSync(join(worktreesOfRepo, "task"))).toBe(true)
  })
})

describe("no empty folder after the last worktree goes (R21)", () => {
  it("rm and prune remove worktrees/<repo> when it is left empty, and keep it otherwise", () => {
    const { git, repo, worktreesOfRepo, zwt } = setup()
    expect(zwt(["new", "one"]).status).toBe(0)
    expect(zwt(["new", "two"]).status).toBe(0)
    const planned = zwt(["--dry-run", "rm", "one"])
    expect(planned.status).toBe(0)
    expect(planned.stdout).not.toContain("[fs] remove")
    expect(zwt(["rm", "one"]).status).toBe(0)
    expect(existsSync(worktreesOfRepo)).toBe(true)
    const last = zwt(["--dry-run", "rm", "two"])
    expect(last.stdout).toContain(`[fs] remove ${worktreesOfRepo}`)
    expect(existsSync(join(worktreesOfRepo, "two"))).toBe(true)
    expect(zwt(["rm", "two"]).status).toBe(0)
    expect(existsSync(worktreesOfRepo)).toBe(false)
    expect(zwt(["new", "three"]).status).toBe(0)
    const three = join(worktreesOfRepo, "three")
    git(three, "-c", "user.name=Jane Doe", "-c", "user.email=jane@example.com", "commit", "-q", "--allow-empty", "-m", "three")
    git(repo, "merge", "-q", "--ff-only", "three")
    const pruned = zwt(["prune", "--merged"])
    expect(pruned.status).toBe(0)
    expect(existsSync(worktreesOfRepo)).toBe(false)
  })

  it("never removes a folder that still holds something else", () => {
    const { worktreesOfRepo, zwt } = setup()
    expect(zwt(["new", "one"]).status).toBe(0)
    writeFileSync(join(worktreesOfRepo, "keep.txt"), "mine\n")
    expect(zwt(["rm", "one"]).status).toBe(0)
    expect(readFileSync(join(worktreesOfRepo, "keep.txt"), "utf8")).toBe("mine\n")
  })
})

describe("clear errors instead of misleading ones (C14, C15, I10, ID08)", () => {
  it("a config path that is a directory is not reported as missing", () => {
    const { root, zwt } = setup()
    const folder = join(root, "cfg.toml")
    mkdirSync(folder)
    const result = zwt(["config", "check", "--config", folder])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("is a directory")
    expect(result.stderr).not.toContain("not found")
  })

  it.skipIf(isRoot)("a config file without read permission names the permission", () => {
    const { root, zwt } = setup()
    const locked = join(root, "locked.toml")
    writeFileSync(locked, "version = 1\n")
    chmodSync(locked, 0o000)
    const result = zwt(["config", "check", "--config", locked])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("permission denied")
    expect(result.stderr).not.toContain("not found")
  })

  it.skipIf(isRoot)("init into a read-only folder is a typed error without a stack trace", () => {
    const { root, zwt } = setup()
    const readOnly = join(root, "ro")
    mkdirSync(readOnly)
    chmodSync(readOnly, 0o555)
    const result = zwt(["init", "--name", "Jane Doe", "--email", "jane@example.com", "--config", join(readOnly, "zwt.toml")])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("could not write")
    expect(noTrace(result.stdout + result.stderr)).toBe(true)
  })

  it("--dry-run identity set without a terminal prints the planned entry and writes nothing", () => {
    const { configFile, home, zwt } = setup()
    const before = readFileSync(configFile, "utf8")
    const other = join(home, "personal", "other")
    mkdirSync(other, { recursive: true })
    const result = zwt(["--dry-run", "identity", "set", "personal", other])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("[[project]]")
    expect(result.stdout).toContain(`[fs] write ${configFile}`)
    expect(readFileSync(configFile, "utf8")).toBe(before)
  })
})

const caseInsensitiveTmp = (() => {
  const probe = realpathSync(mkdtempSync(join(tmpdir(), "zwt-case-")))
  roots.push(probe)
  writeFileSync(join(probe, "probe"), "")
  return existsSync(join(probe, "PROBE"))
})()

describe.skipIf(!caseInsensitiveTmp)("slugs that differ only by case on a case-insensitive filesystem (F17)", () => {
  it("new and rm name the existing worktree instead of a raw git error or a silent absent", () => {
    const { worktreesOfRepo, zwt } = setup()
    expect(zwt(["new", "login"]).status).toBe(0)
    const clash = zwt(["new", "Login"])
    expect(clash.status).toBe(1)
    expect(clash.stderr).toContain("differs only by case")
    const rm = zwt(["rm", "Login"])
    expect(rm.status).toBe(1)
    expect(rm.stderr).toContain("zwt rm login")
    expect(existsSync(join(worktreesOfRepo, "login"))).toBe(true)
  })
})
