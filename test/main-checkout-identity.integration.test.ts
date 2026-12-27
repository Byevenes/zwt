import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { doctorRepo, doctorRepos } from "./doctor-json.ts"

const root = realpathSync(mkdtempSync(join(tmpdir(), "zwt-main-identity-")))
const home = join(root, "home")
const repo = join(root, "repo")
const linked = join(root, "linked")
const configPath = join(root, "zwt.toml")
const main = new URL("../src/main.ts", import.meta.url).pathname
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")))
const runEnv = { ...env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), GIT_CONFIG_NOSYSTEM: "1" }
const git = (cwd: string, ...args: Array<string>) => execFileSync("git", args, { cwd, env: runEnv, encoding: "utf8" }).trim()
const zwt = (cwd: string, ...args: Array<string>) =>
  spawnSync(process.execPath, [main, ...args], { cwd, env: runEnv, encoding: "utf8" })
const localList = () => git(repo, "config", "--local", "--list")

beforeAll(() => {
  mkdirSync(home, { recursive: true })
  git(root, "init", "-q", "-b", "main", repo)
  git(repo, "-c", "user.name=Setup", "-c", "user.email=setup@example.com", "commit", "-q", "--allow-empty", "-m", "init")
  git(repo, "worktree", "add", "-q", "-b", "feature", linked)
  const toplevel = git(repo, "rev-parse", "--show-toplevel")
  writeFileSync(
    configPath,
    [
      "version = 1",
      "[identity.personal]",
      'name = "Jane Doe"',
      'email = "jane@example.com"',
      "[[project]]",
      `path = "${toplevel}"`,
      'identity = "personal"'
    ].join("\n")
  )
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("identity in the main checkout (docs/adr/0003)", () => {
  it("doctor warns, exits zero and writes nothing when the main checkout has no email", () => {
    const before = localList()
    const result = zwt(repo, "doctor", "--config", configPath)
    expect(result.stderr).toBe("")
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("identity warn")
    expect(result.stdout).toContain("main checkout")
    expect(result.stdout).toContain("jane@example.com")
    expect(result.stdout).not.toContain("fix:")
    expect(localList()).toBe(before)
  })

  it("doctor --all reports the same row as a warn, not a failure", () => {
    const result = zwt(root, "doctor", "--all", "--output", "json", "--config", configPath)
    expect(result.status).toBe(0)
    const row = doctorRepos(result.stdout)[0]
    expect(row?.status).toBe("warn")
    expect(row?.currentEmail).toBe("(unset)")
    expect(row?.checks[0]?.status).toBe("warn")
  })

  it("doctor --output json keeps the warn status for one repo", () => {
    const result = zwt(repo, "doctor", "--output", "json", "--config", configPath)
    expect(result.status).toBe(0)
    expect(doctorRepo(result.stdout).status).toBe("warn")
  })

  it("identity check prints the expected email and a note, and exits zero", () => {
    const result = zwt(repo, "identity", "check", "--config", configPath)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("effective: (unset)")
    expect(result.stdout).toContain("expected: jane@example.com")
    expect(result.stdout).toContain("note: main checkout")
  })

  it("a linked worktree with no email is still a failure", () => {
    const result = zwt(linked, "doctor", "--config", configPath)
    expect(result.status).toBe(1)
    expect(result.stdout).toContain("identity fail")
    expect(zwt(linked, "identity", "check", "--config", configPath).status).toBe(1)
  })

  it("another email in the main checkout is still a failure", () => {
    git(repo, "config", "user.email", "other@example.com")
    try {
      const result = zwt(repo, "doctor", "--config", configPath)
      expect(result.status).toBe(1)
      expect(result.stdout).toContain("identity fail")
      expect(zwt(repo, "identity", "check", "--config", configPath).status).toBe(1)
    } finally {
      git(repo, "config", "--unset", "user.email")
    }
  })
})

const dummyKey = join(home, ".ssh", "id_acme_missing")
const expectedSsh = `ssh -i '${dummyKey}' -o IdentitiesOnly=yes`
const sshConfigPath = join(root, "ssh.toml")
const inheritedSsh = "ssh -i '/other/key' -o IdentitiesOnly=yes"

describe("SSH command in the main checkout (docs/adr/0003, 0005)", () => {
  beforeAll(() => {
    git(repo, "config", "user.name", "Jane Doe")
    git(repo, "config", "user.email", "jane@example.com")
    writeFileSync(
      sshConfigPath,
      [
        "version = 1",
        "[identity.personal]",
        'name = "Jane Doe"',
        'email = "jane@example.com"',
        `ssh_key = "${dummyKey}"`,
        "[[project]]",
        `path = "${git(repo, "rev-parse", "--show-toplevel")}"`,
        'identity = "personal"'
      ].join("\n")
    )
  })

  it("doctor warns and identity check notes when the main checkout has no SSH command", () => {
    const doctor = zwt(repo, "doctor", "--config", sshConfigPath)
    expect(doctor.status).toBe(0)
    expect(doctor.stdout).toContain("sshCommand warn")
    expect(doctor.stdout).toContain("main checkout has no SSH command")
    expect(doctor.stdout).toContain(expectedSsh)
    expect(doctor.stdout).not.toContain("fix:")
    const check = zwt(repo, "identity", "check", "--config", sshConfigPath)
    expect(check.status).toBe(0)
    expect(check.stdout).toContain("effective ssh: (unset)")
    expect(check.stdout).toContain(`expected ssh: ${expectedSsh}`)
    expect(check.stdout).toContain("note: main checkout has no SSH command")
  })

  it("doctor warns and identity check notes when core.sshCommand is inherited from outside the repo", () => {
    writeFileSync(join(home, ".gitconfig"), `[core]\n\tsshCommand = ${inheritedSsh}\n`)
    try {
      const doctor = zwt(repo, "doctor", "--config", sshConfigPath)
      expect(doctor.status).toBe(0)
      expect(doctor.stdout).toContain("sshCommand warn")
      expect(doctor.stdout).toContain(inheritedSsh)
      expect(doctor.stdout).toContain("outside this repo")
      const check = zwt(repo, "identity", "check", "--config", sshConfigPath)
      expect(check.status).toBe(0)
      expect(check.stdout).toContain(`effective ssh: ${inheritedSsh}`)
      expect(check.stdout).toContain("note: main checkout uses SSH command")
    } finally {
      rmSync(join(home, ".gitconfig"), { force: true })
    }
  })

  it("a wrong core.sshCommand in the repo's own config still fails", () => {
    git(repo, "config", "core.sshCommand", inheritedSsh)
    try {
      const doctor = zwt(repo, "doctor", "--config", sshConfigPath)
      expect(doctor.status).toBe(1)
      expect(doctor.stdout).toContain("sshCommand fail")
      expect(zwt(repo, "identity", "check", "--config", sshConfigPath).status).toBe(1)
    } finally {
      git(repo, "config", "--unset", "core.sshCommand")
    }
  })
})
