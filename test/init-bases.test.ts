import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { afterAll } from "vitest"
import { detectBases } from "../src/commands/init-bases.ts"
import { originDefaultBranch } from "../src/default-branch.ts"
import { renderZwtToml } from "../src/include-if.ts"
import type { IdentityDraft } from "../src/include-if.ts"
import { parseConfig } from "../src/services/Config.ts"

const root = realpathSync(mkdtempSync(join(tmpdir(), "zwt-bases-")))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const repo = (path: string, base: string | undefined) => {
  const git = join(path, ".git")
  mkdirSync(join(git, "refs", "remotes", "origin"), { recursive: true })
  if (base !== undefined) {writeFileSync(join(git, "refs", "remotes", "origin", "HEAD"), `ref: refs/remotes/origin/${base}\n`)}
  return path
}

const draft = (key: string, ...matches: Array<string>): IdentityDraft => ({
  key,
  name: "Jane Doe",
  email: `${key}@example.org`,
  matches
})

describe("originDefaultBranch", () => {
  it("reads the branch origin/HEAD points at, and nothing when it is not set", () => {
    expect(originDefaultBranch(repo(join(root, "read", "a"), "develop"))).toBe("develop")
    expect(originDefaultBranch(repo(join(root, "read", "b"), "release/2026"))).toBe("release/2026")
    expect(originDefaultBranch(repo(join(root, "read", "c"), undefined))).toBeUndefined()
    expect(originDefaultBranch(join(root, "read", "missing"))).toBeUndefined()
  })
})

describe("detectBases", () => {
  it.effect("uses the base the repos below a folder share, and never invents main", () =>
    Effect.gen(function*() {
      repo(join(root, "acme", "backends", "api"), "develop")
      repo(join(root, "acme", "backends", "web"), "develop")
      repo(join(root, "solo", "tool"), "master")
      const match = `${root}/acme/**`
      const solo = `${root}/solo/**`
      const found = yield* detectBases([draft("acme", match), draft("solo", solo)], root)
      expect(found.identities[0]?.bases).toEqual({ [match]: "develop" })
      expect(found.identities[1]?.bases).toEqual({ [solo]: "master" })
      expect(found.projects).toEqual([])
      expect(found.withoutBase).toEqual([])
      const source = renderZwtToml(found.identities, found.projects)
      expect(source).toContain('base_branch = "develop"')
      expect(source).toContain('base_branch = "master"')
      expect(source).not.toContain('base_branch = "main"')
      yield* parseConfig("zwt.toml", source)
    }))

  it.effect("gives a repo whose base differs its own [[project]], and keeps the shared base on the profile", () =>
    Effect.gen(function*() {
      repo(join(root, "mixed", "a"), "develop")
      repo(join(root, "mixed", "b"), "develop")
      const odd = repo(join(root, "mixed", "c"), "uat")
      const match = `${root}/mixed/**`
      const found = yield* detectBases([draft("mixed", match)], root)
      expect(found.identities[0]?.bases).toEqual({ [match]: "develop" })
      expect(found.projects).toEqual([{ path: odd, identity: "mixed", base: "uat" }])
      const source = renderZwtToml(found.identities, found.projects)
      const config = yield* parseConfig("zwt.toml", source)
      expect(config.project?.[0]).toMatchObject({ path: odd, base_branch: "uat", identity: "mixed" })
    }))

  it.effect("leaves base_branch out and says so when no repo shows a base", () =>
    Effect.gen(function*() {
      repo(join(root, "bare", "x"), undefined)
      const match = `${root}/bare/**`
      const wide = `${root}/*/never/**`
      const found = yield* detectBases([draft("bare", match, wide)], root)
      expect(found.identities[0]?.bases).toBeUndefined()
      expect(found.withoutBase).toEqual([match, wide])
      expect(renderZwtToml(found.identities, found.projects)).not.toContain("base_branch")
    }))

  it.effect("expands ~ in the folder", () =>
    Effect.gen(function*() {
      repo(join(root, "home-case", "work", "app"), "develop")
      const found = yield* detectBases([draft("work", "~/work/**")], join(root, "home-case"))
      expect(found.identities[0]?.bases).toEqual({ "~/work/**": "develop" })
    }))
})
