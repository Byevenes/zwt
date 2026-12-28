import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { parseActionLog } from "../src/action-log.ts"
import { chainedHookPath, guardBypassEnv } from "../src/guard-hook.ts"

const root = realpathSync(mkdtempSync(join(tmpdir(), "zwt-guard-")))
const home = join(root, "home")
const state = join(root, "state")
const repo = join(home, "work", "acme", "web")
const bareOrigin = join(root, "remotes", "acme-web.git")
const wrongRemote = join(root, "remotes", "other-org.git")
const config = join(home, ".config", "zwt", "zwt.toml")
const main = new URL("../src/main.ts", import.meta.url).pathname
const shippedPreCommit = readFileSync(new URL("../hooks/pre-commit.sh", import.meta.url), "utf8")
const shippedPrePush = readFileSync(new URL("../hooks/pre-push.sh", import.meta.url), "utf8")
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")))
const runEnv = {
  ...env,
  HOME: home,
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_STATE_HOME: state,
  GIT_CONFIG_NOSYSTEM: "1"
}
const posixOnlyPath = "/usr/bin:/bin"

const git = (cwd: string, args: ReadonlyArray<string>, extra: NodeJS.ProcessEnv = {}) =>
  execFileSync("git", [...args], { cwd, env: { ...runEnv, ...extra }, encoding: "utf8" }).trim()

const zwt = (...args: Array<string>) =>
  spawnSync(process.execPath, [main, ...args], { cwd: repo, env: runEnv, encoding: "utf8" })

const commit = (gitFlags: ReadonlyArray<string> = [], extraEnv: NodeJS.ProcessEnv = {}) =>
  spawnSync("git", [...gitFlags, "commit", "--allow-empty", "-m", "guard"], {
    cwd: repo,
    env: { ...runEnv, PATH: posixOnlyPath, ...extraEnv },
    encoding: "utf8"
  })

const push = (remote: string, refspec: string, extraEnv: NodeJS.ProcessEnv = {}) =>
  spawnSync("git", ["push", remote, refspec], {
    cwd: repo,
    env: { ...runEnv, PATH: posixOnlyPath, ...extraEnv },
    encoding: "utf8"
  })

const hookPath = (name: "pre-commit" | "pre-push") => {
  const located = git(repo, ["rev-parse", "--git-path", "hooks"])
  const dir = located.startsWith("/") ? located : join(repo, located)
  return join(dir, name)
}

