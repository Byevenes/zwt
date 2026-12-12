import { describe, expect, it } from "@effect/vitest"
import { word } from "./arbitraries.ts"
import { appendExcludeLine } from "../src/exclude.ts"

const lines = word(["a", "b", ".scratch", "#", " ", "\t", "\n", "\r\n", "x/"], { min: 0, max: 8 })
const pattern = word([".", "s", "c", "/", "x", "*"], { min: 1, max: 6 })

describe("appendExcludeLine", () => {
  it.prop("is idempotent: a second append of the same pattern changes nothing", { contents: lines, pattern }, ({ contents: parts, pattern: patternParts }) => {
    const contents = parts.join("")
    const wanted = patternParts.join("")
    const once = appendExcludeLine(contents, wanted) ?? contents
    expect(appendExcludeLine(once, wanted)).toBeUndefined()
  })

  it.prop("keeps what was there and adds the pattern as its own final line", { contents: lines, pattern }, ({ contents: parts, pattern: patternParts }) => {
    const contents = parts.join("")
    const wanted = patternParts.join("")
    const next = appendExcludeLine(contents, wanted)
    if (next === undefined) {
      expect(contents.split(/\r?\n/).some((line) => line.trim() === wanted)).toBe(true)
      return
    }
    expect(next.startsWith(contents)).toBe(true)
    expect(next.endsWith("\n")).toBe(true)
    expect(next.trimEnd().split(/\r?\n/).at(-1)).toBe(wanted)
  })

  it.fails("known gap: a pattern with edge whitespace is appended again on every run (scratch_dir is not trimmed)", () => {
    const once = appendExcludeLine("", "\t") ?? ""
    expect(appendExcludeLine(once, "\t")).toBeUndefined()
  })
})
