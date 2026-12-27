import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { parseActionLog } from "../src/action-log.ts"
import { identityGuardMarker } from "../src/guard-hook.ts"

const root = realpathSync(mkdtempSync(join(tmpdir(), "zwt-guard-")))
const home = join(root, "home")
const state = join(root, "state")
const repo = join(home, "work", "acme", "web")
const config = join(home, ".config", "zwt", "zwt.toml")
const main = new URL("../src/main.ts", import.meta.url).pathname
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")))
const runEnv = {
  ...env,
  HOME: home,
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_STATE_HOME: state,
  GIT_CONFIG_NOSYSTEM: "1"
}
const git = (cwd: string, args: ReadonlyArray<string>, extra: NodeJS.ProcessEnv = {}) =>
  execFileSync("git", [...args], { cwd, env: { ...runEnv, ...extra }, encoding: "utf8" }).trim()
const zwt = (...args: Array<string>) => spawnSync(process.execPath, [main, ...args], { cwd: repo, env: runEnv, encoding: "utf8" })
const commit = (gitFlags: ReadonlyArray<string> = [], extraEnv: NodeJS.ProcessEnv = {}) =>
  spawnSync("git", [...gitFlags, "commit", "--allow-empty", "-m", "guard"], {
    cwd: repo,
    env: { ...runEnv, ...extraEnv },
    encoding: "utf8"
  })

const hookPath = () => {
  const located = git(repo, ["rev-parse", "--git-path", "hooks"])
  const dir = located.startsWith("/") ? located : join(repo, located)
  return join(dir, "pre-commit")
}

beforeAll(() => {
  mkdirSync(join(home, ".config", "zwt"), { recursive: true })
  mkdirSync(repo, { recursive: true })
  writeFileSync(
    config,
    [
      "version = 1",
      "[identity.work]",
      'name = "Jane Doe"',
      'email = "jane@example.com"',
      "[[profile]]",
      'match = "~/work/acme/**"',
      'identity = "work"',
      'base_branch = "main"'
    ].join("\n")
  )
  git(repo, ["init", "-q", "-b", "main"])
  git(repo, ["config", "user.name", "Jane Doe"])
  git(repo, ["config", "user.email", "jane@example.com"])
  git(repo, ["commit", "-q", "--allow-empty", "-m", "init"])
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("zwt guard install end to end (real git, temp HOME)", () => {
  it("installs a hook that lets the expected email commit and blocks a wrong one", () => {
    const dry = zwt("--dry-run", "guard", "install")
    expect(dry.status, dry.stderr).toBe(0)
    expect(dry.stdout).toContain("would install")
    expect(existsSync(hookPath())).toBe(false)

    const installed = zwt("guard", "install")
    expect(installed.status, installed.stderr).toBe(0)
    expect(installed.stdout).toContain("installed")
    const hook = hookPath()
    expect(existsSync(hook)).toBe(true)
    const body = readFileSync(hook, "utf8")
    expect(body.startsWith("#!/bin/sh\n")).toBe(true)
    expect(body).toContain(identityGuardMarker)
    expect(body).toContain("expected='jane@example.com'")
    expect(statSync(hook).mode & 0o777).toBe(0o755)
    const syntax = spawnSync("sh", ["-n", hook], { encoding: "utf8" })
    expect(syntax.status, syntax.stderr).toBe(0)

    const ok = commit()
    expect(ok.status, `${ok.stdout}${ok.stderr}`).toBe(0)

    const flagged = commit(["-c", "user.email=wrong@example.com"])
    expect(flagged.status).not.toBe(0)
    expect(`${flagged.stdout}${flagged.stderr}`).toContain("wrong@example.com")
    expect(`${flagged.stdout}${flagged.stderr}`).toContain("jane@example.com")

    const authored = commit([], { GIT_AUTHOR_EMAIL: "wrong@example.com" })
    expect(authored.status).not.toBe(0)
    expect(`${authored.stdout}${authored.stderr}`).toContain("wrong@example.com")
    expect(`${authored.stdout}${authored.stderr}`).toContain("jane@example.com")

    const before = readFileSync(hook, "utf8")
    const again = zwt("guard", "install")
    expect(again.status, again.stderr).toBe(0)
    expect(readFileSync(hook, "utf8")).toBe(before)
    expect(statSync(hook).mode & 0o777).toBe(0o755)

    const logFile = join(state, "zwt", "actions.log")
    const entries = parseActionLog(readFileSync(logFile, "utf8"))
    expect(entries.some((entry) => entry.command === `write ${hook}` && entry.result === "ok")).toBe(true)
    expect(entries.some((entry) => entry.command === `chmod ${hook}` && entry.result === "ok")).toBe(true)
  })

  it("refuses to overwrite a foreign pre-commit hook", () => {
    const hook = hookPath()
    const foreign = "#!/bin/sh\necho foreign-hook\n"
    writeFileSync(hook, foreign)
    const refused = zwt("guard", "install")
    expect(refused.status).not.toBe(0)
    expect(refused.stderr).toContain(hook)
    expect(refused.stderr).toContain("zwt guard install")
    expect(readFileSync(hook, "utf8")).toBe(foreign)
  })
})
