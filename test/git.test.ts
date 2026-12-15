import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option } from "effect"
import { GitCommandFailed } from "../src/errors.ts"
import { DryRunLog } from "../src/services/DryRun.ts"
import { Git, parseAheadBehind, parseConfigOrigin, parseWorktreeList, parseWorktrees } from "../src/services/Git.ts"

const notFound = (args: ReadonlyArray<string>) => new GitCommandFailed({ args, exitCode: 1, stderr: "" })

describe("fake Git layer", () => {
  it.effect("maps a missing ref to BranchNotFound with a fix", () => {
    const args = ["rev-parse", "--verify", "--quiet", "develop^{commit}"]
    const fake = Git.fake({ [args.join(" ")]: notFound(args) })
    return Effect.gen(function*() {
      const error = yield* Effect.flip((yield* Git).requireBranch("develop", "/repo"))
      expect(error._tag).toBe("BranchNotFound")
      expect(error._tag === "BranchNotFound" && error.fix).toBe("git -C /repo fetch origin develop")
      expect(fake.calls).toEqual([args])
    }).pipe(Effect.provide(fake.layer))
  })

  it.effect("reads config values and treats exit 1 as unset", () => {
    const fake = Git.fake({
      "config --get user.email": "jane@example.com",
      "config --get user.signingkey": notFound(["config", "--get", "user.signingkey"])
    })
    return Effect.gen(function*() {
      const git = yield* Git
      expect(yield* git.configGet("user.email", "/repo")).toEqual(Option.some("jane@example.com"))
      expect(yield* git.configGet("user.signingkey", "/repo")).toEqual(Option.none())
    }).pipe(Effect.provide(fake.layer))
  })

  it.effect("sets worktree config without a --global argument", () => {
    const fake = Git.fake({ "config --worktree user.email ada@example.com": "" })
    return Effect.gen(function*() {
      yield* (yield* Git).configSet("user.email", "ada@example.com", "/wt", "worktree")
      expect(fake.calls).toEqual([["config", "--worktree", "user.email", "ada@example.com"]])
      expect(fake.calls.some((call) => call.includes("--global"))).toBe(false)
    }).pipe(Effect.provide(fake.layer))
  })

  it.effect("reads the origin url", () => {
    const fake = Git.fake({ "remote get-url origin": "git@gitlab.com:acme/web.git" })
    return Effect.gen(function*() {
      expect(yield* (yield* Git).originUrl("/repo")).toEqual(Option.some("git@gitlab.com:acme/web.git"))
    }).pipe(Effect.provide(fake.layer))
  })

  it.effect("treats a missing origin as an empty read", () => {
    const args = ["remote", "get-url", "origin"]
    const fake = Git.fake({ [args.join(" ")]: new GitCommandFailed({ args, exitCode: 2, stderr: "error: No such remote 'origin'" }) })
    return Effect.gen(function*() {
      expect(yield* (yield* Git).originUrl("/repo")).toEqual(Option.none())
    }).pipe(Effect.provide(fake.layer))
  })

  it.effect("answers one command differently for each cwd", () => {
    const fake = Git.fake({
      "/a\0rev-parse --show-toplevel": "/a",
      "/b\0rev-parse --show-toplevel": "/b"
    })
    return Effect.gen(function*() {
      const git = yield* Git
      expect(yield* git.repoRoot("/a")).toBe("/a")
      expect(yield* git.repoRoot("/b")).toBe("/b")
    }).pipe(Effect.provide(fake.layer))
  })

  it.effect("commitOf returns the oid and treats a missing ref as none", () => {
    const missing = ["rev-parse", "--verify", "--quiet", "refs/heads/nope^{commit}"]
    const fake = Git.fake({
      "rev-parse --verify --quiet refs/heads/main^{commit}": "abc",
      [missing.join(" ")]: notFound(missing)
    })
    return Effect.gen(function*() {
      const git = yield* Git
      expect(yield* git.commitOf("refs/heads/main", "/repo")).toEqual(Option.some("abc"))
      expect(yield* git.commitOf("refs/heads/nope", "/repo")).toEqual(Option.none())
    }).pipe(Effect.provide(fake.layer))
  })

  it.effect("reads the oldest reflog hash and treats an empty or failed reflog as none", () => {
    const missing = ["reflog", "show", "--format=%H", "feature/missing"]
    const fake = Git.fake({
      "reflog show --format=%H feature/done": "tip\ncreated\n",
      "reflog show --format=%H feature/empty": "",
      [missing.join(" ")]: new GitCommandFailed({ args: missing, exitCode: 128, stderr: "no reflog" })
    })
    return Effect.gen(function*() {
      const git = yield* Git
      expect(yield* git.oldestReflog("feature/done", "/repo")).toEqual(Option.some("created"))
      expect(yield* git.oldestReflog("feature/empty", "/repo")).toEqual(Option.none())
      expect(yield* git.oldestReflog("feature/missing", "/repo")).toEqual(Option.none())
      expect(fake.calls).toEqual([
        ["reflog", "show", "--format=%H", "feature/done"],
        ["reflog", "show", "--format=%H", "feature/empty"],
        ["reflog", "show", "--format=%H", "feature/missing"]
      ])
    }).pipe(Effect.provide(fake.layer))
  })

  it.effect("isAncestor is false when git exits 1", () => {
    const args = ["merge-base", "--is-ancestor", "child", "parent"]
    const fake = Git.fake({ [args.join(" ")]: notFound(args) })
    return Effect.gen(function*() {
      expect(yield* (yield* Git).isAncestor("child", "parent", "/repo")).toBe(false)
    }).pipe(Effect.provide(fake.layer))
  })

  it.effect("fast-forwards with a local fetch and no force flag", () => {
    const spec = "refs/remotes/origin/main:refs/heads/main"
    const fake = Git.fake({ [`fetch --quiet . ${spec}`]: "" })
    return Effect.gen(function*() {
      yield* (yield* Git).fastForwardBranch("main", "refs/remotes/origin/main", "/repo")
      expect(fake.calls).toEqual([["fetch", "--quiet", ".", spec]])
      expect(fake.calls.some((call) => call.some((arg) => arg.startsWith("+") || arg === "--force"))).toBe(false)
    }).pipe(Effect.provide(fake.layer))
  })

  it("parses every worktree, and still finds one branch", () => {
    const porcelain = [
      "worktree /repo",
      "HEAD aaa",
      "branch refs/heads/main",
      "",
      "worktree /wt",
      "HEAD bbb",
      "branch refs/heads/feature/login",
      "locked",
      "",
      "worktree /det",
      "HEAD ccc",
      "detached",
      "",
      "worktree /bare.git",
      "HEAD ddd",
      "bare"
    ].join("\n")
    expect(parseWorktrees(porcelain)).toEqual([
      { path: "/repo", head: { _tag: "Branch", name: "main" }, locked: false, prunable: false },
      { path: "/wt", head: { _tag: "Branch", name: "feature/login" }, locked: true, prunable: false },
      { path: "/det", head: { _tag: "Detached" }, locked: false, prunable: false },
      { path: "/bare.git", head: { _tag: "Bare" }, locked: false, prunable: false }
    ])
    expect(parseWorktreeList(porcelain, "feature/login")).toEqual(Option.some("/wt"))
    expect(parseWorktreeList(porcelain, "missing")).toEqual(Option.none())
    expect(parseWorktrees("")).toEqual([])
  })

  it("parses ahead/behind counts", () => {
    expect(parseAheadBehind("1\t2")).toEqual(Option.some({ behind: 1, ahead: 2 }))
    expect(parseAheadBehind("0 0\n")).toEqual(Option.some({ behind: 0, ahead: 0 }))
    expect(parseAheadBehind("nope")).toEqual(Option.none())
    expect(parseAheadBehind("-1\t2")).toEqual(Option.none())
  })

  it("parses git config --show-origin", () => {
    expect(parseConfigOrigin("file:/repo/.git/worktrees/login/config.worktree\tada@example.com\n")).toEqual(
      Option.some({ file: "/repo/.git/worktrees/login/config.worktree", value: "ada@example.com" })
    )
  })
})

