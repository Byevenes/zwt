import { readFileSync } from "node:fs"
import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem, Layer, PlatformError } from "effect"
import { cancelChoice, initConfig, starterChoice } from "../src/commands/init.ts"
import { gitdirToMatch, identityKeyBase, importIdentities, renderZwtToml, starterDraftsFor } from "../src/include-if.ts"
import { parseConfig } from "../src/services/Config.ts"
import { DryRunLog } from "../src/services/DryRun.ts"
import { dryRunFileSystem } from "../src/services/FileSystem.ts"
import { Prompt } from "../src/services/Prompt.ts"

const home = "/home/jane"
const file = "/home/jane/.config/zwt/zwt.toml"
const personal = "/home/jane/.config/git/personal"
const work = "/home/jane/.config/git/work"
const gitconfig = "/home/jane/.gitconfig"
const xdg = "/home/jane/.config/git/config"

const gitconfigText = [
  "[user]",
  "\tname = Global Jane",
  "\temail = global@example.com",
  "[includeIf \"gitdir:~/personal/\"]",
  "\tpath = ~/.config/git/personal",
  "[includeIf \"gitdir/i:~/work/\"]",
  "\tpath = \"~/.config/git/work\" # office",
  "[include]",
  "\tpath = ~/.config/git/extra"
].join("\n")

const personalText = ["[user]", "\tname = Jane Doe", "\temail = jane@example.com"].join("\n")
const workText = ["[user]", "\tname = Jane Doe", "\temail = jane.doe@example.com"].join("\n")
const extraText = ["[includeIf \"gitdir:~/personal/notes/\"]", "\tpath = ~/.config/git/notes"].join("\n")
const notesText = ["[user]", "\tname = Jane Notes", "\temail = jane@example.com"].join("\n")

const globalJane = { name: "Global Jane", email: "global@example.com" }

const tree = {
  [gitconfig]: gitconfigText,
  [personal]: personalText,
  [work]: workText,
  [`${home}/.config/git/extra`]: extraText,
  [`${home}/.config/git/notes`]: notesText
}

const memory = (initial: Readonly<Record<string, string>>) => {
  const files = new Map(Object.entries(initial))
  const writes: Array<{ readonly path: string; readonly data: string }> = []
  const layer = FileSystem.layerNoop({
    readFileString: (path) => {
      const text = files.get(path)
      return text === undefined
        ? Effect.fail(PlatformError.systemError({
          _tag: "NotFound",
          module: "FileSystem",
          method: "readFileString",
          pathOrDescriptor: path
        }))
        : Effect.succeed(text)
    },
    writeFileString: (path, data) => Effect.sync(() => {
      files.set(path, data)
      writes.push({ path, data })
    }),
    makeDirectory: () => Effect.void
  })
  return { files, writes, layer }
}

const run = (files: ReturnType<typeof memory>, prompt = Prompt.scripted({ confirm: true })) =>
  Layer.mergeAll(prompt, files.layer)

const init = (overrides?: {
  readonly yes?: boolean
  readonly interactive?: boolean
  readonly xdg?: string
  readonly importIncludeIf?: boolean
}) =>
  initConfig({
    file,
    home,
    xdgConfigHome: overrides?.xdg,
    yes: overrides?.yes ?? false,
    interactive: overrides?.interactive ?? false,
    importIncludeIf: overrides?.importIncludeIf ?? false
  })

const counting = (answers: { readonly confirm: boolean; readonly select?: string }) => {
  const asked: Array<string> = []
  const layer = Layer.succeed(Prompt, {
    confirm: (message) => Effect.sync(() => {
      asked.push(message)
      return answers.confirm
    }),
    select: (message, choices) => Effect.sync(() => {
      asked.push(message)
      return answers.select ?? choices[0] ?? ""
    })
  })
  return { asked, layer }
}

