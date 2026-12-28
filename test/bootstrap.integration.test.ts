import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const root = realpathSync(mkdtempSync(join(tmpdir(), "zwt-bootstrap-")))
const home = join(root, "home")
const repo = join(home, "work", "acme", "web")
const bin = join(root, "bin")
const outside = join(root, "outside.txt")
const main = new URL("../src/main.ts", import.meta.url).pathname
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")))
const stateHome = join(home, ".local", "state")
const runEnv = {
  ...env,
  HOME: home,
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_STATE_HOME: stateHome,
  GIT_CONFIG_NOSYSTEM: "1",
  PATH: `${bin}${delimiter}${env.PATH ?? ""}`
}
const secret = "dotenv-secret-value"
const localSecret = "local-secret-value"
const nestedSecret = "nested-secret-value"
const outsideSecret = "outside-secret-value"
const secrets = [secret, localSecret, nestedSecret, outsideSecret]
const git = (cwd: string, ...args: Array<string>) =>
  execFileSync("git", args, { cwd, env: runEnv, stdio: ["ignore", "pipe", "ignore"] }).toString().trim()
const zwt = (...args: Array<string>) =>
  spawnSync(process.execPath, [main, ...args], { cwd: repo, env: runEnv, encoding: "utf8" })
const worktree = (slug: string) => join(home, "work", "acme", "worktrees", "web", slug)
const logFile = join(stateHome, "zwt", "actions.log")

const baseToml = [
  "version = 1",
  "[identity.work]",
  'name = "Jane Doe"',
  'email = "jane@example.com"',
  "[[profile]]",
  'match = "~/work/acme/**"',
  'identity = "work"',
  'base_branch = "main"',
  'branch_prefix = "feature/"'
].join("\n")

const writeConfig = (name: string, body: string) => {
  const path = join(root, `${name}.toml`)
  writeFileSync(path, `${baseToml}\n${body}\n`)
  return path
}

const logEntries = () => {
  if (!existsSync(logFile)) {return []}
  return readFileSync(logFile, "utf8").split("\n").flatMap((line) => {
    if (line.trim() === "") {return []}
    try {
      const value: unknown = JSON.parse(line)
      if (typeof value !== "object" || value === null || !("command" in value)) {return []}
      const command = value.command
      const result = "result" in value ? value.result : ""
      return typeof command === "string" && typeof result === "string" ? [{ command, result }] : []
    } catch {
      return []
    }
  })
}

const assertNoSecrets = (text: string) => {
  for (const value of secrets) {expect(text).not.toContain(value)}
}

const copyBody = [
  'copy_files = [".env", ".env.*", "apps/web/.env", "apps/web/keep.env"]',
  'post_create = ["zwt-mark marker-name"]'
].join("\n")

beforeAll(() => {
  mkdirSync(join(home, ".config", "zwt"), { recursive: true })
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, "zwt-mark"), [
    "#!/bin/sh",
    String.raw`printf '%s\n' "$PWD" > post-create-cwd`,
    String.raw`printf '%s\n' "$#" > post-create-argc`,
    String.raw`printf '%s\n' "$1" > post-create-arg1`,
    ""
  ].join("\n"))
  writeFileSync(join(bin, "zwt-append"), [
    "#!/bin/sh",
    String.raw`printf 'ran\n' >> post-create-runs`,
    ""
  ].join("\n"))
  writeFileSync(join(bin, "zwt-fail"), ["#!/bin/sh", "exit 3", ""].join("\n"))
  chmodSync(join(bin, "zwt-mark"), 0o755)
  chmodSync(join(bin, "zwt-append"), 0o755)
  chmodSync(join(bin, "zwt-fail"), 0o755)
  git(root, "init", "-q", "-b", "main", repo)
  git(repo, "config", "user.email", "jane@example.com")
  git(repo, "config", "user.name", "Jane Doe")
  mkdirSync(join(repo, "apps", "web"), { recursive: true })
  writeFileSync(join(repo, "apps", "web", "keep.env"), "committed\n")
  git(repo, "add", "apps/web/keep.env")
  git(repo, "commit", "-q", "-m", "keep")
  writeFileSync(join(repo, "apps", "web", "keep.env"), "dirty-main\n")
  const envFile = join(repo, ".env")
  writeFileSync(envFile, `${secret}\n`)
  chmodSync(envFile, 0o640)
  writeFileSync(join(repo, ".env.local"), `${localSecret}\n`)
  writeFileSync(join(repo, "apps", "web", ".env"), `${nestedSecret}\n`)
  writeFileSync(outside, `${outsideSecret}\n`)
  symlinkSync(outside, join(repo, ".env.outside"))
})

