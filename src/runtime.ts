import { execFile } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context, Effect, FileSystem, Layer, Option } from "effect"

export type RuntimeName = "node" | "dotnet" | "bun"

export interface RuntimeVersionsShape {
  /** Versions installed for the runtime. Empty when it is not installed or the probe fails. */
  readonly versions: (runtime: RuntimeName) => Effect.Effect<ReadonlyArray<string>>
}

export class RuntimeVersions extends Context.Service<RuntimeVersions, RuntimeVersionsShape>()("zwt/RuntimeVersions") {
  static readonly live = Layer.succeed(RuntimeVersions, { versions: (runtime) => probe(runtime) })

  static readonly fake = (versions: Partial<Record<RuntimeName, string | ReadonlyArray<string>>>) =>
    Layer.succeed(RuntimeVersions, {
      versions: (runtime) => {
        const found = versions[runtime]
        if (found === undefined) {return Effect.succeed([])}
        return Effect.succeed(typeof found === "string" ? [found] : found)
      }
    })
}

const commands: Record<RuntimeName, string> = { node: "node", dotnet: "dotnet", bun: "bun" }

/**
 * The probe runs in the temp folder, because dotnet --version reads a global.json in the
 * current folder and fails when that SDK is missing. dotnet lists every installed SDK.
 */
const probe = (runtime: RuntimeName) =>
  Effect.callback<ReadonlyArray<string>>((resume) => {
    const args = runtime === "dotnet" ? ["--list-sdks"] : ["--version"]
    try {
      execFile(commands[runtime], args, { timeout: 10_000, cwd: tmpdir() }, (error, stdout) => {
        if (error !== null) {
          resume(Effect.succeed([]))
          return
        }
        const lines = stdout.split("\n").map((entry) => entry.trim()).filter((entry) => entry.length > 0)
        resume(Effect.succeed(runtime === "dotnet" ? lines.map((line) => line.split(/\s+/)[0] ?? line) : lines.slice(0, 1)))
      })
    } catch {
      resume(Effect.succeed([]))
    }
  })

export interface RuntimeCheck {
  readonly name: "runtime"
  readonly status: "ok" | "warn"
  readonly detail: string
}

interface Found {
  readonly expected: string
  readonly source: string
  readonly rollForward: string | undefined
}

interface RuntimeSpec {
  readonly runtime: RuntimeName
  readonly sources: ReadonlyArray<{
    readonly file: string
    readonly read: (contents: string) => ReadonlyArray<Found>
  }>
  readonly accepts: (found: Found, installed: string) => boolean
}

const plain = (file: string) => (contents: string): ReadonlyArray<Found> => {
  const line = contents.split("\n").map((entry) => entry.trim()).find((entry) => entry.length > 0 && !entry.startsWith("#"))
  return line === undefined ? [] : [{ expected: line, source: file, rollForward: undefined }]
}

type Json = string | number | boolean | null | ReadonlyArray<Json> | { readonly [key: string]: Json }

const isRecord = (value: Json | undefined): value is { readonly [key: string]: Json } =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isJson = (value: unknown): value is Json => {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {return true}
  if (Array.isArray(value)) {return value.every(isJson)}
  if (typeof value === "object") {return Object.values(value).every(isJson)}
  return false
}

