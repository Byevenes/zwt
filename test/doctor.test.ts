import { readFileSync } from "node:fs"
import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem, Layer, Option, PlatformError, Schema } from "effect"
import { TestConsole } from "effect/testing"
import { DoctorAllSchema, DoctorRepoSchema, runDoctor } from "../src/commands/doctor.ts"
import { GitCommandFailed } from "../src/errors.ts"
import { Config } from "../src/services/Config.ts"
import type { ZwtConfig } from "../src/services/Config.ts"
import { DryRunLog } from "../src/services/DryRun.ts"
import { Git } from "../src/services/Git.ts"
import { RuntimeVersions } from "../src/runtime.ts"
import { doctorAll, doctorRepo, doctorRepos } from "./doctor-json.ts"

const source = readFileSync(new URL("./fixtures/valid.toml", import.meta.url), "utf8")
const configLayer = Config.live.pipe(
  Layer.provide(FileSystem.layerNoop({
    readFileString: () => Effect.succeed(source),
    writeFileString: () => Effect.die("doctor must not write config")
  }))
)
const repo = "/home/jane/work/acme/web"
const notes = "/home/jane/personal/notes"
const home = "/home/jane"
const configFile = "/cfg/zwt.toml"
const hooksUnset = new GitCommandFailed({ args: ["config", "--get", "core.hooksPath"], exitCode: 1, stderr: "" })
const sshUnsetExisting = new GitCommandFailed({ args: ["config", "--get", "core.sshCommand"], exitCode: 1, stderr: "" })
const notRepo = new GitCommandFailed({ args: ["rev-parse", "--show-toplevel"], exitCode: 128, stderr: "fatal: not a git repository" })

const matching = {
  "rev-parse --show-toplevel": repo,
  "config --get user.email": "jane.doe@example.com",
  "remote get-url origin": "git@gitlab.com:acme/web.git",
  "config --get core.hooksPath": hooksUnset,
  "config --get core.sshCommand": sshUnsetExisting
}

const isWrite = (call: ReadonlyArray<string>) =>
  call[0] === "fetch" ||
  (call[0] === "worktree" && call[1] === "add") ||
  (call[0] === "config" && (call.includes("--worktree") || (call[1] === "--local" && !call.includes("--get"))))

const logged = (lines: ReadonlyArray<unknown>) => lines.map(String).join("\n")

const remoteRules = {
  version: 1 as const,
  identity: {
    personal: { name: "Jane Doe", email: "jane@example.com" },
    external: { name: "Jane External", email: "jane.external@example.com" }
  },
  project: [{ path: notes, identity: "personal" }],
  remote: [{ pattern: "github.com/other-org/", identity: "external" }]
} satisfies ZwtConfig

const remoteLayer = Layer.succeed(Config, {
  load: () => Effect.succeed(remoteRules),
  upsertProject: () => Effect.die("doctor must not write config")
})

const noRuntimeFiles = FileSystem.layerNoop({})

const provideWith = (
  fake: ReturnType<typeof Git.fake>,
  config: Layer.Layer<Config>,
  files: Layer.Layer<FileSystem.FileSystem>,
  versions: Partial<Record<"node" | "dotnet" | "bun", string>>
) => Layer.mergeAll(fake.layer, config, TestConsole.layer, DryRunLog.layer, files, RuntimeVersions.fake(versions))

const provide = (fake: ReturnType<typeof Git.fake>, config: Layer.Layer<Config> = configLayer) =>
  provideWith(fake, config, noRuntimeFiles, {})

const doctor = (options: {
  readonly all?: boolean
  readonly output?: "text" | "json"
  readonly path?: Option.Option<string>
  readonly cwd?: string
} = {}) =>
  runDoctor({
    all: options.all ?? false,
    output: options.output ?? "text",
    path: options.path ?? Option.none(),
    cwd: options.cwd ?? repo,
    home,
    configFile
  })

