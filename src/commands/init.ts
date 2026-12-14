import { Effect, FileSystem, Option } from "effect"
import type { PlatformError } from "effect"
import { ConfigWriteFailed, OverwriteRefused } from "../errors.ts"
import {
  globalGitConfigCandidates,
  importIdentities,
  includePaths,
  renderZwtToml,
  starterDrafts
} from "../include-if.ts"
import type { IdentityDraft } from "../include-if.ts"
import { parseConfig } from "../services/Config.ts"
import { Prompt } from "../services/Prompt.ts"

/**
 * `source` is the zwt.toml text written (or planned). `skipped` counts includeIf identities found in the
 * git config and left out because nobody asked for them (docs/adr/0006).
 */
export type InitResult =
  | { readonly _tag: "Imported"; readonly file: string; readonly count: number; readonly source: string }
  | { readonly _tag: "Starter"; readonly file: string; readonly source: string; readonly skipped: number }
  | { readonly _tag: "Declined"; readonly file: string }

const readOptional = (path: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.readFileString(path).pipe(
      Effect.map(Option.some),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(Option.none<string>()))
    )
  })

const loadGitConfigs = (roots: ReadonlyArray<string>, home: string) =>
  Effect.gen(function*() {
    const files = new Map<string, string>()
    const pending = [...roots]
    const seen = new Set<string>()
    while (pending.length > 0) {
      const file = pending.shift()
      if (file === undefined || seen.has(file)) {continue}
      seen.add(file)
      const text = yield* readOptional(file)
      if (Option.isNone(text)) {continue}
      files.set(file, text.value)
      for (const path of includePaths(text.value, file, home)) {pending.push(path)}
    }
    return files
  })

const plural = (count: number) => `${count} includeIf ${count === 1 ? "identity" : "identities"}`

export const importChoice = (imported: ReadonlyArray<IdentityDraft>) =>
  `import ${plural(imported.length)} (${imported.flatMap((draft) => draft.matches).join(", ")})`
export const starterChoice = "personal starter only"
export const cancelChoice = "cancel"

type Plan = { readonly _tag: "Import" } | { readonly _tag: "Starter"; readonly asked: boolean } | { readonly _tag: "Cancel" }

/**
 * includeIf identities are imported only with --import-includeif or when chosen in a terminal.
 * They often belong to other folders (work, clients), so a silent import is not the default (docs/adr/0006).
 */
const planImport = (options: {
  readonly imported: ReadonlyArray<IdentityDraft>
  readonly importIncludeIf: boolean
  readonly ask: boolean
}) =>
  Effect.gen(function*() {
    const { ask, imported, importIncludeIf } = options
    if (imported.length === 0) {return { _tag: "Starter", asked: false } satisfies Plan}
    if (importIncludeIf) {return { _tag: "Import" } satisfies Plan}
    if (!ask) {return { _tag: "Starter", asked: false } satisfies Plan}
    const picked = yield* (yield* Prompt).select(
      "includeIf identities found in your git config",
      [importChoice(imported), starterChoice, cancelChoice]
    )
    if (picked === cancelChoice) {return { _tag: "Cancel" } satisfies Plan}
    return picked === starterChoice ? { _tag: "Starter", asked: true } satisfies Plan : { _tag: "Import" } satisfies Plan
  })

const writeFailed = (file: string) => (error: PlatformError.PlatformError) =>
  new ConfigWriteFailed({ file, detail: error.reason._tag === "PermissionDenied" ? "permission denied" : error.message })

/** Write `zwt.toml`: a personal starter, or includeIf gitdir identities when asked. Never edits git config. */
export const initConfig = (options: {
  readonly file: string
  readonly home: string
  readonly xdgConfigHome: string | undefined
  readonly yes: boolean
  readonly interactive: boolean
  readonly importIncludeIf?: boolean
}) =>
  Effect.gen(function*() {
    const { file, home, interactive, xdgConfigHome, yes } = options
    const fs = yield* FileSystem.FileSystem
    const existing = yield* readOptional(file)
    const ask = interactive && !yes
    if (Option.isSome(existing) && !yes) {
      const overwrite = interactive ? yield* (yield* Prompt).confirm(`Overwrite ${file}?`) : false
      if (!overwrite) {return yield* new OverwriteRefused({ file })}
    }

    const roots = globalGitConfigCandidates(home, xdgConfigHome)
    const imported = importIdentities(yield* loadGitConfigs(roots, home), roots, home)
    const plan = yield* planImport({ imported, importIncludeIf: options.importIncludeIf ?? false, ask })
    if (plan._tag === "Cancel") {return { _tag: "Declined", file } satisfies InitResult}
    const importing = plan._tag === "Import"
    /** One question is enough: skip this one when the user already answered the overwrite or the import choice. */
    const answered = Option.isSome(existing) || (plan._tag === "Starter" && plan.asked)
    if (ask && !answered) {
      const message = importing
        ? `Import ${plural(imported.length)} into ${file}?`
        : `Write a starter config to ${file}?`
      if (!(yield* (yield* Prompt).confirm(message))) {return { _tag: "Declined", file } satisfies InitResult}
    }

    const drafts = importing ? imported : starterDrafts
    const source = renderZwtToml(drafts)
    yield* parseConfig(file, source)
    const slash = file.lastIndexOf("/")
    if (slash > 0) {yield* fs.makeDirectory(file.slice(0, slash), { recursive: true }).pipe(Effect.mapError(writeFailed(file)))}
    yield* fs.writeFileString(file, source).pipe(Effect.mapError(writeFailed(file)))
    return importing
      ? { _tag: "Imported", file, count: drafts.length, source } satisfies InitResult
      : { _tag: "Starter", file, source, skipped: imported.length } satisfies InitResult
  })
