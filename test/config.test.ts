import { readFileSync } from "node:fs"
import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem } from "effect"
import { Config, defaultConfigPath, looksLikeToken, parseConfig, upsertProjectToml } from "../src/services/Config.ts"

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")

const branchTemplateProfile = (template: string) =>
  [
    "version = 1",
    "[identity.personal]",
    'name = "Ada"',
    'email = "ada@example.com"',
    "[[profile]]",
    'match = "~/work/**"',
    'identity = "personal"',
    `branch_template = ${JSON.stringify(template)}`
  ].join("\n")

const ticketPatternProfile = (pattern: string) =>
  [
    "version = 1",
    "[identity.personal]",
    'name = "Ada"',
    'email = "ada@example.com"',
    "[[profile]]",
    'match = "~/work/**"',
    'identity = "personal"',
    `ticket_pattern = ${JSON.stringify(pattern)}`,
    'branch_template = "{ticket}"'
  ].join("\n")

describe("zwt.toml schema", () => {
  it.effect("accepts the example config", () =>
    Effect.gen(function*() {
      const config = yield* parseConfig("valid.toml", fixture("valid.toml"))
      expect(Object.keys(config.identity)).toEqual(["personal", "work"])
      expect(config.profile?.[1]?.branch_prefix).toBe("feature/")
    }))

  it.effect("accepts the config sketch in README.md", () =>
    Effect.gen(function*() {
      const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8")
      const sketch = /```toml\n([\s\S]*?)```/.exec(readme.slice(readme.indexOf("## Config sketch")))?.[1] ?? ""
      const config = yield* parseConfig("README.md", sketch)
      expect(config.project?.[0]?.email).toBe("jane.ext@example.com")
      expect(config.profile?.[1]?.open_command).toBe("editor")
      expect(config.profile?.[1]?.agent_command).toBe("agent")
    }))

  it.effect("accepts the migration profile in README.md", () =>
    Effect.gen(function*() {
      const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8")
      const block = /```toml\n([\s\S]*?)```/.exec(readme.slice(readme.indexOf("### Migrate an existing project")))?.[1] ?? ""
      const config = yield* parseConfig("README.md", block)
      expect(config.profile?.[0]?.worktrees_dir).toBe("../worktrees")
      expect(config.profile?.[0]?.discover).toBe(true)
      expect(config.profile?.[0]?.post_create).toEqual(["bun install"])
    }))

  it.effect("reports schema issues with their TOML line", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(parseConfig("invalid.toml", fixture("invalid.toml")))
      expect(error._tag).toBe("ConfigInvalid")
      expect(error.issues).toContainEqual({
        path: "identity.personal.email",
        message: "must be an email address",
        line: 5
      })
      expect(error.fix).toContain("zwt config check")
    }))

  it.effect("rejects profiles that point to an unknown identity", () =>
    Effect.gen(function*() {
      const source = fixture("valid.toml").replace('identity = "work"', 'identity = "ghost"')
      const error = yield* Effect.flip(parseConfig("x.toml", source))
      expect(error.issues[0]).toMatchObject({ path: "profile[1].identity", line: 20 })
    }))

  it.effect("rejects token-like values and unknown keys", () =>
    Effect.gen(function*() {
      const tokenValue = fixture("valid.toml").replace('name = "Jane Doe"', `name = "ghp_${"a".repeat(36)}"`)
      const valueError = yield* Effect.flip(parseConfig("x.toml", tokenValue))
      expect(valueError.issues[0]?.message).toMatch(/secret token/)

      const tokenKey = `token = "abc"\n${fixture("valid.toml")}`
      const keyError = yield* Effect.flip(parseConfig("x.toml", tokenKey))
      expect(keyError.issues[0]?.path).toBe("token")
    }))

  it("recognises common token shapes only", () => {
    expect(looksLikeToken(`glpat-${"x".repeat(20)}`)).toBe(true)
    expect(looksLikeToken("AKIAABCDEFGHIJKLMNOP")).toBe(true)
    expect(looksLikeToken("feature/")).toBe(false)
    expect(looksLikeToken("jane@example.com")).toBe(false)
  })

  it.effect("reports malformed TOML as ConfigInvalid", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(parseConfig("x.toml", "version = 1\n[identity\n"))
      expect(error.issues[0]).toMatchObject({ path: "(toml)", line: 2 })
    }))

  it.effect("round-trips [[remote]] and rejects an unknown identity", () => {
    const remoteToml = [
      "version = 1",
      "",
      "[identity.personal]",
      'name = "Jane Doe"',
      'email = "jane@example.com"',
      "",
      "[identity.external]",
      'name = "Jane External"',
      'email = "jane.external@example.com"',
      "",
      "[[remote]]",
      'pattern = "github.com/other-org/"',
      'identity = "external"'
    ].join("\n")
    return Effect.gen(function*() {
      const config = yield* parseConfig("remote.toml", remoteToml)
      expect(config.remote).toEqual([{ pattern: "github.com/other-org/", identity: "external" }])
      const error = yield* Effect.flip(parseConfig("remote.toml", remoteToml.replace('identity = "external"', 'identity = "ghost"')))
      expect(error.issues[0]).toMatchObject({ path: "remote[0].identity", line: 13 })
      expect(error.issues[0]?.message).toContain('unknown identity "ghost"')
    })
  })

  it.effect("accepts profile launch commands and rejects a blank one", () =>
    Effect.gen(function*() {
      const source = [
        "version = 1",
        "[identity.personal]",
        'name = "Jane Doe"',
        'email = "jane@example.com"',
        "[[profile]]",
        'match = "~/personal/**"',
        'identity = "personal"',
        'open_command = "editor --flag"',
        'agent_command = "agent"'
      ].join("\n")
      const config = yield* parseConfig("launch.toml", source)
      expect(config.profile?.[0]?.open_command).toBe("editor --flag")
      expect(config.profile?.[0]?.agent_command).toBe("agent")
      const blank = yield* Effect.flip(parseConfig("launch.toml", source.replace('open_command = "editor --flag"', 'open_command = "   "')))
      expect(blank.issues[0]?.path).toBe("profile[0].open_command")
      expect(blank.issues[0]?.message).toMatch(/executable/)
    }))

  it.effect("rejects an empty [[remote]] pattern", () =>
    Effect.gen(function*() {
      const source = [
        "version = 1",
        "[identity.external]",
        'name = "Jane External"',
        'email = "jane.external@example.com"',
        "[[remote]]",
        'pattern = ""',
        'identity = "external"'
      ].join("\n")
      const error = yield* Effect.flip(parseConfig("remote.toml", source))
      expect(error.issues[0]?.path).toBe("remote[0].pattern")
      expect(error.issues[0]?.message).toMatch(/substring/)
    }))

  it.effect("accepts examples/zwt.toml", () =>
    Effect.gen(function*() {
      const example = readFileSync(new URL("../examples/zwt.toml", import.meta.url), "utf8")
      const config = yield* parseConfig("examples/zwt.toml", example)
      expect(config.remote?.[0]).toEqual({ pattern: "github.com/other-org/", identity: "external" })
      expect(config.identity.external?.email).toBe("jane.external@example.com")
      expect(config.profile?.[1]?.open_command).toBe("editor")
      expect(config.profile?.[0]?.agent_command).toBeUndefined()
    }))

  it.effect("parses an identity with and without ssh_key", () =>
    Effect.gen(function*() {
      const without = yield* parseConfig("ssh.toml", [
        "version = 1",
        "[identity.personal]",
        'name = "Jane Doe"',
        'email = "jane@example.com"'
      ].join("\n"))
      expect(without.identity.personal).toEqual({ name: "Jane Doe", email: "jane@example.com" })
      const withKey = yield* parseConfig("ssh.toml", [
        "version = 1",
        "[identity.work]",
        'name = "Jane Doe"',
        'email = "jane.doe@example.com"',
        'ssh_key = "~/.ssh/id_acme"'
      ].join("\n"))
      expect(withKey.identity.work).toEqual({
        name: "Jane Doe",
        email: "jane.doe@example.com",
        ssh_key: "~/.ssh/id_acme"
      })
    }))

  it.effect("rejects an empty ssh_key and a token-like ssh_key", () =>
    Effect.gen(function*() {
      const empty = yield* Effect.flip(parseConfig("ssh.toml", [
        "version = 1",
        "[identity.work]",
        'name = "Jane Doe"',
        'email = "jane.doe@example.com"',
        'ssh_key = ""'
      ].join("\n")))
      expect(empty.issues[0]?.path).toBe("identity.work.ssh_key")
      const token = yield* Effect.flip(parseConfig("ssh.toml", [
        "version = 1",
        "[identity.work]",
        'name = "Jane Doe"',
        'email = "jane.doe@example.com"',
        `ssh_key = "ghp_${"a".repeat(36)}"`
      ].join("\n")))
      expect(token.issues[0]?.path).toBe("identity.work.ssh_key")
      expect(token.issues[0]?.message).toMatch(/secret token/)
    }))

  it.effect("accepts a profile ticket pattern and branch template", () =>
    Effect.gen(function*() {
      const source = [
        "version = 1",
        "[identity.personal]",
        'name = "Ada"',
        'email = "ada@example.com"',
        "[[profile]]",
        'match = "~/work/**"',
        'identity = "personal"',
        'ticket_pattern = "[A-Z][A-Z0-9]+-[0-9]+"',
        'branch_template = "feature/{ticket}-{slug}"'
      ].join("\n")
      const config = yield* parseConfig("ticket.toml", source)
      expect(config.profile?.[0]?.ticket_pattern).toBe("[A-Z][A-Z0-9]+-[0-9]+")
      expect(config.profile?.[0]?.branch_template).toBe("feature/{ticket}-{slug}")
    }))

  it.effect("rejects branch templates with unknown or unbalanced placeholders", () =>
    Effect.gen(function*() {
      const unknown = yield* Effect.flip(parseConfig("t.toml", branchTemplateProfile("feature/{nope}")))
      expect(unknown.issues[0]).toMatchObject({ path: "profile[0].branch_template", line: 8 })
      expect(unknown.issues[0]?.message).toContain("{nope}")
      const open = yield* Effect.flip(parseConfig("t.toml", branchTemplateProfile("feature/{slug")))
      expect(open.issues[0]?.message).toMatch(/unmatched brace/)
      const close = yield* Effect.flip(parseConfig("t.toml", branchTemplateProfile("feature/slug}")))
      expect(close.issues[0]?.message).toMatch(/unmatched brace/)
      const doubled = yield* Effect.flip(parseConfig("t.toml", branchTemplateProfile("{{ticket}}")))
      expect(doubled.issues[0]?.message).toContain("unknown placeholder {{ticket}")
      const plain = yield* Effect.flip(parseConfig("t.toml", branchTemplateProfile("feature/static")))
      expect(plain.issues[0]?.message).toMatch(/must include/)
    }))

  it.effect("rejects ticket patterns that are not a non-empty regular expression", () =>
    Effect.gen(function*() {
      const star = yield* Effect.flip(parseConfig("t.toml", ticketPatternProfile("*")))
      expect(star.issues[0]?.path).toBe("profile[0].ticket_pattern")
      expect(star.issues[0]?.message).toMatch(/regular expression/)
      const emptyMatch = yield* Effect.flip(parseConfig("t.toml", ticketPatternProfile("A*")))
      expect(emptyMatch.issues[0]?.message).toMatch(/empty ticket key/)
      const blank = yield* Effect.flip(parseConfig("t.toml", ticketPatternProfile("")))
      expect(blank.issues[0]?.message).toMatch(/non-empty/)
    }))

  it.effect("rejects {ticket} when the profile has no ticket_pattern", () =>
    Effect.gen(function*() {
      const source = [
        "version = 1",
        "[identity.personal]",
        'name = "Ada"',
        'email = "ada@example.com"',
        "[[profile]]",
        'match = "~/work/**"',
        'identity = "personal"',
        'branch_template = "{prefix}{slug}"'
      ].join("\n")
      const withoutTicket = yield* parseConfig("t.toml", source)
      expect(withoutTicket.profile?.[0]?.branch_template).toBe("{prefix}{slug}")
      const error = yield* Effect.flip(parseConfig("t.toml", source.replace("{prefix}{slug}", "{ticket}-{slug}")))
      expect(error.issues[0]).toMatchObject({
        path: "profile[0].branch_template",
        message: "placeholder {ticket} needs ticket_pattern on this profile"
      })
    }))

  it("resolves the XDG path with a ~/.config fallback", () => {
    expect(defaultConfigPath({ XDG_CONFIG_HOME: "/xdg", HOME: "/home/jane" })).toBe("/xdg/zwt/zwt.toml")
    expect(defaultConfigPath({ HOME: "/home/jane" })).toBe("/home/jane/.config/zwt/zwt.toml")
  })
})