describe("zwt doctor", () => {
  it("does not branch on the dry-run flag", () => {
    const text = readFileSync(new URL("../src/commands/doctor.ts", import.meta.url), "utf8")
    expect(text.includes("DryRun")).toBe(false)
    expect(text.includes("dry-run")).toBe(false)
    expect(text.includes("dryRun")).toBe(false)
    expect(text.includes("configSet")).toBe(false)
  })

  it.effect("reports a matching email, a matching origin and the git default hooks path", () => {
    const fake = Git.fake(matching)
    return Effect.gen(function*() {
      yield* doctor()
      expect(logged(yield* TestConsole.logLines)).toBe(
        [
          "identity ok matches jane.doe@example.com",
          "expect_remote ok origin contains gitlab.com:acme/",
          "remote_identity ok no [[remote]]",
          "hooksPath ok git default",
          "sshCommand ok (unset)"
        ].join("\n")
      )
      expect(yield* (yield* DryRunLog).planned).toEqual([])
      expect(fake.calls.some(isWrite)).toBe(false)
    }).pipe(Effect.provide(provide(fake)))
  })

  it.effect("fails a mismatched email and still reports the other checks", () => {
    const fake = Git.fake({
      ...matching,
      "config --get user.email": "other@example.com",
      "remote get-url origin": new GitCommandFailed({
        args: ["remote", "get-url", "origin"],
        exitCode: 2,
        stderr: "error: No such remote 'origin'"
      })
    })
    return Effect.gen(function*() {
      const error = yield* Effect.flip(doctor())
      expect(error._tag).toBe("DoctorFailed")
      if (error._tag === "DoctorFailed") {
        expect(error.message).toBe("2 checks failed")
        expect(error.fix).toContain(`git -C ${repo} config --worktree user.email jane.doe@example.com`)
        expect(error.fix).toContain("includeIf")
        expect(error.fix).toContain(`git -C ${repo} remote add origin`)
      }
      const text = logged(yield* TestConsole.logLines)
      expect(text).toContain("identity fail")
      expect(text).toContain("expect_remote fail")
      expect(text).toContain("hooksPath ok git default")
      expect(text).toContain("  fix: git -C")
      expect(fake.calls.some(isWrite)).toBe(false)
    }).pipe(Effect.provide(provide(fake)))
  })

  it.effect("warns, without a fix, when the main checkout has no email", () => {
    const fake = Git.fake({
      ...matching,
      "config --get user.email": new GitCommandFailed({ args: ["config", "--get", "user.email"], exitCode: 1, stderr: "" }),
      "rev-parse --path-format=absolute --git-common-dir": `${repo}/.git`
    })
    return Effect.gen(function*() {
      yield* doctor()
      const text = logged(yield* TestConsole.logLines)
      expect(text).toContain("identity warn main checkout has no email")
      expect(text).toContain("expected jane.doe@example.com")
      expect(text).not.toContain("fix:")
      expect(fake.calls.some(isWrite)).toBe(false)
    }).pipe(Effect.provide(provide(fake)))
  })

  it.effect("still fails an unset email inside a linked worktree", () => {
    const fake = Git.fake({
      ...matching,
      "config --get user.email": new GitCommandFailed({ args: ["config", "--get", "user.email"], exitCode: 1, stderr: "" }),
      "rev-parse --path-format=absolute --git-common-dir": "/home/jane/work/acme/elsewhere/.git"
    })
    return Effect.gen(function*() {
      const error = yield* Effect.flip(doctor())
      expect(error._tag).toBe("DoctorFailed")
      expect(logged(yield* TestConsole.logLines)).toContain("identity fail")
    }).pipe(Effect.provide(provide(fake)))
  })

  it.effect("fails an unresolved email without saying the selector was skipped", () => {
    const outside = "/srv/other/tool"
    const fake = Git.fake({
      "rev-parse --show-toplevel": outside,
      "config --get user.email": "jane@example.com",
      "config --get core.hooksPath": hooksUnset,
      "config --get core.sshCommand": sshUnsetExisting
    })
    return Effect.gen(function*() {
      const error = yield* Effect.flip(doctor({ cwd: outside }))
      expect(error._tag).toBe("DoctorFailed")
      if (error._tag === "DoctorFailed") {
        expect(error.message).toBe("1 check failed")
        expect(error.fix).toContain("zwt identity set")
        expect(error.fix.includes("selector skipped")).toBe(false)
      }
      expect(logged(yield* TestConsole.logLines)).toContain("expect_remote ok no expect_remote")
    }).pipe(Effect.provide(provide(fake)))
  })

  it.effect("accepts a repo with no expect_remote", () => {
    const notes = "/home/jane/personal/notes"
    const fake = Git.fake({
      "rev-parse --show-toplevel": notes,
      "config --get user.email": "jane@example.com",
      "config --get core.hooksPath": hooksUnset,
      "config --get core.sshCommand": sshUnsetExisting
    })
    return Effect.gen(function*() {
      yield* doctor({ cwd: notes })
      expect(logged(yield* TestConsole.logLines)).toContain("expect_remote ok no expect_remote")
      expect(fake.calls.some((call) => call[0] === "remote")).toBe(false)
    }).pipe(Effect.provide(provide(fake)))
  })

  it.effect("fails when the origin url misses the substring, including case", () => {
    const fake = Git.fake({ ...matching, "remote get-url origin": "https://GitLab.com/acme/web.git" })
    return Effect.gen(function*() {
      const error = yield* Effect.flip(doctor())
      expect(error._tag).toBe("DoctorFailed")
      if (error._tag === "DoctorFailed") {
        expect(error.fix).toContain(`git -C ${repo} remote set-url origin`)
        expect(error.fix).toContain("gitlab.com:acme/")
      }
      expect(logged(yield* TestConsole.logLines)).toContain("expect_remote fail")
    }).pipe(Effect.provide(provide(fake)))
  })

  it.effect("warns when hooksPath is set and still exits successfully", () => {
    const fake = Git.fake({ ...matching, "config --get core.hooksPath": "/custom/hooks" })
    return Effect.gen(function*() {
      yield* doctor()
      const text = logged(yield* TestConsole.logLines)
      expect(text).toContain("hooksPath warn /custom/hooks")
      expect(text.includes("hooksPath fail")).toBe(false)
    }).pipe(Effect.provide(provide(fake)))
  })

  it.effect("normalizes a path argument the same way as identity check", () => {
    const fake = Git.fake({
      [`${repo}\0rev-parse --show-toplevel`]: repo,
      [`${repo}\0config --get user.email`]: "jane.doe@example.com",
      [`${repo}\0remote get-url origin`]: "git@gitlab.com:acme/web.git",
      [`${repo}\0config --get core.hooksPath`]: hooksUnset,
      [`${repo}\0config --get core.sshCommand`]: sshUnsetExisting
    })
    return Effect.gen(function*() {
      yield* doctor({ path: Option.some("~/work/acme/web"), cwd: "/tmp" })
      expect(logged(yield* TestConsole.logLines)).toContain("identity ok matches jane.doe@example.com")
    }).pipe(Effect.provide(provide(fake)))
  })

  it.effect("versions the json of one repo with schemaVersion 1 and keeps the report fields", () => {
    const fake = Git.fake({ ...matching, "config --get user.email": "other@example.com" })
    return Effect.gen(function*() {
      yield* Effect.flip(doctor({ output: "json" }))
      const parsed = doctorRepo(logged(yield* TestConsole.logLines))
      expect(parsed.schemaVersion).toBe(1)
      expect(Object.keys(parsed)).toEqual(["schemaVersion", "repo", "currentEmail", "expectedEmail", "status", "checks"])
      expect(parsed.checks.every((check) => typeof check.detail === "string")).toBe(true)
      const decode = Schema.decodeUnknownSync(DoctorRepoSchema, { onExcessProperty: "error" })
      expect(() => decode({ ...parsed, schemaVersion: 2 })).toThrow()
      expect(() => decode({
        repo: parsed.repo,
        currentEmail: parsed.currentEmail,
        expectedEmail: parsed.expectedEmail,
        status: parsed.status,
        checks: parsed.checks
      })).toThrow()
    }).pipe(Effect.provide(provide(fake)))
  })

  it.effect("prints one repo as json and includes fix only on failures", () => {
    const fake = Git.fake({ ...matching, "config --get user.email": "other@example.com" })
    return Effect.gen(function*() {
      const error = yield* Effect.flip(doctor({ output: "json" }))
      expect(error._tag).toBe("DoctorFailed")
      const parsed = doctorRepo(logged(yield* TestConsole.logLines))
      expect(parsed.repo).toBe(repo)
      expect(parsed.currentEmail).toBe("other@example.com")
      expect(parsed.expectedEmail).toBe("jane.doe@example.com")
      expect(parsed.status).toBe("fail")
      expect(parsed.checks.map((check) => check.name)).toEqual(["identity", "expect_remote", "remote_identity", "hooksPath", "sshCommand"])
      const identity = parsed.checks[0]
      expect(identity?.status).toBe("fail")
      expect(identity?.fix).toContain("config --worktree user.email")
      expect(parsed.checks[1]?.fix).toBeUndefined()
      expect(parsed.checks[2]?.fix).toBeUndefined()
      expect(parsed.checks[3]?.fix).toBeUndefined()
    }).pipe(Effect.provide(provide(fake)))
  })

  it.effect("fails when origin matches a [[remote]] for a different identity", () => {
    const fake = Git.fake({
      "rev-parse --show-toplevel": notes,
      "config --get user.email": "jane@example.com",
      "remote get-url origin": "https://github.com/other-org/notes.git",
      "config --get core.hooksPath": hooksUnset,
      "config --get core.sshCommand": sshUnsetExisting
    })
    return Effect.gen(function*() {
      const error = yield* Effect.flip(doctor({ cwd: notes }))
      expect(error._tag).toBe("DoctorFailed")
      if (error._tag === "DoctorFailed") {
        expect(error.message).toBe("1 check failed")
        expect(error.fix).toBe(`zwt identity set external ${notes}`)
      }
      const text = logged(yield* TestConsole.logLines)
      expect(text).toContain("identity ok matches jane@example.com")
      expect(text).toContain("expect_remote ok no expect_remote")
      expect(text).toContain('remote_identity fail origin https://github.com/other-org/notes.git matches "github.com/other-org/"')
      expect(text).toContain(`fix: zwt identity set external ${notes}`)
      expect(fake.calls.some(isWrite)).toBe(false)
    }).pipe(Effect.provide(provide(fake, remoteLayer)))
  })

  it.effect("does not fail a [[remote]] table when the repo has no origin", () => {
    const fake = Git.fake({
      "rev-parse --show-toplevel": notes,
      "config --get user.email": "jane@example.com",
      "remote get-url origin": new GitCommandFailed({
        args: ["remote", "get-url", "origin"],
        exitCode: 2,
        stderr: "error: No such remote 'origin'"
      }),
      "config --get core.hooksPath": hooksUnset,
      "config --get core.sshCommand": sshUnsetExisting
    })
    return Effect.gen(function*() {
      yield* doctor({ cwd: notes })
      expect(logged(yield* TestConsole.logLines)).toContain("remote_identity ok no origin")
    }).pipe(Effect.provide(provide(fake, remoteLayer)))
  })

  it.effect("does not fail when origin matches no [[remote]] pattern", () => {
    const fake = Git.fake({
      "rev-parse --show-toplevel": notes,
      "config --get user.email": "jane@example.com",
      "remote get-url origin": "git@gitlab.com:acme/notes.git",
      "config --get core.hooksPath": hooksUnset,
      "config --get core.sshCommand": sshUnsetExisting
    })
    return Effect.gen(function*() {
      yield* doctor({ cwd: notes })
      expect(logged(yield* TestConsole.logLines)).toContain("remote_identity ok no matching [[remote]]")
    }).pipe(Effect.provide(provide(fake, remoteLayer)))
  })

  it.effect("accepts an origin whose [[remote]] identity is the folder identity", () => {
    const agreed = Layer.succeed(Config, {
      load: () =>
        Effect.succeed({
          ...remoteRules,
          remote: [{ pattern: "github.com/other-org/", identity: "personal" }]
        }),
      upsertProject: () => Effect.die("doctor must not write config")
    })
    const fake = Git.fake({
      "rev-parse --show-toplevel": notes,
      "config --get user.email": "jane@example.com",
      "remote get-url origin": "https://github.com/other-org/notes.git",
      "config --get core.hooksPath": hooksUnset,
      "config --get core.sshCommand": sshUnsetExisting
    })
    return Effect.gen(function*() {
      yield* doctor({ cwd: notes })
      expect(logged(yield* TestConsole.logLines)).toContain("remote_identity ok origin requires personal")
    }).pipe(Effect.provide(provide(fake, agreed)))
  })
})