describe("worktree porcelain", () => {
  it("parses branch, detached, locked and prunable worktrees", () => {
    const porcelain = [
      "worktree /repo",
      "HEAD abc",
      "branch refs/heads/main",
      "",
      "worktree /wt",
      "HEAD def",
      "branch refs/heads/feature/login",
      "locked held for review",
      "",
      "worktree /det",
      "HEAD eee",
      "detached",
      "",
      "worktree /gone",
      "HEAD fff",
      "branch refs/heads/old",
      "prunable gitdir file points to non-existent location",
      "",
      "worktree /bare",
      "HEAD ggg",
      "bare"
    ].join("\n")
    expect(parseWorktrees(porcelain)).toEqual([
      { path: "/repo", head: { _tag: "Branch", name: "main" }, locked: false, prunable: false },
      { path: "/wt", head: { _tag: "Branch", name: "feature/login" }, locked: true, prunable: false },
      { path: "/det", head: { _tag: "Detached" }, locked: false, prunable: false },
      { path: "/gone", head: { _tag: "Branch", name: "old" }, locked: false, prunable: true },
      { path: "/bare", head: { _tag: "Bare" }, locked: false, prunable: false }
    ])
    expect(parseWorktreeList(porcelain, "feature/login")).toEqual(Option.some("/wt"))
    expect(parseWorktreeList(porcelain, "missing")).toEqual(Option.none())
    expect(parseWorktrees("")).toEqual([])
  })

  it.effect("treats a bare checkout as clean", () => {
    const args = ["--no-optional-locks", "status", "--porcelain=v1", "-z"]
    const fake = Git.fake({
      [args.join(" ")]: new GitCommandFailed({
        args,
        exitCode: 128,
        stderr: "fatal: this operation must be run in a work tree"
      })
    })
    return Effect.gen(function*() {
      expect(yield* (yield* Git).statusPorcelain("/bare")).toBe("")
    }).pipe(Effect.provide(fake.layer))
  })

  it.effect("treats merge-base exit 1 as not an ancestor", () => {
    const merged = ["merge-base", "--is-ancestor", "feature/done", "develop"]
    const open = ["merge-base", "--is-ancestor", "feature/wip", "develop"]
    const fake = Git.fake({
      [merged.join(" ")]: "",
      [open.join(" ")]: new GitCommandFailed({ args: open, exitCode: 1, stderr: "" })
    })
    return Effect.gen(function*() {
      const git = yield* Git
      expect(yield* git.isAncestor("feature/done", "develop", "/repo")).toBe(true)
      expect(yield* git.isAncestor("feature/wip", "develop", "/repo")).toBe(false)
    }).pipe(Effect.provide(fake.layer))
  })
})

