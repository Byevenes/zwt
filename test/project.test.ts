import { describe, expect, it } from "vitest"
import { removeProjectToml } from "../src/services/Config.ts"

const home = "/home/jane"

const source = [
  "version = 1",
  "",
  "[identity.work]",
  'name = "Jane Doe"',
  'email = "jane@example.com"',
  "",
  "[[project]]",
  'path = "/work/acme/web"',
  'identity = "work"',
  "",
  "[[project]]",
  'path = "~/work/acme/api"',
  'identity = "work"',
  'base_branch = "develop"',
  ""
].join("\n")

describe("removeProjectToml", () => {
  it("removes only the block whose path matches and keeps the rest as written", () => {
    expect(removeProjectToml(source, "/work/acme/web", home)).toBe([
      "version = 1",
      "",
      "[identity.work]",
      'name = "Jane Doe"',
      'email = "jane@example.com"',
      "",
      "[[project]]",
      'path = "~/work/acme/api"',
      'identity = "work"',
      'base_branch = "develop"',
      ""
    ].join("\n"))
  })

  it("matches a ~ path and ignores a trailing slash, and drops trailing blank lines when the last block goes", () => {
    const next = removeProjectToml(source, "/home/jane/work/acme/api/", home)
    expect(next).toBe([
      "version = 1",
      "",
      "[identity.work]",
      'name = "Jane Doe"',
      'email = "jane@example.com"',
      "",
      "[[project]]",
      'path = "/work/acme/web"',
      'identity = "work"',
      ""
    ].join("\n"))
  })

  it("returns undefined when no block has the path, so removing twice changes nothing", () => {
    expect(removeProjectToml(source, "/work/acme/other", home)).toBeUndefined()
    const once = removeProjectToml(source, "/work/acme/web", home) ?? ""
    expect(removeProjectToml(once, "/work/acme/web", home)).toBeUndefined()
  })

  it("does not touch a profile that has the same path", () => {
    const withProfile = `${source}\n[[profile]]\nmatch = "/work/acme/web"\nidentity = "work"\n`
    const next = removeProjectToml(withProfile, "/work/acme/web", home) ?? ""
    expect(next).toContain('match = "/work/acme/web"')
    expect(next).not.toContain('path = "/work/acme/web"')
  })
})