const allConfig = {
  version: 1 as const,
  identity: {
    personal: { name: "Jane Doe", email: "jane@example.com" },
    work: { name: "Jane Doe", email: "jane.doe@example.com" }
  },
  profile: [
    { match: "/home/jane/wide/**", identity: "personal" },
    { match: "/home/jane/repo/**", identity: "work", expect_remote: "gitlab.com:acme/" },
    { match: "/home/jane/repo/src/**", identity: "personal" },
    { match: "/home/jane/nested/app/**", identity: "personal" },
    { match: "/home/jane/solo/**", identity: "personal" }
  ],
  project: [
    { path: "/home/jane/repo/", identity: "work" },
    { path: "/home/jane/missing", identity: "personal" },
    { path: "/home/jane/nested/app/src", email: "jane.ext@example.com" }
  ]
} satisfies ZwtConfig

const allLayer = Layer.succeed(Config, {
  load: () => Effect.succeed(allConfig),
  upsertProject: () => Effect.die("doctor must not write config")
})

const key = (cwd: string, args: string) => `${cwd}\0${args}`

const allResponses = {
  [key("/home/jane/repo", "rev-parse --show-toplevel")]: "/home/jane/repo",
  [key("/home/jane/missing", "rev-parse --show-toplevel")]: notRepo,
  [key("/home/jane/nested/app/src", "rev-parse --show-toplevel")]: "/home/jane/nested/app",
  [key("/home/jane/wide", "rev-parse --show-toplevel")]: notRepo,
  [key("/home/jane/repo/src", "rev-parse --show-toplevel")]: "/home/jane/repo",
  [key("/home/jane/solo", "rev-parse --show-toplevel")]: "/home/jane/solo",
  [key("/home/jane/repo", "config --get user.email")]: "jane.doe@example.com",
  [key("/home/jane/repo", "remote get-url origin")]: "git@gitlab.com:acme/repo.git",
  [key("/home/jane/repo", "config --get core.hooksPath")]: hooksUnset,
  [key("/home/jane/repo", "config --get core.sshCommand")]: sshUnsetExisting,
  [key("/home/jane/nested/app", "config --get user.email")]: "jane@example.com",
  [key("/home/jane/nested/app", "config --get core.hooksPath")]: hooksUnset,
  [key("/home/jane/nested/app", "config --get core.sshCommand")]: sshUnsetExisting,
  [key("/home/jane/solo", "config --get user.email")]: "jane@example.com",
  [key("/home/jane/solo", "config --get core.hooksPath")]: hooksUnset,
  [key("/home/jane/solo", "config --get core.sshCommand")]: sshUnsetExisting
}