beforeAll(() => {
  mkdirSync(join(home, ".config", "zwt"), { recursive: true })
  mkdirSync(repo, { recursive: true })
  mkdirSync(bareOrigin, { recursive: true })
  mkdirSync(wrongRemote, { recursive: true })
  git(bareOrigin, ["init", "-q", "--bare", "-b", "main"])
  git(wrongRemote, ["init", "-q", "--bare", "-b", "main"])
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
      'base_branch = "main"',
      'expect_remote = "acme-web.git"',
      'guards = ["pre-commit", "pre-push"]'
    ].join("\n")
  )
  git(repo, ["init", "-q", "-b", "main"])
  git(repo, ["config", "user.name", "Jane Doe"])
  git(repo, ["config", "user.email", "jane@example.com"])
  git(repo, ["remote", "add", "origin", bareOrigin])
  git(repo, ["remote", "add", "wrong", wrongRemote])
  git(repo, ["commit", "-q", "--allow-empty", "-m", "init"])
  git(repo, ["push", "-q", "origin", "main"])
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("zwt guard end to end (real git, temp HOME, POSIX-only PATH)", () => {
  it("installs byte-identical hooks, blocks bad commits/pushes without Bun/Node, supports bypass, chains existing hooks, and uninstalls cleanly", () => {
    const preCommit = hookPath("pre-commit")
    const prePush = hookPath("pre-push")

    const dry = zwt("--dry-run", "guard", "install")
    expect(dry.status, dry.stderr).toBe(0)
    expect(dry.stdout).toContain("would install")
    expect(existsSync(preCommit)).toBe(false)
    expect(existsSync(prePush)).toBe(false)

    const needsConfirm = zwt("guard", "install")
    expect(needsConfirm.status).not.toBe(0)
    expect(needsConfirm.stderr).toContain("confirmation")
    expect(existsSync(preCommit)).toBe(false)

    const chainMarker = join(root, "chained-ran.txt")
    const foreignPreCommit = [
      "#!/bin/sh",
      "set -eu",
      `printf 'pre-commit-chained\n' >> "${chainMarker}"`,
      ""
    ].join("\n")
    writeFileSync(preCommit, foreignPreCommit, { mode: 0o755 })

    const installed = zwt("guard", "install", "--yes")
    expect(installed.status, installed.stderr).toBe(0)
    expect(installed.stdout).toContain("installed")
    expect(installed.stdout).toContain("chaining existing hook")

    expect(git(repo, ["status", "--porcelain"])).toBe("")
    expect(readFileSync(preCommit, "utf8")).toBe(shippedPreCommit)
    expect(readFileSync(prePush, "utf8")).toBe(shippedPrePush)
    expect(readFileSync(chainedHookPath(preCommit), "utf8")).toBe(foreignPreCommit)
    expect(statSync(preCommit).mode & 0o777).toBe(0o755)
    expect(statSync(prePush).mode & 0o777).toBe(0o755)

    const statusRes = zwt("guard", "status")
    expect(statusRes.status, statusRes.stderr).toBe(0)
    expect(statusRes.stdout).toContain("pre-commit: installed, chaining existing hook")
    expect(statusRes.stdout).toContain("pre-push: installed")
    expect(statusRes.stdout).toContain(`${guardBypassEnv}=1`)

    const okCommit = commit()
    expect(okCommit.status, `${okCommit.stdout}${okCommit.stderr}`).toBe(0)
    expect(readFileSync(chainMarker, "utf8")).toContain("pre-commit-chained")

    const badFlagCommit = commit(["-c", "user.email=wrong@example.com"])
    expect(badFlagCommit.status).not.toBe(0)
    expect(`${badFlagCommit.stdout}${badFlagCommit.stderr}`).toContain("wrong@example.com")
    expect(`${badFlagCommit.stdout}${badFlagCommit.stderr}`).toContain(guardBypassEnv)

    const badEnvCommit = commit([], { GIT_AUTHOR_EMAIL: "wrong@example.com" })
    expect(badEnvCommit.status).not.toBe(0)
    expect(`${badEnvCommit.stdout}${badEnvCommit.stderr}`).toContain("wrong@example.com")

    const bypassedCommit = commit(["-c", "user.email=wrong@example.com"], { [guardBypassEnv]: "1" })
    expect(bypassedCommit.status, `${bypassedCommit.stdout}${bypassedCommit.stderr}`).toBe(0)

    const blockedMainPush = push("origin", "main")
    expect(blockedMainPush.status).not.toBe(0)
    expect(`${blockedMainPush.stdout}${blockedMainPush.stderr}`).toContain("protected base branch 'main'")

    git(repo, ["checkout", "-q", "-b", "feat/local-guard-check"])
    const blockedWrongRemote = push("wrong", "feat/local-guard-check")
    expect(blockedWrongRemote.status).not.toBe(0)
    expect(`${blockedWrongRemote.stdout}${blockedWrongRemote.stderr}`).toContain("does not match expected 'acme-web.git'")

    const blockedWrongEmailPush = push("origin", "feat/local-guard-check", { GIT_AUTHOR_EMAIL: "wrong@example.com" })
    expect(blockedWrongEmailPush.status).not.toBe(0)
    expect(`${blockedWrongEmailPush.stdout}${blockedWrongEmailPush.stderr}`).toContain("wrong@example.com")

    const allowedFeaturePush = push("origin", "feat/local-guard-check")
    expect(allowedFeaturePush.status, `${allowedFeaturePush.stdout}${allowedFeaturePush.stderr}`).toBe(0)

    git(repo, ["checkout", "-q", "main"])
    const bypassedMainPush = push("origin", "main", { [guardBypassEnv]: "1" })
    expect(bypassedMainPush.status, `${bypassedMainPush.stdout}${bypassedMainPush.stderr}`).toBe(0)

    const again = zwt("guard", "install", "--yes")
    expect(again.status, again.stderr).toBe(0)
    expect(readFileSync(preCommit, "utf8")).toBe(shippedPreCommit)
    expect(readFileSync(chainedHookPath(preCommit), "utf8")).toBe(foreignPreCommit)

    const logFile = join(state, "zwt", "actions.log")
    const entries = parseActionLog(readFileSync(logFile, "utf8"))
    expect(entries.some((entry) => entry.command === `write ${preCommit}` && entry.result === "ok")).toBe(true)
    expect(entries.some((entry) => entry.command === `write ${prePush}` && entry.result === "ok")).toBe(true)

    const dryUninstall = zwt("--dry-run", "guard", "uninstall")
    expect(dryUninstall.status, dryUninstall.stderr).toBe(0)
    expect(dryUninstall.stdout).toContain("would restore")
    expect(dryUninstall.stdout).toContain("would remove")
    expect(readFileSync(preCommit, "utf8")).toBe(shippedPreCommit)

    const uninstalled = zwt("guard", "uninstall", "--yes")
    expect(uninstalled.status, uninstalled.stderr).toBe(0)
    expect(readFileSync(preCommit, "utf8")).toBe(foreignPreCommit)
    expect(existsSync(chainedHookPath(preCommit))).toBe(false)
    expect(existsSync(prePush)).toBe(false)
    expect(git(repo, ["status", "--porcelain"])).toBe("")
  })

  it("prints manual snippet and writes nothing when core.hooksPath points to .husky", () => {
    const huskyDir = join(repo, ".husky")
    mkdirSync(huskyDir, { recursive: true })
    git(repo, ["config", "--local", "core.hooksPath", ".husky"])
    try {
      const res = zwt("guard", "install", "--yes")
      expect(res.status, res.stderr).toBe(0)
      expect(res.stdout).toContain("core.hooksPath is set to .husky")
      expect(res.stdout).toContain(".husky/pre-commit")
      expect(res.stdout).toContain(".husky/pre-push")
      expect(res.stdout).toContain(guardBypassEnv)
      expect(existsSync(join(huskyDir, "pre-commit"))).toBe(false)
      expect(existsSync(join(huskyDir, "pre-push"))).toBe(false)
    } finally {
      git(repo, ["config", "--local", "--unset", "core.hooksPath"])
      rmSync(huskyDir, { recursive: true, force: true })
    }
  })
})