describe("[[project]] update", () => {
  it.effect("appends a folder mapping and the result still parses", () =>
    Effect.gen(function*() {
      const next = upsertProjectToml(fixture("valid.toml"), {
        path: "/home/jane/notes",
        identity: "personal",
        home: "/home/jane"
      })
      expect(next).toContain('path = "/home/jane/notes"')
      expect(next).toContain('identity = "personal"')
      expect(next).toContain('email = "jane.ext@example.com"')
      const config = yield* parseConfig("valid.toml", next)
      expect(config.project?.some((project) => project.path === "/home/jane/notes" && project.identity === "personal")).toBe(true)
    }))

  it("updates the identity on a ~/ project without dropping its other keys", () => {
    const next = upsertProjectToml(fixture("valid.toml"), {
      path: "/home/jane/work/acme/backend/api",
      identity: "personal",
      home: "/home/jane"
    })
    expect(next).toContain('path = "~/work/acme/backend/api"')
    expect(next).toContain('base_branch = "main"')
    expect(next).toContain('email = "jane.ext@example.com"')
    expect(next).toContain('identity = "personal"')
    expect(next.match(/\[\[project\]\]/g)?.length).toBe(1)
    const replaced = upsertProjectToml(next, {
      path: "/home/jane/work/acme/backend/api",
      identity: "work",
      home: "/home/jane"
    })
    const project = replaced.slice(replaced.lastIndexOf("[[project]]"))
    expect(project).toContain('identity = "work"')
    expect(project).not.toContain("personal")
    expect(project).toContain('email = "jane.ext@example.com"')
    expect(replaced.match(/\[\[project\]\]/g)?.length).toBe(1)
  })
})