describe("zwt doctor --all", () => {
  it.effect("lists project toplevels, skips non-repo profile roots, and continues after a bad path", () => {
    const fake = Git.fake(allResponses)
    return Effect.gen(function*() {
      const error = yield* Effect.flip(doctor({ all: true, path: Option.some("/home/jane/ignored"), cwd: "/home/jane/ignored" }))
      expect(error._tag).toBe("DoctorFailed")
      if (error._tag === "DoctorFailed") {expect(error.fix).toContain(`edit ${configFile}`)}
      const text = logged(yield* TestConsole.logLines)
      expect(text.startsWith("repo | current email | expected email | status\n")).toBe(true)
      const rows = text.split("\n").filter((line) => line.startsWith("/")).map((line) => line.split(" | ")[0])
      expect(rows).toEqual([
        "/home/jane/repo",
        "/home/jane/missing",
        "/home/jane/nested/app",
        "/home/jane/solo"
      ])
      expect(text.includes("/home/jane/wide")).toBe(false)
      expect(text.includes("/home/jane/ignored")).toBe(false)
      expect(text.includes("/home/jane/repo/src")).toBe(false)
      expect(text.includes("/home/jane/nested/app/src")).toBe(false)
      expect(text).toContain("/home/jane/repo | jane.doe@example.com | jane.doe@example.com | ok")
      expect(text).toContain("/home/jane/missing | (unset) | (unresolved) | fail")
      expect(text).toContain("/home/jane/nested/app | jane@example.com | jane@example.com | ok")
      expect(text).toContain(`edit ${configFile}: [[project]] path /home/jane/missing is not a git repository`)
      expect(text.includes("git init")).toBe(false)
      expect(fake.calls.some(isWrite)).toBe(false)
    }).pipe(Effect.provide(provide(fake, allLayer)))
  })

  it.effect("versions the --all json with schemaVersion 1 and leaves each repo unversioned", () => {
    const fake = Git.fake(allResponses)
    return Effect.gen(function*() {
      yield* Effect.flip(doctor({ all: true, output: "json" }))
      const parsed = doctorAll(logged(yield* TestConsole.logLines))
      expect(parsed.schemaVersion).toBe(1)
      expect(Object.keys(parsed)).toEqual(["schemaVersion", "repos"])
      expect(parsed.repos.length).toBeGreaterThan(0)
      for (const row of parsed.repos) {
        expect(Object.keys(row)).toEqual(["repo", "currentEmail", "expectedEmail", "status", "checks"])
      }
      const decode = Schema.decodeUnknownSync(DoctorAllSchema, { onExcessProperty: "error" })
      expect(() => decode({ ...parsed, schemaVersion: 2 })).toThrow()
      expect(() => decode({ repos: parsed.repos })).toThrow()
    }).pipe(Effect.provide(provide(fake, allLayer)))
  })

  it.effect("prints the same rows as json", () => {
    const fake = Git.fake(allResponses)
    return Effect.gen(function*() {
      yield* Effect.flip(doctor({ all: true, output: "json" }))
      const parsed = { repos: doctorRepos(logged(yield* TestConsole.logLines)) }
      expect(parsed.repos.map((row) => row.repo)).toEqual([
        "/home/jane/repo",
        "/home/jane/missing",
        "/home/jane/nested/app",
        "/home/jane/solo"
      ])
      expect(parsed.repos[0]?.status).toBe("ok")
      expect(parsed.repos[0]?.checks.every((check) => check.fix === undefined)).toBe(true)
      expect(parsed.repos[1]?.checks[0]).toMatchObject({ name: "repository" })
      expect(parsed.repos[1]?.checks[0]?.fix).toContain(configFile)
    }).pipe(Effect.provide(provide(fake, allLayer)))
  })

  it.effect("prints only the header when nothing is configured", () => {
    const empty = Layer.succeed(Config, {
      load: () => Effect.succeed({ version: 1 as const, identity: {} }),
      upsertProject: () => Effect.die("doctor must not write config")
    })
    const fake = Git.fake({})
    return Effect.gen(function*() {
      yield* doctor({ all: true })
      expect(logged(yield* TestConsole.logLines)).toBe("repo | current email | expected email | status")
    }).pipe(Effect.provide(provide(fake, empty)))
  })

  it.effect("prints an empty repos array as json when nothing is configured", () => {
    const empty = Layer.succeed(Config, {
      load: () => Effect.succeed({ version: 1 as const, identity: {} }),
      upsertProject: () => Effect.die("doctor must not write config")
    })
    return Effect.gen(function*() {
      yield* doctor({ all: true, output: "json" })
      expect(JSON.parse(logged(yield* TestConsole.logLines))).toEqual({ schemaVersion: 1, repos: [] })
    }).pipe(Effect.provide(provide(Git.fake({}), empty)))
  })

  it.effect("fails a configured repo whose origin requires another identity", () => {
    const fake = Git.fake({
      [key(notes, "rev-parse --show-toplevel")]: notes,
      [key(notes, "config --get user.email")]: "jane@example.com",
      [key(notes, "remote get-url origin")]: "https://github.com/other-org/notes.git",
      [key(notes, "config --get core.hooksPath")]: hooksUnset,
      [key(notes, "config --get core.sshCommand")]: sshUnsetExisting
    })
    return Effect.gen(function*() {
      const error = yield* Effect.flip(doctor({ all: true }))
      expect(error._tag).toBe("DoctorFailed")
      const text = logged(yield* TestConsole.logLines)
      expect(text).toContain(`${notes} | jane@example.com | jane@example.com | fail`)
      expect(text).toContain(`zwt identity set external ${notes}`)
      expect(fake.calls.some(isWrite)).toBe(false)
    }).pipe(Effect.provide(provide(fake, remoteLayer)))
  })

  it.effect("includes the remote identity failure in --all json", () => {
    const fake = Git.fake({
      [key(notes, "rev-parse --show-toplevel")]: notes,
      [key(notes, "config --get user.email")]: "jane@example.com",
      [key(notes, "remote get-url origin")]: "https://github.com/other-org/notes.git",
      [key(notes, "config --get core.hooksPath")]: hooksUnset,
      [key(notes, "config --get core.sshCommand")]: sshUnsetExisting
    })
    return Effect.gen(function*() {
      yield* Effect.flip(doctor({ all: true, output: "json" }))
      const parsed = { repos: doctorRepos(logged(yield* TestConsole.logLines)) }
      expect(parsed.repos[0]?.status).toBe("fail")
      const check = parsed.repos[0]?.checks.find((item) => item.name === "remote_identity")
      expect(check?.status).toBe("fail")
      expect(check?.fix).toContain(`zwt identity set external ${notes}`)
    }).pipe(Effect.provide(provide(fake, remoteLayer)))
  })

  it.effect("stops the scan when git fails for a reason other than a missing repo", () => {
    const broken = Layer.succeed(Config, {
      load: () =>
        Effect.succeed({
          version: 1 as const,
          identity: { personal: { name: "Jane Doe", email: "jane@example.com" } },
          project: [{ path: "/home/jane/repo", identity: "personal" }, { path: "/home/jane/next", identity: "personal" }]
        }),
      upsertProject: () => Effect.die("doctor must not write config")
    })
    const fake = Git.fake({
      [key("/home/jane/repo", "rev-parse --show-toplevel")]: new GitCommandFailed({
        args: ["rev-parse", "--show-toplevel"],
        exitCode: 1,
        stderr: "boom"
      })
    })
    return Effect.gen(function*() {
      const error = yield* Effect.flip(doctor({ all: true }))
      expect(error._tag).toBe("GitCommandFailed")
      expect(logged(yield* TestConsole.logLines)).toBe("")
    }).pipe(Effect.provide(provide(fake, broken)))
  })
})

