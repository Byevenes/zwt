import { Effect, Schema } from "effect"
import { describe, expect, it } from "@effect/vitest"
import { lower, word } from "./arbitraries.ts"
import { gitdirToMatch, identityKeyBase, importIdentities, renderZwtToml } from "../src/include-if.ts"
import type { IdentityDraft } from "../src/include-if.ts"
import { parseConfig } from "../src/services/Config.ts"

const home = "/home/jane"
const tomlBareKey = /^[A-Za-z0-9_-]+$/
const slugShape = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

describe("gitdirToMatch", () => {
  it.prop("always ends in /**, is idempotent, and treats a trailing /.git as the work tree", {
    folder: word(["~", "/", "a", "b", "work", "-", "**", ".git"], { min: 1, max: 6 })
  }, ({ folder: parts }) => {
    const gitdir = parts.join("")
    const match = gitdirToMatch(gitdir)
    expect(match.endsWith("/**")).toBe(true)
    expect(gitdirToMatch(match)).toBe(match)
    if (!gitdir.endsWith("/.git")) {expect(gitdirToMatch(`${gitdir}/.git`)).toBe(match)}
  })
})

describe("identityKeyBase", () => {
  it.prop("is always a bare TOML key in slug shape, for any email and gitdir text", {
    email: Schema.String,
    gitdir: Schema.String
  }, ({ email, gitdir }) => {
    const key = identityKeyBase(email, gitdir)
    expect(key).toMatch(tomlBareKey)
    expect(key === "identity" || slugShape.test(key)).toBe(true)
  })

  it.prop("is a fixed point: feeding a key back as an email local part gives the same key", {
    email: Schema.String
  }, ({ email }) => {
    const key = identityKeyBase(email, "")
    expect(identityKeyBase(`${key}@example.com`, "")).toBe(key)
  })
})

describe("importIdentities", () => {
  it.prop("keys are unique, every distinct email appears once, and no gitdir match is lost", {
    entries: Schema.Array(Schema.Struct({
      local: Schema.Literals(["jane", "Jane", "jane.doe", "jane_doe", "jane-doe", "JANE-DOE"]),
      domain: Schema.Literals(["example.com", "example.org"]),
      dir: word(lower, { min: 1, max: 3 })
    })).check(Schema.isMinLength(1), Schema.isMaxLength(6))
  }, ({ entries }) => {
    const files = new Map<string, string>()
    const global: Array<string> = []
    entries.forEach((entry, i) => {
      global.push(`[includeIf "gitdir:~/${entry.dir.join("")}${i}/"]`, `\tpath = ~/.gitconfig-${i}`)
      files.set(`${home}/.gitconfig-${i}`, `[user]\n\tname = N${i}\n\temail = ${entry.local}@${entry.domain}`)
    })
    files.set(`${home}/.gitconfig`, global.join("\n"))
    const drafts = importIdentities(files, [`${home}/.gitconfig`], home)

    const keys = drafts.map((d) => d.key)
    expect(new Set(keys).size).toBe(keys.length)
    for (const key of keys) {expect(key).toMatch(tomlBareKey)}
    const emails = new Set(entries.map((e) => `${e.local}@${e.domain}`))
    expect(drafts.map((d) => d.email).sort()).toEqual([...emails].sort())
    const matches = new Set(drafts.flatMap((d) => d.matches))
    entries.forEach((entry, i) => {
      expect(matches.has(gitdirToMatch(`~/${entry.dir.join("")}${i}/`))).toBe(true)
    })
    expect(importIdentities(files, [`${home}/.gitconfig`], home)).toEqual(drafts)
  })
})

describe("renderZwtToml", () => {
  const drafts = Schema.Array(Schema.Struct({
    name: word(["a", " ", "\u007f", "\"", "\\", "\u0000", "\u001f", "\u2028", "\u00e9", "\u{1F600}", "#", "'", "\n", "["], { min: 0, max: 6 }),
    local: word(lower, { min: 1, max: 6 }),
    matches: Schema.Array(word(["a", "b", "/", "~", "**"], { min: 1, max: 5 })).check(Schema.isMaxLength(3))
  })).check(Schema.isMinLength(1), Schema.isMaxLength(4))

  it.effect.prop("what init writes always passes config check, with the same identities and profiles", { drafts }, ({ drafts: generated }) =>
    Effect.gen(function*() {
      const input: ReadonlyArray<IdentityDraft> = generated.map((draft, i) => ({
        key: `${draft.local.join("")}-${i}`,
        name: draft.name.join(""),
        email: `${draft.local.join("")}@example.com`,
        matches: draft.matches.map((m) => m.join(""))
      }))
      const config = yield* parseConfig("zwt.toml", renderZwtToml(input))
      for (const draft of input) {
        expect(config.identity[draft.key]).toEqual({ name: draft.name, email: draft.email })
      }
      expect((config.profile ?? []).map((p) => [p.match, p.identity])).toEqual(
        input.flatMap((draft) => draft.matches.map((match) => [match, draft.key]))
      )
    }))
})