const parseJson = (contents: string): Json | undefined => {
  try {
    const parsed: unknown = JSON.parse(contents)
    return isJson(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

const enginesNode = (contents: string): ReadonlyArray<Found> => {
  const parsed = parseJson(contents)
  if (!isRecord(parsed) || !isRecord(parsed.engines)) {return []}
  const node = parsed.engines.node
  return typeof node === "string" && node.trim().length > 0
    ? [{ expected: node.trim(), source: "package.json", rollForward: undefined }]
    : []
}

const globalJson = (contents: string): ReadonlyArray<Found> => {
  const parsed = parseJson(contents)
  if (!isRecord(parsed) || !isRecord(parsed.sdk)) {return []}
  const version = parsed.sdk.version
  if (typeof version !== "string" || version.trim().length === 0) {return []}
  const rollForward = parsed.sdk.rollForward
  return [{
    expected: version.trim(),
    source: "global.json",
    rollForward: typeof rollForward === "string" ? rollForward.trim().toLowerCase() : undefined
  }]
}

const toolVersions = (tools: ReadonlyArray<string>) => (contents: string): ReadonlyArray<Found> => {
  for (const raw of contents.split("\n")) {
    const line = raw.split("#")[0]?.trim() ?? ""
    const [tool, ...versions] = line.split(/\s+/)
    if (tool !== undefined && tools.includes(tool) && versions.length > 0) {
      return [{ expected: versions.join(" || "), source: ".tool-versions", rollForward: undefined }]
    }
  }
  return []
}

/**
 * Runtime checks of zwt doctor. Adding a runtime is one entry here: its name, the files that
 * pin it, and how an installed version is accepted. A missing file adds nothing.
 */
export const runtimeTable: ReadonlyArray<RuntimeSpec> = [
  {
    runtime: "node",
    sources: [
      { file: ".nvmrc", read: plain(".nvmrc") },
      { file: ".node-version", read: plain(".node-version") },
      { file: "package.json", read: enginesNode },
      { file: ".tool-versions", read: toolVersions(["nodejs", "node"]) }
    ],
    accepts: (found, installed) => satisfiesRange(found.expected, installed)
  },
  {
    runtime: "dotnet",
    sources: [
      { file: "global.json", read: globalJson },
      { file: ".tool-versions", read: toolVersions(["dotnet", "dotnet-core"]) }
    ],
    accepts: (found, installed) =>
      found.source === "global.json"
        ? satisfiesSdk(found.expected, found.rollForward, installed)
        : satisfiesRange(found.expected, installed)
  },
  {
    runtime: "bun",
    sources: [{ file: ".tool-versions", read: toolVersions(["bun"]) }],
    accepts: (found, installed) => satisfiesRange(found.expected, installed)
  }
]

type Version = readonly [number, number, number]

const parseVersion = (text: string): Version | undefined => {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+].*)?$/.exec(text.trim())
  if (match === null) {return undefined}
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)]
}

const compare = (left: Version, right: Version): number => {
  for (const index of [0, 1, 2] as const) {
    if (left[index] !== right[index]) {return left[index] < right[index] ? -1 : 1}
  }
  return 0
}

const precision = (text: string): number => {
  const core = text.trim().replace(/^v/, "").split(/[-+]/)[0] ?? ""
  return core.split(".").filter((part) => /^\d+$/.test(part)).length
}

const upperBound = (base: Version, parts: number, kind: "caret" | "tilde"): Version => {
  if (kind === "tilde") {return parts <= 1 ? [base[0] + 1, 0, 0] : [base[0], base[1] + 1, 0]}
  if (base[0] > 0 || parts <= 1) {return [base[0] + 1, 0, 0]}
  if (base[1] > 0 || parts === 2) {return [0, base[1] + 1, 0]}
  return [0, 0, base[2] + 1]
}

/** True or false when the comparator is understood, undefined when it is not a version expression. */
const comparator = (token: string, installed: Version): boolean | undefined => {
  const match = /^(\^|~|>=|<=|>|<|=)?\s*(.+)$/.exec(token)
  if (match === null) {return undefined}
  const operator = match[1] ?? ""
  const rest = (match[2] ?? "").trim()
  if (/^[xX*]$/.test(rest)) {return operator === "" ? true : undefined}
  const wildcard = /^v?(\d+)(?:\.(\d+))?\.[xX*]$/.exec(rest)
  if (wildcard !== null && operator === "") {
    const major = Number(wildcard[1])
    return wildcard[2] === undefined ? installed[0] === major : installed[0] === major && installed[1] === Number(wildcard[2])
  }
  const base = parseVersion(rest)
  if (base === undefined) {return undefined}
  const parts = precision(rest)
  const order = compare(installed, base)
  switch (operator) {
    case ">=":
      return order >= 0
    case ">":
      return order > 0
    case "<=":
      return order <= 0
    case "<":
      return order < 0
    case "^":
      return order >= 0 && compare(installed, upperBound(base, parts, "caret")) < 0
    case "~":
      return order >= 0 && compare(installed, upperBound(base, parts, "tilde")) < 0
    default:
      if (parts >= 3) {return order === 0}
      if (parts === 2) {return installed[0] === base[0] && installed[1] === base[1]}
      return installed[0] === base[0]
  }
}

