import { describe, expect, it } from "vitest"
import { runtimeTable, satisfiesRange, satisfiesSdk } from "../src/runtime.ts"

const source = (runtime: string, file: string) => {
  const spec = runtimeTable.find((entry) => entry.runtime === runtime)
  const found = spec?.sources.find((entry) => entry.file === file)
  if (found === undefined) {throw new Error("missing table entry " + runtime + " " + file)}
  return found
}

describe("runtime table", () => {
  it("covers node, dotnet and bun, and every supported file", () => {
    expect(runtimeTable.map((entry) => entry.runtime)).toEqual(["node", "dotnet", "bun"])
    const files = runtimeTable.flatMap((entry) => entry.sources.map((item) => entry.runtime + ":" + item.file))
    expect(files).toEqual([
      "node:.nvmrc",
      "node:.node-version",
      "node:package.json",
      "node:.tool-versions",
      "dotnet:global.json",
      "dotnet:.tool-versions",
      "bun:.tool-versions"
    ])
  })

  it("reads the first meaningful line of .nvmrc and .node-version", () => {
    expect(source("node", ".nvmrc").read("\n# comment\nv20.11.0\n").map((item) => item.expected)).toEqual(["v20.11.0"])
    expect(source("node", ".node-version").read("20\n").map((item) => [item.expected, item.source])).toEqual([["20", ".node-version"]])
    expect(source("node", ".nvmrc").read("\n")).toEqual([])
  })

  it("reads engines.node from package.json and ignores a package without it", () => {
    expect(source("node", "package.json").read('{"engines":{"node":">=20 <23"}}').map((item) => item.expected)).toEqual([">=20 <23"])
    expect(source("node", "package.json").read('{"name":"acme"}')).toEqual([])
    expect(source("node", "package.json").read("{not json")).toEqual([])
  })

  it("reads sdk.version and rollForward from global.json", () => {
    const found = source("dotnet", "global.json").read('{"sdk":{"version":"8.0.100","rollForward":"disable"}}')
    expect(found).toEqual([{ expected: "8.0.100", source: "global.json", rollForward: "disable" }])
    expect(source("dotnet", "global.json").read('{"sdk":{}}')).toEqual([])
  })

  it("reads nodejs, dotnet and bun lines from .tool-versions", () => {
    const text = "# tools\nnodejs 20.11.0\ndotnet 8.0.100\nbun 1.1.0 # pinned\npython 3.12\n"
    expect(source("node", ".tool-versions").read(text).map((item) => item.expected)).toEqual(["20.11.0"])
    expect(source("dotnet", ".tool-versions").read(text).map((item) => item.expected)).toEqual(["8.0.100"])
    expect(source("bun", ".tool-versions").read(text).map((item) => item.expected)).toEqual(["1.1.0"])
    expect(source("bun", ".tool-versions").read("nodejs 20\n")).toEqual([])
    expect(source("node", ".tool-versions").read("nodejs 18.20.0 20.11.0\n").map((item) => item.expected)).toEqual(["18.20.0 || 20.11.0"])
  })
})

describe("satisfiesRange", () => {
  it("matches partial versions and x-ranges by prefix", () => {
    expect(satisfiesRange("20", "v20.11.0")).toBe(true)
    expect(satisfiesRange("20", "v22.1.0")).toBe(false)
    expect(satisfiesRange("20.x", "20.0.1")).toBe(true)
    expect(satisfiesRange("20.11", "20.11.9")).toBe(true)
    expect(satisfiesRange("20.11", "20.12.0")).toBe(false)
    expect(satisfiesRange("v20.11.0", "20.11.0")).toBe(true)
    expect(satisfiesRange("20.11.0", "20.11.1")).toBe(false)
  })

  it("matches comparators, caret, tilde and unions", () => {
    expect(satisfiesRange(">=20 <23", "22.1.0")).toBe(true)
    expect(satisfiesRange(">=20 <23", "23.0.0")).toBe(false)
    expect(satisfiesRange("^20.1.0", "20.9.0")).toBe(true)
    expect(satisfiesRange("^20.1.0", "21.0.0")).toBe(false)
    expect(satisfiesRange("~20.1.0", "20.1.5")).toBe(true)
    expect(satisfiesRange("~20.1.0", "20.2.0")).toBe(false)
    expect(satisfiesRange("18 || 20", "20.3.0")).toBe(true)
    expect(satisfiesRange("18 || 20", "19.0.0")).toBe(false)
    expect(satisfiesRange(">= 20", "20.0.0")).toBe(true)
    expect(satisfiesRange("*", "1.0.0")).toBe(true)
  })

  it("accepts aliases it cannot evaluate instead of warning", () => {
    expect(satisfiesRange("lts/*", "22.1.0")).toBe(true)
    expect(satisfiesRange("node", "22.1.0")).toBe(true)
  })
})

describe("satisfiesSdk", () => {
  it("defaults to latestPatch within the same feature band", () => {
    expect(satisfiesSdk("8.0.100", undefined, "8.0.100")).toBe(true)
    expect(satisfiesSdk("8.0.100", undefined, "8.0.126")).toBe(true)
    expect(satisfiesSdk("8.0.100", undefined, "8.0.200")).toBe(false)
    expect(satisfiesSdk("8.0.200", undefined, "8.0.100")).toBe(false)
  })

  it("honors disable and latestFeature", () => {
    expect(satisfiesSdk("8.0.100", "disable", "8.0.101")).toBe(false)
    expect(satisfiesSdk("8.0.100", "latestFeature", "8.0.400")).toBe(true)
    expect(satisfiesSdk("8.0.100", "latestFeature", "8.1.100")).toBe(false)
    expect(satisfiesSdk("8.0.100", "latestMajor", "9.0.100")).toBe(true)
  })
})
