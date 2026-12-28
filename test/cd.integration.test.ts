import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { execFileSync } from "node:child_process"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { renderShellInit } from "../src/commands/path.ts"

const root = realpathSync(mkdtempSync(join(tmpdir(), "zwt-cd-")))
const home = join(root, "home")
const repo = join(home, "work", "acme", "web")
const main = new URL("../src/main.ts", import.meta.url).pathname
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")))
const runEnv = {
  ...env,
  HOME: home,
  XDG_CONFIG_HOME: join(home, ".config"),
  GIT_CONFIG_NOSYSTEM: "1"
}
const git = (cwd: string, ...args: Array<string>) =>
  execFileSync("git", args, { cwd, env: runEnv, stdio: ["ignore", "pipe", "ignore"] }).toString().trim()
const zwt = (...args: Array<string>) =>
  spawnSync(process.execPath, [main, ...args], { cwd: repo, env: runEnv, encoding: "utf8" })
const worktree = (slug: string) => join(home, "work", "acme", "worktrees", "web", slug)

const shellAvailable = (shell: string): boolean => spawnSync(shell, ["-c", "exit 0"]).status === 0

const binDir = join(root, "bin")

beforeAll(() => {
  mkdirSync(join(home, ".config", "zwt"), { recursive: true })
  mkdirSync(binDir, { recursive: true })
  writeFileSync(
    join(binDir, "zwt"),
    ["#!/bin/sh", `exec "${process.execPath}" "${main}" "$@"`, ""].join("\n"),
    { mode: 0o755 }
  )
  writeFileSync(
    join(home, ".config", "zwt", "zwt.toml"),
    [
      "version = 1",
      "[identity.work]",
      'name = "Jane Doe"',
      'email = "jane@example.com"',
      "[[profile]]",
      'match = "~/work/acme/**"',
      'identity = "work"',
      'base_branch = "main"',
      'branch_prefix = "feature/"',
      ""
    ].join("\n")
  )
  git(root, "init", "-q", "-b", "main", repo)
  git(repo, "config", "user.email", "jane@example.com")
  git(repo, "config", "user.name", "Jane Doe")
  git(repo, "commit", "-q", "--allow-empty", "-m", "init")
  const created = zwt("new", "login", "--no-bootstrap")
  if (created.status !== 0) {throw new Error(created.stderr)}
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("zwt path", () => {
  it("prints the absolute path of an existing worktree", () => {
    const result = zwt("path", "login")
    expect(result.status).toBe(0)
    expect(result.stdout.trim()).toBe(worktree("login"))
    expect(result.stderr).toBe("")
  })

  it("exits non-zero and prints nothing on stdout for a missing slug", () => {
    const result = zwt("path", "missing-slug")
    expect(result.status).not.toBe(0)
    expect(result.stdout).toBe("")
    expect(result.stderr).toContain("no worktree")
  })
})

describe("zwt shell-init", () => {
  for (const shell of ["zsh", "bash"] as const) {
    it.skipIf(!shellAvailable(shell))(`prints a ${shell} function with valid syntax`, () => {
      const result = zwt("shell-init", shell)
      expect(result.status).toBe(0)
      expect(result.stdout).toBe(renderShellInit(shell))
      expect(result.stdout).toContain("zwt() {")
      expect(result.stdout).toContain("command zwt path")
      const file = join(root, `init.${shell}`)
      writeFileSync(file, result.stdout)
      const check = spawnSync(shell, ["-n", file], { encoding: "utf8" })
      expect(check.status).toBe(0)
      expect(check.stderr).toBe("")
    })
  }

  it("rejects an unsupported shell", () => {
    const result = zwt("shell-init", "fish")
    expect(result.status).not.toBe(0)
  })
})

describe("zwt cd shell function", () => {
  for (const shell of ["zsh", "bash"] as const) {
    it.skipIf(!shellAvailable(shell))(`changes directory in ${shell} and stays put when the slug is missing`, () => {
      const script = [
        `eval "$(zwt shell-init ${shell})"`,
        "zwt cd login || exit 20",
        "pwd",
        "zwt cd missing-slug",
        "echo missing_status=$?",
        "pwd",
        "zwt cd",
        "echo empty_status=$?",
        "pwd",
        "zwt --version >/dev/null && echo passthrough=ok",
        ""
      ].join("\n")
      const result = spawnSync(shell, ["-c", script], {
        cwd: repo,
        env: { ...runEnv, PATH: `${binDir}:${process.env.PATH ?? ""}` },
        encoding: "utf8"
      })
      expect(result.status).toBe(0)
      const lines = result.stdout.trim().split("\n")
      expect(lines[0]).toBe(worktree("login"))
      expect(lines[1]).toMatch(/^missing_status=[1-9]/)
      expect(lines[2]).toBe(worktree("login"))
      expect(lines[3]).toMatch(/^empty_status=[1-9]/)
      expect(lines[4]).toBe(worktree("login"))
      expect(lines[5]).toBe("passthrough=ok")
    })
  }

  it("explains that the binary cannot change the parent directory", () => {
    const result = zwt("cd", "login")
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("zwt shell-init")
  })
})

describe("zwt --completions", () => {
  for (const shell of ["zsh", "bash"] as const) {
    it.skipIf(!shellAvailable(shell))(`generates a ${shell} completion script that lists path, cd and shell-init`, () => {
      const result = zwt("--completions", shell)
      expect(result.status).toBe(0)
      expect(result.stdout).toContain("path")
      expect(result.stdout).toContain("shell-init")
      const file = join(root, `comp.${shell}`)
      writeFileSync(file, result.stdout)
      const check = spawnSync(shell, ["-n", file], { encoding: "utf8" })
      expect(check.status).toBe(0)
    })
  }
})