const releaseLocks = () => {
  for (const path of [join(repo, "data", "pg"), join(repo, "sealed")]) {
    if (existsSync(path)) {chmodSync(path, 0o755)}
  }
  const envFile = join(repo, ".env")
  if (existsSync(envFile)) {chmodSync(envFile, 0o640)}
}

afterAll(() => {
  releaseLocks()
  rmSync(root, { recursive: true, force: true })
})

describe("zwt new bootstrap", () => {
  it("mentions --no-bootstrap in help", () => {
    const help = zwt("new", "--help")
    expect(help.status).toBe(0)
    expect(help.stdout).toContain("--no-bootstrap")
    expect(help.stdout).toContain("copy_files")
  })

  it("copies dotenv files, skips a symlink and an existing destination, and runs post_create in the worktree", () => {
    const config = writeConfig("copy", copyBody)
    const result = zwt("new", "copy-env", "--yes", "--config", config)
    const tree = worktree("copy-env")
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    assertNoSecrets(`${result.stdout}\n${result.stderr}`)
    expect(result.stdout).toContain("copied .env")
    expect(result.stdout).toContain("copied .env.local")
    expect(result.stdout).toContain("copied apps/web/.env")
    expect(result.stdout).not.toContain("copied apps/web/keep.env")
    expect(result.stdout).not.toContain("copied .env.outside")
    expect(readFileSync(join(tree, ".env"), "utf8")).toBe(`${secret}\n`)
    expect(lstatSync(join(tree, ".env")).mode & 0o777).toBe(0o640)
    expect(readFileSync(join(tree, ".env.local"), "utf8")).toBe(`${localSecret}\n`)
    expect(readFileSync(join(tree, "apps", "web", ".env"), "utf8")).toBe(`${nestedSecret}\n`)
    expect(readFileSync(join(tree, "apps", "web", "keep.env"), "utf8")).toBe("committed\n")
    expect(existsSync(join(tree, ".env.outside"))).toBe(false)
    expect(existsSync(join(tree, "pwned"))).toBe(false)
    expect(existsSync(join(repo, "pwned"))).toBe(false)
    expect(realpathSync(readFileSync(join(tree, "post-create-cwd"), "utf8").trim())).toBe(realpathSync(tree))
    expect(readFileSync(join(tree, "post-create-argc"), "utf8").trim()).toBe("1")
    expect(readFileSync(join(tree, "post-create-arg1"), "utf8").trim()).toBe("marker-name")
    const copies = logEntries().filter((entry) => entry.command.startsWith("copy "))
    expect(copies.map((entry) => entry.command).sort()).toEqual([
      "copy .env",
      "copy .env.local",
      "copy apps/web/.env"
    ])
    for (const entry of copies) {
      expect(entry.result).toBe("ok")
      expect(entry.command.startsWith("copy /")).toBe(false)
      expect(entry.command).not.toContain(root)
      assertNoSecrets(`${entry.command} ${entry.result}`)
    }
    assertNoSecrets(existsSync(logFile) ? readFileSync(logFile, "utf8") : "")
  })

  it("dry-run prints the plan and creates no file and runs no command", () => {
    const config = writeConfig("dry", copyBody)
    const before = logEntries().length
    const result = zwt("--dry-run", "new", "dry-copy", "--config", config)
    const tree = worktree("dry-copy")
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    assertNoSecrets(`${result.stdout}\n${result.stderr}`)
    expect(result.stdout).toContain("would copy .env")
    expect(result.stdout).toContain("would copy .env.local")
    expect(result.stdout).toContain("would copy apps/web/.env")
    expect(result.stdout).not.toContain("would copy apps/web/keep.env")
    expect(result.stdout).not.toContain("copied ")
    expect(result.stdout).toContain("would run zwt-mark marker-name")
    expect(result.stdout).toContain("[fs] copy .env")
    expect(existsSync(tree)).toBe(false)
    expect(logEntries().length).toBe(before)
  })

  it("skips copy and post_create when --no-bootstrap is set", () => {
    const config = writeConfig("skip", copyBody)
    const result = zwt("new", "no-boot", "--no-bootstrap", "--config", config)
    const tree = worktree("no-boot")
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    expect(result.stdout).toContain(`created ${tree}`)
    expect(result.stdout).not.toContain("copied ")
    expect(result.stdout).not.toContain("would run")
    expect(existsSync(tree)).toBe(true)
    expect(existsSync(join(tree, ".env"))).toBe(false)
    expect(existsSync(join(tree, "post-create-cwd"))).toBe(false)
  })

  it("keeps the worktree when post_create fails and names the command and exit code", () => {
    const config = writeConfig("fail", [
      'copy_files = [".env"]',
      'post_create = ["zwt-fail", "zwt-mark"]'
    ].join("\n"))
    const result = zwt("new", "fail-cmd", "--yes", "--config", config)
    const tree = worktree("fail-cmd")
    expect(result.status).not.toBe(0)
    assertNoSecrets(`${result.stdout}\n${result.stderr}`)
    expect(result.stderr).toContain("zwt-fail failed (exit 3)")
    expect(result.stderr).toContain("fix:")
    expect(result.stderr).toContain(tree)
    expect(result.stderr).not.toContain("HOME=")
    expect(existsSync(tree)).toBe(true)
    expect(readFileSync(join(tree, ".env"), "utf8")).toBe(`${secret}\n`)
    expect(existsSync(join(tree, "post-create-cwd"))).toBe(false)
  })

  it("fails with a tagged fix when the post_create executable is missing", () => {
    const config = writeConfig("missing", 'post_create = ["zwt-missing-bin"]')
    const result = zwt("new", "missing-bin", "--yes", "--config", config)
    const tree = worktree("missing-bin")
    expect(result.status).not.toBe(0)
    assertNoSecrets(`${result.stdout}\n${result.stderr}`)
    expect(result.stderr).toContain("command not found: zwt-missing-bin")
    expect(result.stderr).toContain("fix:")
    expect(result.stderr).toContain("post_create")
    expect(existsSync(tree)).toBe(true)
  })

  it("does not copy or run again when the slug already exists", () => {
    const config = writeConfig("again", [
      'copy_files = [".env"]',
      'post_create = ["zwt-append"]'
    ].join("\n"))
    const first = zwt("new", "run-again", "--yes", "--config", config)
    const tree = worktree("run-again")
    expect(first.status, `${first.stdout}\n${first.stderr}`).toBe(0)
    expect(readFileSync(join(tree, "post-create-runs"), "utf8")).toBe("ran\n")
    rmSync(join(tree, ".env"))
    writeFileSync(join(repo, ".env"), "changed-secret\n")
    const copiesBefore = logEntries().filter((entry) => entry.command.startsWith("copy ")).length
    const second = zwt("new", "run-again", "--yes", "--config", config)
    expect(second.status).toBe(0)
    expect(second.stdout).toContain(`exists ${tree}`)
    expect(second.stdout).not.toContain("copied ")
    expect(existsSync(join(tree, ".env"))).toBe(false)
    expect(readFileSync(join(tree, "post-create-runs"), "utf8")).toBe("ran\n")
    expect(logEntries().filter((entry) => entry.command.startsWith("copy ")).length).toBe(copiesBefore)
    writeFileSync(join(repo, ".env"), `${secret}\n`)
    chmodSync(join(repo, ".env"), 0o640)
  })

  it("lets a project array replace the profile array", () => {
    const replaced = writeConfig("project", [
      'copy_files = [".env"]',
      'post_create = ["zwt-append"]',
      "[[project]]",
      `path = ${JSON.stringify(repo)}`,
      'copy_files = [".env.local"]',
      'post_create = ["zwt-mark marker-name"]'
    ].join("\n"))
    const result = zwt("new", "proj-win", "--yes", "--config", replaced)
    const tree = worktree("proj-win")
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    expect(existsSync(join(tree, ".env"))).toBe(false)
    expect(readFileSync(join(tree, ".env.local"), "utf8")).toBe(`${localSecret}\n`)
    expect(readFileSync(join(tree, "post-create-argc"), "utf8").trim()).toBe("1")
    expect(existsSync(join(tree, "post-create-runs"))).toBe(false)

    const empty = writeConfig("empty-project", [
      'copy_files = [".env"]',
      'post_create = ["zwt-append"]',
      "[[project]]",
      `path = ${JSON.stringify(repo)}`,
      "copy_files = []",
      "post_create = []"
    ].join("\n"))
    const skipped = zwt("new", "proj-empty", "--config", empty)
    const emptyTree = worktree("proj-empty")
    expect(skipped.status, `${skipped.stdout}\n${skipped.stderr}`).toBe(0)
    expect(existsSync(emptyTree)).toBe(true)
    expect(existsSync(join(emptyTree, ".env"))).toBe(false)
    expect(existsSync(join(emptyTree, "post-create-runs"))).toBe(false)
  })

  it("copies .env when a directory cannot be read", () => {
    const blocked = join(repo, "data", "pg")
    const sealed = join(repo, "sealed")
    mkdirSync(blocked, { recursive: true })
    writeFileSync(join(blocked, "state"), "pg\n")
    chmodSync(blocked, 0o000)
    mkdirSync(sealed)
    writeFileSync(join(sealed, "local.env"), "not-copied\n")
    chmodSync(sealed, 0o000)
    try {
      const config = writeConfig("blocked-dir", 'copy_files = [".env", "sealed/local.env"]')
      const result = zwt("new", "blocked-dir", "--config", config)
      const tree = worktree("blocked-dir")
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
      assertNoSecrets(`${result.stdout}\n${result.stderr}`)
      expect(result.stdout).toContain(`created ${tree}`)
      expect(result.stdout).toContain("copied .env")
      expect(result.stdout).not.toContain("not-copied")
      expect(readFileSync(join(tree, ".env"), "utf8")).toBe(`${secret}\n`)
      expect(existsSync(join(tree, "sealed", "local.env"))).toBe(false)
    } finally {
      releaseLocks()
    }
  })

  it("reports a copy failure when the matched file cannot be read and keeps the worktree", () => {
    chmodSync(join(repo, ".env"), 0o000)
    try {
      const config = writeConfig("blocked-env", 'copy_files = [".env"]')
      const result = zwt("new", "blocked-env", "--config", config)
      const tree = worktree("blocked-env")
      const output = `${result.stdout}\n${result.stderr}`
      expect(result.status, output).not.toBe(0)
      assertNoSecrets(output)
      expect(result.stderr).toContain("error: copy .env failed (EACCES)")
      expect(result.stderr).toContain("fix:")
      expect(result.stderr).toContain(tree)
      expect(output).not.toContain(secret)
      expect(existsSync(tree)).toBe(true)
      expect(existsSync(join(tree, ".env"))).toBe(false)
    } finally {
      releaseLocks()
    }
  })

  it("skips post_create without --yes when there is no terminal to confirm on", () => {
    const config = writeConfig("no-yes", 'post_create = ["zwt-append"]')
    const result = zwt("new", "no-yes", "--config", config)
    const tree = worktree("no-yes")
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    expect(result.stdout).toContain(`created ${tree}`)
    expect(result.stdout).toContain("post_create:\n  zwt-append")
    expect(result.stdout).toContain("skipped post_create (pass --yes to run it)")
    expect(existsSync(tree)).toBe(true)
    expect(existsSync(join(tree, "post-create-runs"))).toBe(false)
  })

  it("runs post_create with --yes and shows the commands first", () => {
    const config = writeConfig("with-yes", 'post_create = ["zwt-append"]')
    const result = zwt("new", "with-yes", "--yes", "--config", config)
    const tree = worktree("with-yes")
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    expect(result.stdout).toContain("post_create:\n  zwt-append")
    expect(result.stdout).not.toContain("skipped post_create")
    expect(readFileSync(join(tree, "post-create-runs"), "utf8")).toBe("ran\n")
  })

  it("dry-run prints post_create without --yes and runs nothing", () => {
    const config = writeConfig("dry-no-yes", 'post_create = ["zwt-append"]')
    const result = zwt("--dry-run", "new", "dry-no-yes", "--config", config)
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    expect(result.stdout).toContain("would run zwt-append")
    expect(result.stdout).not.toContain("skipped post_create")
    expect(existsSync(worktree("dry-no-yes"))).toBe(false)
  })

  it("runs post_create on a terminal only after the confirmation is accepted", () => {
    const config = writeConfig("tty", 'post_create = ["zwt-append"]')
    const driver = [
      "import os, pty, select, sys",
      "reply, command = sys.argv[1], sys.argv[2:]",
      "pid, fd = pty.fork()",
      "if pid == 0:",
      "    os.execvp(command[0], command)",
      "seen = b''",
      "sent = False",
      "while True:",
      "    ready, _, _ = select.select([fd], [], [], 20)",
      "    if not ready:",
      "        break",
      "    try:",
      "        data = os.read(fd, 4096)",
      "    except OSError:",
      "        break",
      "    if not data:",
      "        break",
      "    seen += data",
      "    sys.stdout.buffer.write(data)",
      "    sys.stdout.buffer.flush()",
      "    if not sent and b'Run post_create' in seen:",
      String.raw`        os.write(fd, (reply + '\r').encode())`,
      "        sent = True",
      "_, status = os.waitpid(pid, 0)",
      "sys.exit(os.waitstatus_to_exitcode(status))"
    ].join("\n")
    const answer = (slug: string, reply: string) =>
      spawnSync("python3", ["-c", driver, reply, process.execPath, main, "new", slug, "--config", config], {
        cwd: repo,
        env: { ...runEnv, CI: "" },
        encoding: "utf8"
      })
    const declined = answer("tty-no", "n")
    const declinedTree = worktree("tty-no")
    expect(declined.status, `${declined.stdout}\n${declined.stderr}`).toBe(0)
    expect(declined.stdout).toContain("Run post_create in")
    expect(declined.stdout).toContain("skipped post_create")
    expect(existsSync(declinedTree)).toBe(true)
    expect(existsSync(join(declinedTree, "post-create-runs"))).toBe(false)
    const accepted = answer("tty-yes", "y")
    const acceptedTree = worktree("tty-yes")
    expect(accepted.status, `${accepted.stdout}\n${accepted.stderr}`).toBe(0)
    expect(accepted.stdout).toContain("Run post_create in")
    expect(readFileSync(join(acceptedTree, "post-create-runs"), "utf8")).toBe("ran\n")
  })
})