const bootstrapSource = (body: string) =>
  [
    "version = 1",
    "[identity.personal]",
    'name = "Ada"',
    'email = "ada@example.com"',
    "[[profile]]",
    'match = "~/work/**"',
    'identity = "personal"',
    body,
    "[[project]]",
    'path = "~/work/acme/web"',
    'identity = "personal"',
    body
  ].join("\n")

describe("copy_files and post_create", () => {
  it.effect("accepts a one-segment glob and a command on a profile and a project", () =>
    Effect.gen(function*() {
      const accepted = [
        'copy_files = [".env", ".env.*", "?", "*/.env", "apps/web/.env.local", "foo..bar", ".gitignore"]',
        'post_create = ["tool --flag"]'
      ].join("\n")
      const config = yield* parseConfig("boot.toml", bootstrapSource(accepted))
      const patterns = [".env", ".env.*", "?", "*/.env", "apps/web/.env.local", "foo..bar", ".gitignore"]
      expect(config.profile?.[0]?.copy_files).toEqual(patterns)
      expect(config.project?.[0]?.copy_files).toEqual(patterns)
      expect(config.profile?.[0]?.post_create).toEqual(["tool --flag"])
      expect(config.project?.[0]?.post_create).toEqual(["tool --flag"])
      const empty = yield* parseConfig("empty.toml", bootstrapSource("copy_files = []\npost_create = []"))
      expect(empty.profile?.[0]?.copy_files).toEqual([])
      expect(empty.project?.[0]?.copy_files).toEqual([])
      expect(empty.profile?.[0]?.post_create).toEqual([])
    }))

  it.effect("rejects a copy_files pattern that can leave the checkout", () =>
    Effect.gen(function*() {
      const cases = [
        ["", "empty"],
        ["/tmp/x", "absolute"],
        ["~", "~"],
        ["~/x", "~"],
        [String.raw`a\b`, "backslash"],
        ["../x", ".."],
        ["a/../b", ".."],
        ["**", "**"],
        ["a/**/b", "**"],
        [".git", ".git"],
        [".git/config", ".git"]
      ] as const
      for (const [pattern, needle] of cases) {
        const error = yield* Effect.flip(parseConfig("bad.toml", bootstrapSource(`copy_files = [${JSON.stringify(pattern)}]`)))
        const issue = error.issues.find((item) => item.path === "profile[0].copy_files[0]")
        expect(issue?.message.toLowerCase()).toContain(needle)
      }
      const blank = yield* Effect.flip(parseConfig("blank.toml", bootstrapSource('post_create = ["   "]')))
      const command = blank.issues.find((item) => item.path === "profile[0].post_create[0]")
      expect(command?.message).toMatch(/executable/)
    }))

  it.effect("accepts bun install and touch .bootstrapped in post_create", () =>
    Effect.gen(function*() {
      const config = yield* parseConfig(
        "ok.toml",
        bootstrapSource('post_create = ["bun install", "touch .bootstrapped"]')
      )
      expect(config.profile?.[0]?.post_create).toEqual(["bun install", "touch .bootstrapped"])
      expect(config.project?.[0]?.post_create).toEqual(["bun install", "touch .bootstrapped"])
    }))

  it.effect("rejects shell operators in post_create", () =>
    Effect.gen(function*() {
      const operators = ["&&", "||", "|", ">", "<", ";"] as const
      for (const operator of operators) {
        const error = yield* Effect.flip(
          parseConfig("shell.toml", bootstrapSource(`post_create = [${JSON.stringify(`echo hi ${operator} echo bye`)}]`))
        )
        const issue = error.issues.find((item) => item.path === "profile[0].post_create[0]")
        expect(issue?.message.toLowerCase()).toContain("shell")
        expect(error.fix.toLowerCase()).toContain("shell")
      }
    }))
})

