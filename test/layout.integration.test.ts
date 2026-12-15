import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
const entry = new URL("../src/main.ts", import.meta.url).pathname
const roots: Array<string> = []
const caseProbe = realpathSync(mkdtempSync(join(tmpdir(), "zwt-case-")))
roots.push(caseProbe)
writeFileSync(join(caseProbe, "probe"), "")
const caseInsensitive = existsSync(join(caseProbe, "PROBE"))

afterAll(() => {
  for (const root of roots) {rmSync(root, { recursive: true, force: true })}
})

const clienteLayout = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "zwt-layout-")))
  roots.push(root)
  const home = join(root, "home")
  const cliente = join(home, "cliente-a")
  const web = join(cliente, "solution", "repos", "web")
  const app = join(cliente, "app-backend")
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")))
  const runEnv = {
    ...env,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    GIT_CONFIG_NOSYSTEM: "1"
  }
  mkdirSync(join(home, ".config", "zwt"), { recursive: true })
  writeFileSync(
    join(home, ".config", "zwt", "zwt.toml"),
    [
      "version = 1",
      "[identity.work]",
      'name = "Jane Doe"',
      'email = "jane@example.com"',
      "[[profile]]",
      'match = "~/cliente-a/**"',
      'identity = "work"',
      'base_branch = "main"',
      'worktrees_dir = "../worktrees"'
    ].join("\n")
  )
  const git = (cwd: string, ...args: Array<string>) =>
    execFileSync("git", args, { cwd, env: runEnv, encoding: "utf8" }).trim()
  const init = (repo: string) => {
    git(root, "init", "-q", "-b", "main", repo)
    git(repo, "config", "user.email", "jane@example.com")
    git(repo, "config", "user.name", "Jane Doe")
    git(repo, "commit", "-q", "--allow-empty", "-m", "init")
  }
  init(web)
  init(app)
  const zwt = (cwd: string, args: Array<string>) =>
    spawnSync(process.execPath, [entry, ...args], { cwd, env: runEnv, encoding: "utf8" })
  return { app, cliente, git, home, web, zwt }
}

describe("worktrees_dir stays inside the profile", () => {
  it("creates both repo layouts inside cliente-a and removes only the empty repo folder", () => {
    const { app, cliente, git, web, zwt } = clienteLayout()
    const webTree = join(cliente, "solution", "worktrees", "web", "login")
    const appTree = join(cliente, "worktrees", "app-backend", "login")
    const createdWeb = zwt(web, ["new", "login"])
    const createdApp = zwt(app, ["new", "login"])
    expect(createdWeb.status).toBe(0)
    expect(createdWeb.stderr).toBe("")
    expect(createdApp.status).toBe(0)
    expect(createdApp.stderr).toBe("")
    expect(existsSync(webTree)).toBe(true)
    expect(existsSync(appTree)).toBe(true)
    const listed = `${git(web, "worktree", "list", "--porcelain")}\n${git(app, "worktree", "list", "--porcelain")}`
    expect(listed).toContain(webTree)
    expect(listed).toContain(appTree)
    expect(webTree.startsWith(`${cliente}/`)).toBe(true)
    expect(appTree.startsWith(`${cliente}/`)).toBe(true)
    expect(existsSync(join(cliente, "..", "worktrees", "app-backend", "login"))).toBe(false)
    const removed = zwt(web, ["rm", "login"])
    expect(removed.status).toBe(0)
    expect(removed.stderr).toBe("")
    expect(existsSync(webTree)).toBe(false)
    expect(existsSync(join(cliente, "solution", "worktrees", "web"))).toBe(false)
    expect(existsSync(join(cliente, "solution", "worktrees"))).toBe(true)
    expect(existsSync(appTree)).toBe(true)
  })
})

const noTrace = (text: string) => !/^\s+at .*\(/m.test(text) && !text.includes("Uncaught") && !text.includes("PlatformError")

describe("nested slug", () => {
  it("creates feat/login, removes empty folders, and keeps a sibling", () => {
    const { cliente, git, web, zwt } = clienteLayout()
    const repoFolder = join(cliente, "solution", "worktrees", "web")
    const feat = join(repoFolder, "feat")
    const login = join(feat, "login")
    const other = join(feat, "other")
    const created = zwt(web, ["new", "feat/login"])
    expect(created.status).toBe(0)
    expect(created.stderr).toBe("")
    expect(existsSync(login)).toBe(true)
    expect(git(login, "branch", "--show-current")).toBe("feat/login")
    const sibling = zwt(web, ["new", "feat/other"])
    expect(sibling.status).toBe(0)
    const removed = zwt(web, ["rm", "feat/login"])
    expect(removed.status).toBe(0)
    expect(removed.stderr).toBe("")
    expect(existsSync(login)).toBe(false)
    expect(existsSync(feat)).toBe(true)
    expect(existsSync(other)).toBe(true)
    expect(zwt(web, ["rm", "feat/other"]).status).toBe(0)
    expect(existsSync(feat)).toBe(false)
    expect(existsSync(repoFolder)).toBe(false)
    expect(existsSync(join(cliente, "solution", "worktrees"))).toBe(true)
  })

  it("dry-run plans the empty intermediate folder and leaves it on disk", () => {
    const { cliente, web, zwt } = clienteLayout()
    const feat = join(cliente, "solution", "worktrees", "web", "feat")
    const login = join(feat, "login")
    expect(zwt(web, ["new", "feat/login"]).status).toBe(0)
    const dry = zwt(web, ["--dry-run", "rm", "feat/login"])
    expect(dry.status).toBe(0)
    expect(dry.stdout).toContain(`[fs] remove ${feat}`)
    expect(existsSync(login)).toBe(true)
    expect(existsSync(feat)).toBe(true)
  })

  it("reports git's ref error when feat already exists", () => {
    const { cliente, git, web, zwt } = clienteLayout()
    git(web, "branch", "feat")
    const result = zwt(web, ["new", "feat/login"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("refs/heads/feat")
    expect(noTrace(result.stderr)).toBe(true)
    expect(git(web, "branch", "--list", "feat")).not.toBe("")
    expect(existsSync(join(cliente, "solution", "worktrees", "web", "feat", "login"))).toBe(false)
  })

  it("rejects a hostile slug before git changes the worktree list", () => {
    const { git, web, zwt } = clienteLayout()
    const before = git(web, "worktree", "list")
    for (const slug of ["a/../b", "feat/.hidden", "a/b/c/d/e"]) {
      const created = zwt(web, ["new", slug])
      const removed = zwt(web, ["rm", slug])
      const opened = zwt(web, ["open", slug])
      const agent = zwt(web, ["agent", slug])
      for (const result of [created, removed, opened, agent]) {
        expect(result.status).toBe(1)
        expect(result.stderr).toContain("invalid slug")
        expect(noTrace(result.stderr)).toBe(true)
      }
    }
    expect(git(web, "worktree", "list")).toBe(before)
  })

  it.skipIf(!caseInsensitive)("Feat/Login collides with feat/login and names that suffix", () => {
    const { cliente, web, zwt } = clienteLayout()
    expect(zwt(web, ["new", "feat/login"]).status).toBe(0)
    const created = zwt(web, ["new", "Feat/Login"])
    expect(created.status).toBe(1)
    expect(created.stderr).toContain("differs only by case")
    const removed = zwt(web, ["rm", "Feat/Login"])
    expect(removed.status).toBe(1)
    expect(removed.stderr).toContain("zwt rm feat/login")
    expect(existsSync(join(cliente, "solution", "worktrees", "web", "feat", "login"))).toBe(true)
  })
})
