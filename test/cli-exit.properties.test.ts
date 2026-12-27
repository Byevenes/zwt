import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest"
import { Schema } from "effect"
import { lower, word } from "./arbitraries.ts"
import { walkUserCommands, zwt as root } from "../src/cli.ts"

const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "zwt-exit-props-")))
const home = join(sandbox, "home")
const main = new URL("../src/main.ts", import.meta.url).pathname
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")))
const env = {
  ...baseEnv,
  HOME: home,
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_STATE_HOME: join(home, ".local", "state"),
  GIT_CONFIG_NOSYSTEM: "1"
}
const run = (...args: ReadonlyArray<string>) => {
  const result = spawnSync(process.execPath, [main, ...args], { cwd: sandbox, env, encoding: "utf8" })
  return { status: result.status, text: `${result.stdout}\n${result.stderr}`, stderr: result.stderr }
}

const commands = walkUserCommands(root).map((entry) => entry.command)
const runs = { timeout: 60_000, arbitrary: { runs: 8 } }

beforeAll(() => mkdirSync(home, { recursive: true }))
afterAll(() => rmSync(sandbox, { recursive: true, force: true }))

describe("exit codes (the properties Bombadil checks, run on every command)", () => {
  it("--help on the root and on every command prints USAGE, no ERROR, and exits 0", () => {
    for (const command of ["", ...commands]) {
      const result = run(...command.split(" ").filter((part) => part.length > 0), "--help")
      expect({ command, status: result.status }).toEqual({ command, status: 0 })
      expect(result.text).toContain("USAGE")
      expect(result.text).not.toContain("ERROR")
    }
  }, 120_000)

  it.prop("an unknown flag on any command prints USAGE plus ERROR and exits 1", {
    command: Schema.Literals(["", ...commands]),
    flag: word(lower, { min: 1, max: 6 })
  }, ({ command, flag }) => {
    const result = run(...command.split(" ").filter((part) => part.length > 0), `--zz-${flag.join("")}`)
    expect(result.status).toBe(1)
    expect(result.text).toContain("USAGE")
    expect(result.text).toContain("ERROR")
    expect(result.text).toContain("Unrecognized flag")
  }, runs)

  it.prop("an unknown subcommand exits 1 with ERROR and no stack trace", {
    name: word(lower, { min: 3, max: 8 })
  }, ({ name }) => {
    const result = run(`qq${name.join("")}`)
    expect(result.status).toBe(1)
    expect(result.text).toContain("ERROR")
    expect(result.text).not.toMatch(/Defect|Unhandled|\n\s+at .*\(/)
  }, runs)

  it("--wizard with empty stdin prints Wizard cancelled and exits 1", () => {
    const result = spawnSync(process.execPath, [main, "--wizard"], {
      cwd: sandbox,
      env,
      encoding: "utf8",
      input: "",
      timeout: 10_000
    })
    expect(result.status).toBe(1)
    expect(`${result.stdout}\n${result.stderr}`).toContain("Wizard cancelled.")
  })

  it.prop("a config path that does not exist is a typed error: exit 1, the path, a fix hint, no defect", {
    dirs: word(lower, { min: 1, max: 5 }),
    file: word(lower, { min: 1, max: 5 })
  }, ({ dirs, file }) => {
    const path = `${sandbox}/missing-${dirs.join("")}/${file.join("")}.toml`
    const result = run("config", "check", "--config", path)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("config not found")
    expect(result.stderr).toContain(path)
    expect(result.stderr).toContain("fix:")
    expect(result.text).not.toMatch(/Defect|Unhandled|\n\s+at .*\(/)
  }, runs)
})