/**
 * Node-style ranges: exact, partial (20, 20.1), x-ranges (20.x), ^, ~, comparators,
 * space-separated AND and || OR. An expression this does not understand is accepted,
 * so an alias such as lts/* never turns into a false warning.
 */
export const satisfiesRange = (expected: string, installedText: string): boolean => {
  const installed = parseVersion(installedText)
  if (installed === undefined) {return true}
  const alternatives = expected.split("||").map((part) => part.trim()).filter((part) => part.length > 0)
  if (alternatives.length === 0) {return true}
  const results = alternatives.map((alternative) => {
    const tokens = alternative.replaceAll(/(>=|<=|>|<|=|\^|~)\s+/g, "$1").split(/[\s,]+/).filter((token) => token.length > 0)
    const checks = tokens.map((token) => comparator(token, installed))
    if (checks.some((check) => check === undefined)) {return undefined}
    return checks.every((check) => check === true)
  })
  if (results.some((result) => result === undefined)) {return true}
  return results.some((result) => result === true)
}

const sdkBand = (version: Version): number => Math.floor(version[2] / 100)

/** global.json pins an SDK. rollForward defaults to latestPatch, and an installed SDK older than the pin never matches. */
export const satisfiesSdk = (expected: string, rollForward: string | undefined, installedText: string): boolean => {
  const pinned = parseVersion(expected)
  const installed = parseVersion(installedText)
  if (pinned === undefined || installed === undefined) {return true}
  const order = compare(installed, pinned)
  if (order === 0) {return true}
  if (order < 0) {return false}
  const policy = (rollForward ?? "latestpatch").toLowerCase()
  if (policy === "disable") {return false}
  if (policy === "patch" || policy === "latestpatch") {
    return installed[0] === pinned[0] && installed[1] === pinned[1] && sdkBand(installed) === sdkBand(pinned)
  }
  if (policy === "feature" || policy === "latestfeature") {
    return installed[0] === pinned[0] && installed[1] === pinned[1]
  }
  if (policy === "minor" || policy === "latestminor") {return installed[0] === pinned[0]}
  if (policy === "major" || policy === "latestmajor") {return true}
  return true
}

const shown = (version: string): string => version.trim().replace(/^v/, "")

const readOptional = (path: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.readFileString(path).pipe(Effect.option)
  })

export const runtimeChecks = (repo: string) =>
  Effect.gen(function*() {
    const versions = yield* RuntimeVersions
    const checks: Array<RuntimeCheck> = []
    const cache = new Map<RuntimeName, ReadonlyArray<string>>()
    for (const spec of runtimeTable) {
      for (const source of spec.sources) {
        const contents = yield* readOptional(join(repo, source.file))
        if (Option.isNone(contents)) {continue}
        for (const found of source.read(contents.value)) {
          let installed = cache.get(spec.runtime)
          if (installed === undefined) {
            installed = yield* versions.versions(spec.runtime)
            cache.set(spec.runtime, installed)
          }
          if (installed.length === 0) {
            checks.push({
              name: "runtime",
              status: "warn",
              detail: "runtime " + spec.runtime + " not installed (expected " + found.expected + " from " + found.source + ")"
            })
            continue
          }
          const match = installed.find((candidate) => spec.accepts(found, candidate))
          const current = shown(match ?? installed.at(-1) ?? "")
          checks.push(match !== undefined
            ? { name: "runtime", status: "ok", detail: spec.runtime + " " + current + " matches " + found.expected + " from " + found.source }
            : { name: "runtime", status: "warn", detail: "expected " + found.expected + " from " + found.source + ", found " + installed.map(shown).join(", ") })
        }
      }
    }
    return checks
  })