const dummyKey = "/home/jane/.ssh/id_acme_missing"
const expectedSsh = `ssh -i '${dummyKey}' -o IdentitiesOnly=yes`
const sshUnset = new GitCommandFailed({ args: ["config", "--get", "core.sshCommand"], exitCode: 1, stderr: "" })
const sshConfig = {
  version: 1 as const,
  identity: {
    work: { name: "Jane Doe", email: "jane.doe@example.com", ssh_key: dummyKey }
  },
  profile: [{ match: "/home/jane/work/acme/**", identity: "work", expect_remote: "gitlab.com:acme/" }]
} satisfies ZwtConfig
const sshLayer = Layer.succeed(Config, {
  load: () => Effect.succeed(sshConfig),
  upsertProject: () => Effect.die("doctor must not write config")
})

describe("zwt doctor sshCommand", () => {
  it.effect("passes when the effective core.sshCommand matches the identity", () => {
    const fake = Git.fake({
      ...matching,
      "config --get core.sshCommand": expectedSsh
    })
    return Effect.gen(function*() {
      yield* doctor()
      expect(logged(yield* TestConsole.logLines)).toContain(`sshCommand ok matches ${expectedSsh}`)
      expect(fake.calls.some(isWrite)).toBe(false)
    }).pipe(Effect.provide(provide(fake, sshLayer)))
  })

  it.effect("fails a mismatched core.sshCommand inside a linked worktree", () => {
    const fake = Git.fake({
      ...matching,
      "config --get core.sshCommand": "ssh -i '/other/key' -o IdentitiesOnly=yes",
      "rev-parse --path-format=absolute --git-common-dir": "/home/jane/work/acme/elsewhere/.git"
    })
    return Effect.gen(function*() {
      const error = yield* Effect.flip(doctor())
      expect(error._tag).toBe("DoctorFailed")
      const text = logged(yield* TestConsole.logLines)
      expect(text).toContain("sshCommand fail")
      expect(text).toContain("config --worktree core.sshCommand")
      expect(text).toContain("this SSH command should apply")
      expect(text.includes("this email should apply")).toBe(false)
      expect(fake.calls.some(isWrite)).toBe(false)
    }).pipe(Effect.provide(provide(fake, sshLayer)))
  })

  it.effect("fails an unset core.sshCommand inside a linked worktree", () => {
    const fake = Git.fake({
      ...matching,
      "config --get core.sshCommand": sshUnset,
      "rev-parse --path-format=absolute --git-common-dir": "/home/jane/work/acme/elsewhere/.git"
    })
    return Effect.gen(function*() {
      const error = yield* Effect.flip(doctor())
      expect(error._tag).toBe("DoctorFailed")
      expect(logged(yield* TestConsole.logLines)).toContain("sshCommand fail")
    }).pipe(Effect.provide(provide(fake, sshLayer)))
  })

  it.effect("reports ok when the identity has no ssh_key", () => {
    const fake = Git.fake({
      ...matching,
      "config --get core.sshCommand": sshUnset
    })
    return Effect.gen(function*() {
      yield* doctor()
      expect(logged(yield* TestConsole.logLines)).toContain("sshCommand ok (unset)")
    }).pipe(Effect.provide(provide(fake)))
  })

  it.effect("reports ok with the current core.sshCommand when the identity has no ssh_key", () => {
    const custom = "ssh -i '/home/jane/.ssh/id_custom' -o IdentitiesOnly=yes"
    const fake = Git.fake({
      ...matching,
      "config --get core.sshCommand": custom
    })
    return Effect.gen(function*() {
      yield* doctor()
      expect(logged(yield* TestConsole.logLines)).toContain(`sshCommand ok ${custom}`)
    }).pipe(Effect.provide(provide(fake)))
  })

  it.effect("warns, without a fix, when the main checkout has no SSH command", () => {
    const fake = Git.fake({
      ...matching,
      "config --get core.sshCommand": sshUnset,
      "rev-parse --path-format=absolute --git-common-dir": `${repo}/.git`
    })
    return Effect.gen(function*() {
      yield* doctor()
      const text = logged(yield* TestConsole.logLines)
      expect(text).toContain("sshCommand warn main checkout has no SSH command")
      expect(text).toContain(`expected ${expectedSsh}`)
      expect(text).toContain("this SSH command should apply")
      expect(text.includes("this email should apply")).toBe(false)
      expect(text).not.toContain("fix:")
      expect(fake.calls.some(isWrite)).toBe(false)
    }).pipe(Effect.provide(provide(fake, sshLayer)))
  })

  it.effect("warns when the main checkout inherits core.sshCommand from outside the repo", () => {
    const inherited = "ssh -i '/other/key' -o IdentitiesOnly=yes"
    const fake = Git.fake({
      ...matching,
      "config --get core.sshCommand": inherited,
      "config --show-origin --get core.sshCommand": `file:/home/jane/.gitconfig\t${inherited}`,
      "rev-parse --path-format=absolute --git-common-dir": `${repo}/.git`
    })
    return Effect.gen(function*() {
      yield* doctor()
      const text = logged(yield* TestConsole.logLines)
      expect(text).toContain("sshCommand warn")
      expect(text).toContain(inherited)
      expect(text).toContain("/home/jane/.gitconfig")
      expect(text).toContain("outside this repo")
      expect(text).toContain("this SSH command should apply")
      expect(text).not.toContain("fix:")
      expect(fake.calls.some(isWrite)).toBe(false)
    }).pipe(Effect.provide(provide(fake, sshLayer)))
  })

  it.effect("fails a wrong core.sshCommand set in the main checkout repo config", () => {
    const wrong = "ssh -i '/other/key' -o IdentitiesOnly=yes"
    const fake = Git.fake({
      ...matching,
      "config --get core.sshCommand": wrong,
      "config --show-origin --get core.sshCommand": `file:${repo}/.git/config\t${wrong}`,
      "rev-parse --path-format=absolute --git-common-dir": `${repo}/.git`
    })
    return Effect.gen(function*() {
      const error = yield* Effect.flip(doctor())
      expect(error._tag).toBe("DoctorFailed")
      const text = logged(yield* TestConsole.logLines)
      expect(text).toContain("sshCommand fail")
      expect(text).toContain("config --worktree core.sshCommand")
      expect(text).toContain("this SSH command should apply")
    }).pipe(Effect.provide(provide(fake, sshLayer)))
  })
})

