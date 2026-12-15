import { Effect } from "effect"
import { originDefaultBranch } from "../default-branch.ts"
import type { IdentityDraft, ProjectDraft } from "../include-if.ts"
import { defaultDiscoverDepth, discoverRepos } from "../repos.ts"
import { expandHome } from "../resolve.ts"

const folderOf = (match: string, home: string): string | undefined => {
  const folder = match.endsWith("/**") ? match.slice(0, -"/**".length) : match
  return /[*?[]/.test(folder) ? undefined : expandHome(folder, home)
}

const commonest = (branches: ReadonlyArray<string>): string | undefined => {
  const counts = new Map<string, number>()
  for (const branch of branches) {counts.set(branch, (counts.get(branch) ?? 0) + 1)}
  return [...counts.entries()].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0]?.[0]
}

export interface DetectedBases {
  readonly identities: ReadonlyArray<IdentityDraft>
  readonly projects: ReadonlyArray<ProjectDraft>
  readonly withoutBase: ReadonlyArray<string>
}

/**
 * The base branch of every imported profile, from the `origin/HEAD` of the repos below its folder.
 * The branch most repos share becomes the profile's `base_branch`, and a repo with another base gets its own `[[project]]`.
 * A profile with no repo that has an `origin/HEAD` gets no `base_branch` and is listed in `withoutBase`: zwt never guesses `main` here.
 */
export const detectBases = (drafts: ReadonlyArray<IdentityDraft>, home: string) =>
  Effect.gen(function*() {
    const projects = new Map<string, ProjectDraft>()
    const withoutBase: Array<string> = []
    const identities: Array<IdentityDraft> = []
    for (const draft of drafts) {
      const bases: Record<string, string> = {}
      for (const match of draft.matches) {
        const folder = folderOf(match, home)
        const found = folder === undefined
          ? []
          : (yield* discoverRepos(folder, defaultDiscoverDepth)).flatMap((repo) => {
            const base = originDefaultBranch(repo)
            return base === undefined ? [] : [{ repo, base }]
          })
        const base = commonest(found.map((entry) => entry.base))
        if (base === undefined) {
          withoutBase.push(match)
          continue
        }
        bases[match] = base
        for (const entry of found) {
          if (entry.base !== base) {projects.set(entry.repo, { path: entry.repo, identity: draft.key, base: entry.base })}
        }
      }
      identities.push(Object.keys(bases).length === 0 ? draft : { ...draft, bases })
    }
    return { identities, projects: [...projects.values()], withoutBase } satisfies DetectedBases
  })