describe("Config service", () => {
  it.effect("loads through the FileSystem service", () =>
    Effect.gen(function*() {
      const config = yield* (yield* Config).load("/cfg/zwt.toml")
      expect(config.version).toBe(1)
    }).pipe(
      Effect.provide(Config.live),
      Effect.provide(FileSystem.layerNoop({ readFileString: () => Effect.succeed(fixture("valid.toml")) }))
    ))

  it.effect("writes an updated [[project]] through the FileSystem service", () => {
    let text = fixture("valid.toml")
    return Effect.gen(function*() {
      yield* (yield* Config).upsertProject("/cfg/zwt.toml", {
        path: "/home/jane/notes",
        identity: "personal",
        home: "/home/jane"
      })
      const config = yield* parseConfig("written.toml", text)
      expect(config.project?.some((project) => project.path === "/home/jane/notes" && project.identity === "personal")).toBe(true)
    }).pipe(
      Effect.provide(Config.live),
      Effect.provide(FileSystem.layerNoop({
        readFileString: () => Effect.succeed(text),
        writeFileString: (_path, data) => Effect.sync(() => {
          text = data
        })
      }))
    )
  })

  it.effect("fails with ConfigNotFound when the file is missing", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip((yield* Config).load("/missing.toml"))
      expect(error._tag).toBe("ConfigNotFound")
    }).pipe(Effect.provide(Config.live), Effect.provide(FileSystem.layerNoop({}))))
})
