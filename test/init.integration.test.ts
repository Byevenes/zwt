import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const root = realpathSync(mkdtempSync(join(tmpdir(), "zwt-init-")))
const home = join(root, "home")
const configPath = join(root, "out", "zwt.toml")
const gitconfig = join(home, ".gitconfig")
const main = new URL("../src/main.ts", import.meta.url).pathname
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")))
const runEnv = {
  ...env,
  HOME: home,
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_STATE_HOME: join(home, ".local", "state"),
  GIT_CONFIG_NOSYSTEM: "1"
}
const zwt = (...args: Array<string>) => spawnSync(process.execPath, [main, ...args], { cwd: root, env: runEnv, encoding: "utf8" })

const personal = [
  "[user]",
  "\tname = Jane Doe",
  "\temail = jane@example.com"
].join("\n")
const work = [
  "[user]",
  "\tname = Jane Doe",
  "\temail = jane.doe@example.com"
].join("\n")

beforeAll(() => {
  mkdirSync(join(home, ".config", "git"), { recursive: true })
  writeFileSync(join(home, ".config", "git", "config"), [
    "[includeIf \"gitdir:~/personal/\"]",
    "\tpath = ~/.config/git/personal"
  ].join("\n"))
  writeFileSync(join(home, ".config", "git", "personal"), personal)
  writeFileSync(join(home, ".config", "git", "work"), work)
  writeFileSync(gitconfig, [
    "[user]",
    "\tname = Global Jane",
    "\temail = global@example.com",
    "[includeIf \"gitdir:~/work/\"]",
    "\tpath = ~/.config/git/work"
  ].join("\n"))
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("zwt init end to end (temp HOME)", () => {
  it("without --import-includeif writes the starter and names the identities it left out", () => {
    const skipped = join(root, "skipped.toml")
    const result = zwt("init", "--config", skipped)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(`wrote starter ${skipped}`)
    expect(result.stdout).toContain("note: 2 includeIf identities in your git config were not imported")
    expect(result.stdout).toContain("--import-includeif")
    const written = readFileSync(skipped, "utf8")
    expect(written).not.toContain("jane.doe@example.com")
    expect(written).not.toContain("~/work/**")
  })

  it("imports includeIf identities into zwt.toml and passes config check", () => {
    const before = readFileSync(gitconfig, "utf8")
    const result = zwt("init", "--import-includeif", "--config", configPath)
    expect(result.status).toBe(0)
    expect(result.stderr).toBe("")
    expect(result.stdout).toContain(`wrote ${configPath} (2 identities)`)
    const written = readFileSync(configPath, "utf8")
    expect(written).toContain("email = \"jane@example.com\"")
    expect(written).toContain("email = \"jane.doe@example.com\"")
    expect(written).toContain("match = \"~/personal/**\"")
    expect(written).toContain("match = \"~/work/**\"")
    expect(written).not.toContain("global@example.com")
    expect(readFileSync(gitconfig, "utf8")).toBe(before)
    expect(readFileSync(join(home, ".config", "git", "personal"), "utf8")).toBe(personal)

    const check = zwt("config", "check", "--config", configPath)
    expect(check.status).toBe(0)
    expect(check.stdout).toContain(`ok ${configPath}: 2 identities, 2 profiles`)
  })

  it("refuses to overwrite an existing zwt.toml without confirmation", () => {
    const before = readFileSync(configPath, "utf8")
    const gitBefore = readFileSync(gitconfig, "utf8")
    const result = zwt("init", "--config", configPath)
    expect(result.status).not.toBe(0)
    expect(`${result.stdout}\n${result.stderr}`).toContain(`refusing to overwrite ${configPath}`)
    expect(readFileSync(configPath, "utf8")).toBe(before)
    expect(readFileSync(gitconfig, "utf8")).toBe(gitBefore)
  })

  it("dry-run prints the file it would write and does not create it", () => {
    const starter = join(root, "dry", "zwt.toml")
    const result = zwt("--dry-run", "init", "--yes", "--config", starter)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(`would write starter ${starter}`)
    expect(result.stdout).toContain(`--- ${starter}`)
    expect(result.stdout).toContain("version = 1")
    expect(result.stdout).toContain("dry-run: planned writes")
    expect(result.stdout).toContain(`[fs] write ${starter}`)
    expect(() => readFileSync(starter, "utf8")).toThrow()
    expect(readFileSync(gitconfig, "utf8")).toContain("global@example.com")
  })

  it("the starter takes name and email from the global git config", () => {
    const starter = join(root, "from-git.toml")
    const result = zwt("init", "--config", starter)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(`wrote starter ${starter} (identity global@example.com)`)
    const written = readFileSync(starter, "utf8")
    expect(written).toContain('name = "Global Jane"')
    expect(written).toContain('email = "global@example.com"')
    expect(written).not.toContain("Jane Doe")
  })

  it("without a git user nor --name and --email it writes nothing and says how to fix it", () => {
    const bare = join(root, "no-user-home")
    mkdirSync(bare, { recursive: true })
    const starter = join(root, "no-user.toml")
    const run = (...extra: Array<string>) =>
      spawnSync(process.execPath, [main, "init", "--config", starter, ...extra], {
        cwd: root,
        env: { ...runEnv, HOME: bare, XDG_CONFIG_HOME: join(bare, ".config"), XDG_STATE_HOME: join(bare, ".local", "state") },
        encoding: "utf8"
      })
    const refused = run()
    expect(refused.status).not.toBe(0)
    expect(refused.stderr).toContain("git config has no user.name")
    expect(refused.stderr).toContain("--name and --email")
    expect(() => readFileSync(starter, "utf8")).toThrow()
    const given = run("--name", "Flag Dev", "--email", "flag.dev@example.org")
    expect(given.status).toBe(0)
    expect(readFileSync(starter, "utf8")).toContain('email = "flag.dev@example.org"')
  })

  it("--import-includeif writes the base_branch each folder's repos really use", () => {
    const baseHome = join(root, "base-home")
    const clients = join(root, "clients")
    const git = (cwd: string, ...args: Array<string>) => spawnSync("git", args, { cwd, env: { ...runEnv, HOME: baseHome }, encoding: "utf8" })
    const remoteWith = (name: string, branch: string) => {
      const bare = join(root, `remote-${name}.git`)
      git(root, "init", "-q", "--bare", "-b", branch, bare)
      const seed = join(root, `seed-${name}`)
      git(root, "init", "-q", "-b", branch, seed)
      git(seed, "-c", "user.name=Jane", "-c", "user.email=jane@example.com", "commit", "-q", "--allow-empty", "-m", "init")
      git(seed, "push", "-q", bare, branch)
      return bare
    }
    const clone = (name: string, branch: string, dest: string) => {
      mkdirSync(join(dest, ".."), { recursive: true })
      expect(git(root, "clone", "-q", remoteWith(name, branch), dest).status).toBe(0)
    }
    mkdirSync(join(baseHome, ".config"), { recursive: true })
    for (const folder of ["acme", "empty"]) {mkdirSync(join(clients, folder), { recursive: true })}
    clone("api", "develop", join(clients, "acme", "api"))
    clone("web", "develop", join(clients, "acme", "web"))
    clone("ui", "uat", join(clients, "acme", "ui"))
    writeFileSync(join(baseHome, ".gitconfig"), [
      "[user]",
      "\tname = Global Jane",
      "\temail = global@example.com",
      `[includeIf "gitdir:${clients}/acme/"]`,
      `\tpath = ${join(baseHome, "acme.gitconfig")}`,
      `[includeIf "gitdir:${clients}/empty/"]`,
      `\tpath = ${join(baseHome, "empty.gitconfig")}`
    ].join("\n"))
    writeFileSync(join(baseHome, "acme.gitconfig"), "[user]\n\tname = Acme Dev\n\temail = dev@acme.example\n")
    writeFileSync(join(baseHome, "empty.gitconfig"), "[user]\n\tname = Empty Dev\n\temail = dev@empty.example\n")
    const target = join(root, "base-out", "zwt.toml")
    const result = spawnSync(process.execPath, [main, "init", "--import-includeif", "--config", target], {
      cwd: root,
      env: { ...runEnv, HOME: baseHome, XDG_CONFIG_HOME: join(baseHome, ".config") },
      encoding: "utf8"
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("(2 identities)")
    expect(result.stdout).toContain("note: 1 repo with another base got a [[project]]")
    expect(result.stdout).toContain(`note: no base_branch for ${clients}/empty/**`)
    const written = readFileSync(target, "utf8")
    const acme = written.slice(written.indexOf(`match = "${clients}/acme/**"`), written.indexOf("[[profile]]", written.indexOf("acme/**")))
    expect(acme).toContain('base_branch = "develop"')
    expect(written).toContain(`path = "${join(clients, "acme", "ui")}"`)
    expect(written).toContain('base_branch = "uat"')
    expect(written).not.toContain('base_branch = "main"')
    const empty = written.slice(written.indexOf(`match = "${clients}/empty/**"`), written.indexOf("[[project]]"))
    expect(empty).not.toContain("base_branch")
    const check = spawnSync(process.execPath, [main, "config", "check", "--config", target], { cwd: root, env: { ...runEnv, HOME: baseHome }, encoding: "utf8" })
    expect(check.status).toBe(0)
  })

  it("writes a starter when git has no includeIf identity", () => {
    const emptyHome = join(root, "empty-home")
    mkdirSync(emptyHome, { recursive: true })
    const starter = join(root, "starter.toml")
    const result = spawnSync(process.execPath, [main, "init", "--config", starter, "--name", "Starter Dev", "--email", "starter.dev@example.org"], {
      cwd: root,
      env: {
        ...runEnv,
        HOME: emptyHome,
        XDG_CONFIG_HOME: join(emptyHome, ".config"),
        XDG_STATE_HOME: join(emptyHome, ".local", "state")
      },
      encoding: "utf8"
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(`wrote starter ${starter}`)
    const check = zwt("config", "check", "--config", starter)
    expect(check.status).toBe(0)
    expect(check.stdout).toContain("1 identities, 1 profiles")
    expect(readFileSync(starter, "utf8")).toContain("starter.dev@example.org")
    expect(readFileSync(starter, "utf8")).not.toContain("jane@example.com")
    expect(readFileSync(starter, "utf8")).toContain("~/personal/**")
  })

  it("--yes replaces an existing file", () => {
    const before = readFileSync(gitconfig, "utf8")
    writeFileSync(configPath, "version = 0\n")
    const result = zwt("init", "--yes", "--config", configPath)
    expect(result.status).toBe(0)
    expect(readFileSync(configPath, "utf8")).toContain("global@example.com")
    expect(readFileSync(configPath, "utf8")).not.toContain("version = 0")
    expect(readFileSync(gitconfig, "utf8")).toBe(before)
  })
})