describe("includeIf import", () => {
  it("derives a stable key from the email local-part, then the gitdir basename", () => {
    expect(identityKeyBase("jane.doe@example.com", "~/work/")).toBe("jane-doe")
    expect(identityKeyBase("Jane+Alias@example.com", "~/work/")).toBe("jane-alias")
    expect(identityKeyBase("---@example.com", "~/personal/")).toBe("personal")
    expect(identityKeyBase("---@example.com", "~/")).toBe("identity")
  })

  it("maps a gitdir path onto a profile match", () => {
    expect(gitdirToMatch("~/personal/")).toBe("~/personal/**")
    expect(gitdirToMatch("~/personal/**")).toBe("~/personal/**")
    expect(gitdirToMatch("/home/jane/personal/repo/.git")).toBe("/home/jane/personal/repo/**")
    expect(gitdirToMatch("~/work")).toBe("~/work/**")
  })

  it("imports includeIf identities and ignores the bare global user", () => {
    const imported = importIdentities(new Map(Object.entries(tree)), [xdg, gitconfig], home)
    expect(imported.map((identity) => identity.email)).toEqual([
      "jane@example.com",
      "jane.doe@example.com"
    ])
    expect(imported.map((identity) => identity.key)).toEqual(["jane", "jane-doe"])
    expect(imported[0]?.matches).toEqual(["~/personal/**", "~/personal/notes/**"])
    expect(imported[1]?.matches).toEqual(["~/work/**"])
    expect(imported.some((identity) => identity.email === "global@example.com")).toBe(false)
  })

  it("suffixes colliding keys", () => {
    const same = new Map<string, string>([
      [gitconfig, "[includeIf \"gitdir:~/personal/\"]\n\tpath = ~/.config/git/personal\n[includeIf \"gitdir:~/work/\"]\n\tpath = ~/.config/git/work\n"],
      [personal, "[user]\n\temail = jane@example.com\n\tname = Jane Doe\n"],
      [work, "[user]\n\temail = jane@example.org\n\tname = Jane Doe\n"]
    ])
    const imported = importIdentities(same, [gitconfig], home)
    expect(imported.map((identity) => identity.key)).toEqual(["jane", "jane-2"])
  })

  it.effect("renders a file zwt config check accepts", () =>
    Effect.gen(function*() {
      const source = renderZwtToml(importIdentities(new Map(Object.entries(tree)), [gitconfig], home))
      const config = yield* parseConfig(file, source)
      expect(config.version).toBe(1)
      expect(config.identity.jane?.email).toBe("jane@example.com")
      expect(config.identity["jane-doe"]?.email).toBe("jane.doe@example.com")
      expect(config.profile?.map((profile) => profile.match)).toEqual(["~/personal/**", "~/personal/notes/**", "~/work/**"])
      const starter = yield* parseConfig(file, renderZwtToml(starterDraftsFor(globalJane)))
      expect(starter.identity.personal?.email).toBe("global@example.com")
      expect(starter.profile?.[0]?.match).toBe("~/personal/**")
    }))
})

