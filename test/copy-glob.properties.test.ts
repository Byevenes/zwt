import { describe, expect, it } from "@effect/vitest"
import { hostile, word } from "./arbitraries.ts"
import { containedJoin, selectCopyFiles } from "../src/copy-glob.ts"

const atoms = ["a", "b", ".env", "*", "?", "..", ".git", ".", "apps", "web", "", "/", "\\", "~"] as const

describe("copy glob containment", () => {
  it.prop("a match never leaves the checkout root and never includes .git", {
    pattern: word(atoms, { min: 1, max: 4 }),
    file: word(atoms, { min: 0, max: 4 }),
    extra: word(hostile, { min: 0, max: 6 })
  }, ({ extra, file, pattern }) => {
    const files = [file.join("/"), extra.join("")]
    const selected = selectCopyFiles([pattern.join("/")], files)
    for (const relative of selected) {
      expect(relative.startsWith("/")).toBe(false)
      expect(relative.includes("\\")).toBe(false)
      const segments = relative.split("/")
      expect(segments).not.toContain("..")
      expect(segments).not.toContain(".git")
      expect(segments).not.toContain("")
      expect(segments).not.toContain(".")
      const full = containedJoin("/checkout", relative)
      expect(full).toBe(`/checkout/${relative}`)
      expect(full?.startsWith("/checkout/")).toBe(true)
      expect(full).not.toContain("/../")
      expect(full?.split("/")).not.toContain(".git")
    }
  })
})
