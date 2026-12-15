import { describe, expect, it } from "@effect/vitest"
import { containedJoin, selectCopyFiles } from "../src/copy-glob.ts"

describe("copy globs", () => {
  it("matches one segment, a nested path, and a star that stays inside that segment", () => {
    expect(selectCopyFiles([".env"], [".env", ".env.local", "apps/.env"])).toEqual([".env"])
    expect(selectCopyFiles([".env.*"], [".env", ".env.local", "apps/.env.local"])).toEqual([".env.local"])
    expect(selectCopyFiles(["apps/web/.env.local"], ["apps/web/.env.local", "apps/web/.env"])).toEqual(["apps/web/.env.local"])
    expect(selectCopyFiles(["*/.env"], [".env", "apps/.env", "apps/web/.env"])).toEqual(["apps/.env"])
    expect(selectCopyFiles(["*"], ["a", "a/b"])).toEqual(["a"])
    expect(selectCopyFiles(["a?c"], ["ac", "abc", "abbc"])).toEqual(["abc"])
    expect(selectCopyFiles(["a*b"], ["ab", "axb", "a", "a/b"])).toEqual(["ab", "axb"])
  })

  it("drops a path that leaves the checkout or names .git", () => {
    expect(selectCopyFiles(["*"], ["/etc/passwd", "../.env", ".git", ".git/config", "a/.git/config", ".env"])).toEqual([".env"])
    expect(selectCopyFiles(["../*", "**", ".git/*"], ["../secret", "a/b", ".git/config"])).toEqual([])
    expect(containedJoin("/checkout", ".env")).toBe("/checkout/.env")
    expect(containedJoin("/checkout", "apps/web/.env")).toBe("/checkout/apps/web/.env")
    expect(containedJoin("/checkout", "../.env")).toBeUndefined()
    expect(containedJoin("/checkout", "/etc/passwd")).toBeUndefined()
    expect(containedJoin("/checkout", "a/.git/config")).toBeUndefined()
    expect(containedJoin("/checkout", ".git")).toBeUndefined()
    expect(containedJoin("/checkout", String.raw`a\b`)).toBeUndefined()
  })
})
