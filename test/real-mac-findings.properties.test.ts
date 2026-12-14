import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "@effect/vitest"
import { Option } from "effect"
import { lower, slugChars, word } from "./arbitraries.ts"
import { canonicalPath, caseVariant, resolveIdentity } from "../src/resolve.ts"
import type { ZwtConfig } from "../src/services/Config.ts"

const root = realpathSync(mkdtempSync(join(tmpdir(), "zwt-canon-")))
const real = join(root, "real")
const link = join(root, "link")
mkdirSync(real)
symlinkSync(real, link)
afterAll(() => rmSync(root, { recursive: true, force: true }))

const none = { email: Option.none<string>(), identity: Option.none<string>() }
const config = (match: string): ZwtConfig => ({
  version: 1,
  identity: { personal: { name: "Jane Doe", email: "jane@example.com" } },
  profile: [{ match, identity: "personal" }]
})

describe("canonicalPath (F15)", () => {
  it.prop("a path through a symlink and the resolved path name the same folder, existing or not", {
    parts: word(lower, { min: 0, max: 4 })
  }, ({ parts }) => {
    const rest = parts.map((part, index) => `${part}${index}`).join("/")
    const tail = rest.length === 0 ? "" : `/${rest}`
    expect(canonicalPath(`${link}${tail}`)).toBe(canonicalPath(`${real}${tail}`))
    expect(canonicalPath(`${real}${tail}`)).toBe(`${real}${tail}`)
  })

  it.prop("a profile under the symlinked HOME selects a repo git reports under the resolved path", {
    repo: word(lower, { min: 1, max: 6 })
  }, ({ repo }) => {
    const name = repo.join("")
    const resolved = resolveIdentity({ config: config("~/personal/**"), repoRoot: `${real}/personal/${name}`, home: link, flags: none })
    expect(resolved._tag).toBe("Resolved")
  })

  it("a relative path comes back unchanged", () => {
    expect(canonicalPath("relative/path")).toBe("relative/path")
  })
})

describe("caseVariant (F17)", () => {
  it.prop("finds a candidate only when it differs from the name by letter case alone", {
    name: word(slugChars, { min: 1, max: 8 }),
    others: word(slugChars, { min: 0, max: 8 })
  }, ({ name, others }) => {
    const wanted = name.join("")
    const candidates = [others.join(""), wanted.toUpperCase(), wanted]
    const found = caseVariant(wanted, candidates)
    if (found === undefined) {
      expect(candidates.every((candidate) => candidate === wanted || candidate.toLowerCase() !== wanted.toLowerCase())).toBe(true)
      return
    }
    expect(found).not.toBe(wanted)
    expect(found.toLowerCase()).toBe(wanted.toLowerCase())
  })

  it("never reports the name itself", () => {
    expect(caseVariant("login", ["login"])).toBeUndefined()
    expect(caseVariant("Login", ["login", "other"])).toBe("login")
  })
})