describe("dry-run git config", () => {
  it.effect("remembers a worktree email so the later read matches the planned write", () =>
    Effect.gen(function*() {
      const git = yield* Git
      yield* git.configSet("user.email", "ada@example.com", "/wt", "worktree")
      expect(yield* git.configGet("user.email", "/wt")).toEqual(Option.some("ada@example.com"))
      expect(yield* git.configShowOrigin("user.email", "/wt")).toEqual(
        Option.some({ file: "/wt/.git/config.worktree", value: "ada@example.com" })
      )
      const planned = yield* (yield* DryRunLog).planned
      expect(planned.map((write) => write.description).join("\n")).toContain("config --worktree user.email ada@example.com")
      expect(planned.some((write) => write.description.includes("--global"))).toBe(false)
    }).pipe(Effect.provide(Layer.mergeAll(Git.dryRun, DryRunLog.layer).pipe(Layer.provideMerge(DryRunLog.layer)))))

  it.effect("records worktree removal and a merged-base branch delete", () =>
    Effect.gen(function*() {
      const git = yield* Git
      yield* git.removeWorktree("/repo", "/wt", true)
      yield* git.deleteLocalBranch("feature/done", "/repo", "merged-base")
      yield* git.deleteLocalBranch("feature/landed", "/repo", "merged-head")
      expect((yield* (yield* DryRunLog).planned).map((write) => write.description)).toEqual([
        "git -C /repo worktree remove --force /wt",
        "git -C /repo branch -D feature/done",
        "git -C /repo branch -d feature/landed"
      ])
    }).pipe(Effect.provide(Layer.mergeAll(Git.dryRun, DryRunLog.layer).pipe(Layer.provideMerge(DryRunLog.layer)))))

  it.effect("does not record a reflog read", () => {
    const repo = mkdtempSync(join(tmpdir(), "zwt-reflog-read-"))
    const env = {
      ...process.env,
      HOME: repo,
      GIT_CONFIG_GLOBAL: join(repo, "gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1"
    }
    execFileSync("git", ["init", "-q", "-b", "main", repo], { env })
    execFileSync("git", ["-C", repo, "-c", "user.email=jane@example.com", "-c", "user.name=Jane Doe", "commit", "-q", "--allow-empty", "-m", "init"], { env })
    execFileSync("git", ["-C", repo, "branch", "feature/fresh"], { env })
    const tip = execFileSync("git", ["-C", repo, "rev-parse", "feature/fresh"], { env, encoding: "utf8" }).trim()
    return Effect.gen(function*() {
      const git = yield* Git
      expect(yield* git.oldestReflog("feature/fresh", repo)).toEqual(Option.some(tip))
      expect(yield* git.oldestReflog("feature/missing", repo)).toEqual(Option.none())
      expect(yield* (yield* DryRunLog).planned).toEqual([])
    }).pipe(
      Effect.provide(Layer.mergeAll(Git.dryRun, DryRunLog.layer).pipe(Layer.provideMerge(DryRunLog.layer))),
      Effect.ensuring(Effect.sync(() => rmSync(repo, { recursive: true, force: true })))
    )
  })

  it.effect("does not record an origin read", () => {
    const repo = mkdtempSync(join(tmpdir(), "zwt-origin-read-"))
    execFileSync("git", ["init", "-q", repo])
    execFileSync("git", ["-C", repo, "remote", "add", "origin", "https://example.com/acme/app.git"])
    return Effect.gen(function*() {
      yield* (yield* Git).originUrl(repo)
      expect(yield* (yield* DryRunLog).planned).toEqual([])
    }).pipe(
      Effect.provide(Layer.mergeAll(Git.dryRun, DryRunLog.layer).pipe(Layer.provideMerge(DryRunLog.layer))),
      Effect.ensuring(Effect.sync(() => rmSync(repo, { recursive: true, force: true })))
    )
  })
})