describe("zwt init", () => {
  it("does not branch on the dry-run flag", () => {
    const text = readFileSync(new URL("../src/commands/init.ts", import.meta.url), "utf8")
    expect(text.includes("DryRun")).toBe(false)
    expect(text.includes("dry-run")).toBe(false)
    expect(text.includes("dryRun")).toBe(false)
    expect(text.includes("--global")).toBe(false)
  })

  it.effect("without --import-includeif writes the starter and counts the identities it left out", () => {
    const files = memory(tree)
    return Effect.gen(function*() {
      const result = yield* init()
      expect(result).toMatchObject({ _tag: "Starter", file, skipped: 2 })
      expect(files.writes[0]?.data).toBe(renderZwtToml(starterDraftsFor(globalJane)))
      expect(files.writes[0]?.data).not.toContain("jane.doe@example.com")
    }).pipe(Effect.provide(run(files, Prompt.scripted({}))))
  })

  it.effect("in a terminal, choosing the starter writes it after one question", () => {
    const files = memory(tree)
    const prompt = counting({ confirm: true, select: starterChoice })
    return Effect.gen(function*() {
      const result = yield* init({ interactive: true })
      expect(result).toMatchObject({ _tag: "Starter", skipped: 2 })
      expect(prompt.asked).toHaveLength(1)
      expect(files.writes[0]?.data).not.toContain("jane.doe@example.com")
    }).pipe(Effect.provide(run(files, prompt.layer)))
  })

  it.effect("in a terminal, cancel writes nothing", () => {
    const files = memory(tree)
    return Effect.gen(function*() {
      expect(yield* init({ interactive: true })).toEqual({ _tag: "Declined", file })
      expect(files.writes).toEqual([])
    }).pipe(Effect.provide(run(files, counting({ confirm: true, select: cancelChoice }).layer)))
  })

  it.effect("overwriting a file with no includeIf identity asks once", () => {
    const files = memory({ [gitconfig]: "[user]\n\tname = Global Jane\n\temail = global@example.com\n", [file]: "version = 1\n" })
    const prompt = counting({ confirm: true })
    return Effect.gen(function*() {
      const result = yield* init({ interactive: true })
      expect(result._tag).toBe("Starter")
      expect(prompt.asked).toEqual([`Overwrite ${file}?`])
    }).pipe(Effect.provide(run(files, prompt.layer)))
  })

  it.effect("a write the filesystem refuses is a typed error", () => {
    const files = memory(tree)
    const denied = FileSystem.layerNoop({
      readFileString: (path) => {
        const text = files.files.get(path)
        return text === undefined
          ? Effect.fail(PlatformError.systemError({ _tag: "NotFound", module: "FileSystem", method: "readFileString", pathOrDescriptor: path }))
          : Effect.succeed(text)
      },
      makeDirectory: () => Effect.void,
      writeFileString: (path) =>
        Effect.fail(PlatformError.systemError({ _tag: "PermissionDenied", module: "FileSystem", method: "writeFile", pathOrDescriptor: path }))
    })
    return Effect.gen(function*() {
      const error = yield* Effect.flip(init())
      expect(error._tag).toBe("ConfigWriteFailed")
      if (error._tag === "ConfigWriteFailed") {
        expect(error.message).toContain("permission denied")
        expect(error.fix).toContain("--config")
      }
    }).pipe(Effect.provide(Layer.mergeAll(Prompt.scripted({}), denied)))
  })

  it.effect("writes imported identities without a prompt when non-interactive and asked to", () => {
    const files = memory(tree)
    return Effect.gen(function*() {
      const result = yield* init({ importIncludeIf: true })
      expect(result).toMatchObject({ _tag: "Imported", file, count: 2 })
      expect(files.writes.map((write) => write.path)).toEqual([file])
      const config = yield* parseConfig(file, files.writes[0]?.data ?? "")
      expect(Object.keys(config.identity)).toEqual(["jane", "jane-doe"])
      expect(files.files.get(gitconfig)).toBe(gitconfigText)
    }).pipe(Effect.provide(run(files, Prompt.scripted({}))))
  })

  it.effect("writes the personal starter when no includeIf identity exists", () => {
    const files = memory({ [gitconfig]: "[user]\n\tname = Global Jane\n\temail = global@example.com\n" })
    return Effect.gen(function*() {
      const result = yield* init()
      expect(result).toMatchObject({ _tag: "Starter", file, skipped: 0 })
      expect(files.writes[0]?.data).toBe(renderZwtToml(starterDraftsFor(globalJane)))
      expect(yield* parseConfig(file, files.writes[0]?.data ?? "")).toMatchObject({
        identity: { personal: { name: "Global Jane", email: "global@example.com" } }
      })
    }).pipe(Effect.provide(run(files)))
  })

  it.effect("the starter identity is the global git user, never a placeholder", () => {
    const files = memory({ [gitconfig]: "[user]\n\tname = Real Dev\n\temail = real.dev@example.org\n" })
    return Effect.gen(function*() {
      const result = yield* init()
      expect(result).toMatchObject({ _tag: "Starter", email: "real.dev@example.org" })
      const written = files.writes[0]?.data ?? ""
      expect(written).toContain('name = "Real Dev"')
      expect(written).toContain('email = "real.dev@example.org"')
      expect(written).not.toContain("Jane Doe")
      expect(written).not.toContain("jane@example.com")
    }).pipe(Effect.provide(run(files)))
  })

  it.effect("writes nothing and names the missing git setting when git has no user", () => {
    const cases = [
      { text: "", missing: "user.name" },
      { text: "[user]\n\tname = Real Dev\n", missing: "user.email" },
      { text: "[user]\n\temail = real.dev@example.org\n", missing: "user.name" },
      { text: "[user]\n\tname = Real Dev\n\temail = not-an-email\n", missing: "a valid user.email" }
    ]
    return Effect.gen(function*() {
      for (const item of cases) {
        const files = memory(item.text.length === 0 ? {} : { [gitconfig]: item.text })
        const error = yield* Effect.flip(init()).pipe(Effect.provide(run(files)))
        expect(error._tag).toBe("StarterIdentityMissing")
        if (error._tag === "StarterIdentityMissing") {
          expect(error.message).toContain(`git config has no ${item.missing}`)
          expect(error.fix).toContain("--name and --email")
        }
        expect(files.writes).toEqual([])
      }
    })
  })

  it.effect("--name and --email give the starter identity and win over git", () => {
    const files = memory({ [gitconfig]: "[user]\n\tname = Git Dev\n\temail = git.dev@example.org\n" })
    return Effect.gen(function*() {
      yield* initConfig({ file, home, xdgConfigHome: undefined, yes: false, interactive: false, name: "Flag Dev", email: "flag.dev@example.org" })
      expect(files.writes[0]?.data).toBe(renderZwtToml(starterDraftsFor({ name: "Flag Dev", email: "flag.dev@example.org" })))
    }).pipe(Effect.provide(run(files)))
  })

  it.effect("--name and --email make the starter possible when git has no user", () => {
    const files = memory({})
    return Effect.gen(function*() {
      const result = yield* initConfig({ file, home, xdgConfigHome: undefined, yes: false, interactive: false, name: "Flag Dev", email: "flag.dev@example.org" })
      expect(result).toMatchObject({ _tag: "Starter", email: "flag.dev@example.org" })
    }).pipe(Effect.provide(run(files)))
  })

  it.effect("refuses to overwrite when the scripted answer is no", () => {
    const files = memory({ ...tree, [file]: "version = 1\n" })
    return Effect.gen(function*() {
      const error = yield* Effect.flip(init({ interactive: true }))
      expect(error._tag).toBe("OverwriteRefused")
      if (error._tag === "OverwriteRefused") {expect(error.fix).toContain("--yes")}
      expect(files.writes).toEqual([])
      expect(files.files.get(file)).toBe("version = 1\n")
    }).pipe(Effect.provide(run(files, Prompt.scripted({}))))
  })

  it.effect("refuses to overwrite without a terminal", () => {
    const files = memory({ ...tree, [file]: "keep\n" })
    const prompt = Layer.succeed(Prompt, {
      confirm: () => Effect.die("prompted in non-interactive mode"),
      select: () => Effect.die("prompted in non-interactive mode")
    })
    return Effect.gen(function*() {
      const error = yield* Effect.flip(init({ interactive: false }))
      expect(error._tag).toBe("OverwriteRefused")
      if (error._tag === "OverwriteRefused") {expect(error.message).toContain(file)}
      expect(files.writes).toEqual([])
    }).pipe(Effect.provide(run(files, prompt)))
  })

  it.effect("does not write when the import is declined", () => {
    const files = memory(tree)
    return Effect.gen(function*() {
      const result = yield* init({ interactive: true })
      expect(result).toEqual({ _tag: "Declined", file })
      expect(files.writes).toEqual([])
    }).pipe(Effect.provide(run(files, Prompt.scripted({ confirm: false }))))
  })

  it.effect("--yes overwrites without prompting", () => {
    const files = memory({ ...tree, [file]: "old\n" })
    const prompt = Layer.succeed(Prompt, {
      confirm: () => Effect.die("prompted with --yes"),
      select: () => Effect.die("prompted with --yes")
    })
    return Effect.gen(function*() {
      const result = yield* init({ yes: true, interactive: true, importIncludeIf: true })
      expect(result._tag).toBe("Imported")
      expect(files.writes[0]?.data).toContain("jane@example.com")
      expect(files.files.get(gitconfig)).toBe(gitconfigText)
    }).pipe(Effect.provide(run(files, prompt)))
  })

  it.effect("dry-run records the zwt.toml write and leaves the file untouched", () => {
    const files = memory(tree)
    const layer = Layer.mergeAll(Prompt.scripted({}), dryRunFileSystem).pipe(
      Layer.provideMerge(DryRunLog.layer),
      Layer.provide(FileSystem.layerNoop({
        readFileString: (path) => {
          const text = files.files.get(path)
          return text === undefined
            ? Effect.fail(PlatformError.systemError({
              _tag: "NotFound",
              module: "FileSystem",
              method: "readFileString",
              pathOrDescriptor: path
            }))
            : Effect.succeed(text)
        },
        writeFileString: () => Effect.die("real write during dry-run"),
        makeDirectory: () => Effect.die("real mkdir during dry-run")
      }))
    )
    return Effect.gen(function*() {
      const result = yield* init({ importIncludeIf: true })
      expect(result).toMatchObject({ _tag: "Imported", file, count: 2 })
      expect(files.writes).toEqual([])
      expect(files.files.has(file)).toBe(false)
      const planned = yield* (yield* DryRunLog).planned
      expect(planned).toContainEqual({ kind: "fs", description: `mkdir ${file.slice(0, file.lastIndexOf("/"))}` })
      expect(planned).toContainEqual({ kind: "fs", description: `write ${file}` })
    }).pipe(Effect.provide(layer))
  })
})