const filesLayer = (files: Readonly<Record<string, string>>) =>
  FileSystem.layerNoop({
    readFileString: (path) => {
      const contents = files[path]
      return contents === undefined
        ? Effect.fail(PlatformError.systemError({ _tag: "NotFound", module: "FileSystem", method: "readFileString", pathOrDescriptor: path }))
        : Effect.succeed(contents)
    }
  })

const runtimeDoctor = (options: {
  readonly files: Readonly<Record<string, string>>
  readonly versions: Partial<Record<"node" | "dotnet" | "bun", string>>
  readonly output?: "text" | "json"
  readonly all?: boolean
}) => {
  const fake = Git.fake(matching)
  return Effect.gen(function*() {
    yield* doctor({ output: options.output ?? "text", all: options.all ?? false })
    return logged(yield* TestConsole.logLines)
  }).pipe(Effect.provide(provideWith(fake, configLayer, filesLayer(options.files), options.versions)))
}

describe("zwt doctor runtime versions", () => {
  it.effect("adds no runtime check when the repo pins no runtime", () =>
    Effect.gen(function*() {
      const text = yield* runtimeDoctor({ files: {}, versions: { node: "v22.1.0" } })
      expect(text).not.toContain("runtime")
      expect(text.split("\n")).toHaveLength(5)
    }))

  it.effect("reports ok when the installed node matches .nvmrc", () =>
    Effect.gen(function*() {
      const text = yield* runtimeDoctor({ files: { [repo + "/.nvmrc"]: "20\n" }, versions: { node: "v20.11.0" } })
      expect(text).toContain("runtime ok node 20.11.0 matches 20 from .nvmrc")
    }))

  it.effect("warns with expected and found when node differs from .nvmrc, and exits zero", () =>
    Effect.gen(function*() {
      const text = yield* runtimeDoctor({ files: { [repo + "/.nvmrc"]: "20.x\n" }, versions: { node: "v22.1.0" } })
      expect(text).toContain("runtime warn expected 20.x from .nvmrc, found 22.1.0")
      expect(text).not.toContain("fix:")
    }))

  it.effect("warns when the pinned runtime is not installed", () =>
    Effect.gen(function*() {
      const text = yield* runtimeDoctor({ files: { [repo + "/.nvmrc"]: "20\n" }, versions: {} })
      expect(text).toContain("runtime warn runtime node not installed (expected 20 from .nvmrc)")
    }))

  it.effect("checks .node-version, engines.node, global.json and .tool-versions", () =>
    Effect.gen(function*() {
      const text = yield* runtimeDoctor({
        files: {
          [repo + "/.node-version"]: "22\n",
          [repo + "/package.json"]: '{"engines":{"node":">=18"}}',
          [repo + "/global.json"]: '{"sdk":{"version":"8.0.100"}}',
          [repo + "/.tool-versions"]: "nodejs 22.1.0\ndotnet 8.0.100\nbun 1.0.0\n"
        },
        versions: { node: "v22.1.0", dotnet: "8.0.101", bun: "1.2.0" }
      })
      expect(text).toContain("runtime ok node 22.1.0 matches 22 from .node-version")
      expect(text).toContain("runtime ok node 22.1.0 matches >=18 from package.json")
      expect(text).toContain("runtime ok dotnet 8.0.101 matches 8.0.100 from global.json")
      expect(text).toContain("runtime ok node 22.1.0 matches 22.1.0 from .tool-versions")
      expect(text).toContain("runtime warn expected 8.0.100 from .tool-versions, found 8.0.101")
      expect(text).toContain("runtime warn expected 1.0.0 from .tool-versions, found 1.2.0")
    }))

  it.effect("skips package.json without engines.node", () =>
    Effect.gen(function*() {
      const text = yield* runtimeDoctor({ files: { [repo + "/package.json"]: '{"name":"acme"}' }, versions: {} })
      expect(text).not.toContain("runtime")
    }))

  it.effect("keeps schemaVersion 1 and marks the repo warn in json when a runtime differs", () =>
    Effect.gen(function*() {
      const text = yield* runtimeDoctor({
        files: { [repo + "/.nvmrc"]: "20\n" },
        versions: { node: "v22.1.0" },
        output: "json"
      })
      const parsed = doctorRepo(text)
      expect(parsed.schemaVersion).toBe(1)
      expect(parsed.status).toBe("warn")
      expect(parsed.checks.map((check) => check.name)).toEqual([
        "identity",
        "expect_remote",
        "remote_identity",
        "hooksPath",
        "sshCommand",
        "runtime"
      ])
      expect(parsed.checks.at(-1)).toEqual({
        name: "runtime",
        status: "warn",
        detail: "expected 20 from .nvmrc, found 22.1.0"
      })
      const decode = Schema.decodeUnknownSync(DoctorRepoSchema, { onExcessProperty: "error" })
      expect(decode(JSON.parse(text)).schemaVersion).toBe(1)
    }))
})
