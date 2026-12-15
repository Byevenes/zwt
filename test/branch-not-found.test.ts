import { describe, expect, it } from "vitest"
import { BranchNotFound } from "../src/errors.ts"

const repo = "/work/acme/app-backend"

describe("BranchNotFound names the base zwt used and the real one", () => {
  it("says no base_branch was set and points at origin/HEAD when it differs", () => {
    const error = new BranchNotFound({ branch: "main", repo, source: "default", originDefault: "develop" })
    expect(error.message).toBe(`branch "main" does not exist in ${repo} (no base_branch is set for this repo, so zwt assumed main)`)
    expect(error.fix).toContain('set base_branch = "develop"')
    expect(error.fix).toContain("origin/HEAD is develop")
    expect(error.fix).not.toContain("fetch origin main")
  })

  it("names where a configured base came from", () => {
    expect(new BranchNotFound({ branch: "dev", repo, source: "profile" }).message).toContain("base_branch of the matching [[profile]]")
    expect(new BranchNotFound({ branch: "dev", repo, source: "project" }).message).toContain("base_branch of the [[project]] for this repo")
    expect(new BranchNotFound({ branch: "dev", repo, source: "flag", originDefault: "develop" }).fix).toBe(
      "pass --base develop (origin/HEAD is develop)"
    )
  })

  it("keeps the fetch advice when origin/HEAD agrees or is unknown", () => {
    expect(new BranchNotFound({ branch: "develop", repo, source: "profile", originDefault: "develop" }).fix).toBe(
      `git -C ${repo} fetch origin develop`
    )
    expect(new BranchNotFound({ branch: "main", repo, source: "default" }).fix).toContain(`git -C ${repo} fetch origin main; if this repo uses another base`)
    expect(new BranchNotFound({ branch: "develop", repo }).fix).toBe(`git -C ${repo} fetch origin develop`)
  })
})
