import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
const entry = new URL("../src/main.ts", import.meta.url).pathname
const roots: Array<string> = []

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
