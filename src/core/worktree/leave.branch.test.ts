import { afterEach, describe, expect, test } from "bun:test"
import { rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { startDeadline } from "../deadline"
import { checkout, cleanup, git, isolatedRuntime, tempDir } from "../run/git.testing"
import { addWorktree } from "./git"
import { MIN_FETCH_MS } from "./git.remote"
import { clonedCheckout, isolatedCall, shaOf } from "./git.testing"
import { LEAVE_RESERVE_MS, settleBranch } from "./leave.branch"

/** What the real clock may take before the fetch is decided on: the git commands that come first, on a busy machine. */
const CLOCK_MARGIN_MS = 20_000

afterEach(cleanup)

const BRANCH = "topic"

/** A clone of a checkout on `main` with the branch `topic` that has `commits` commits of its own and is not checked out. */
async function cloneWithTopic(commits: number) {
  const { origin, clone } = await clonedCheckout()
  git(clone, "checkout", "-b", BRANCH)
  for (let index = 0; index < commits; index += 1) {
    await writeFile(join(clone, `topic-${index}.txt`), "x")
    git(clone, "add", ".")
    git(clone, "commit", "-m", `topic ${index}`)
  }
  git(clone, "checkout", "main")
  return { origin, clone, tip: shaOf(clone, BRANCH), ...(await isolatedCall()) }
}

/** Brings the commits of `topic` into the default branch of `origin` as they are, by a fast-forward. */
function land(origin: string, clone: string): void {
  git(origin, "fetch", clone, BRANCH)
  git(origin, "merge", "--ff-only", "FETCH_HEAD")
}

const isThere = (clone: string) => git(clone, "branch", "--list", BRANCH).trim() !== ""

describe("a branch that has landed", () => {
  test("is deleted, with the default branch it landed in, after a fetch that brought the landing", async () => {
    const { origin, clone, tip, ctx, deadline } = await cloneWithTopic(1)
    land(origin, clone)
    expect(await settleBranch(clone, BRANCH, tip, ctx, deadline)).toEqual({
      deleted: true,
      landed_in: "origin/main",
      kept_because: null,
      fetched: true,
      warnings: [],
    })
    expect(isThere(clone)).toBe(false)
  })

  test("is deleted when it is at the commit of the default branch with none of its own", async () => {
    const { clone, tip, ctx, deadline } = await cloneWithTopic(0)
    expect((await settleBranch(clone, BRANCH, tip, ctx, deadline)).deleted).toBe(true)
  })

  test("is deleted on the proof of the last fetch, with a warning, when origin cannot be reached", async () => {
    const { origin, clone, tip, ctx, deadline } = await cloneWithTopic(1)
    land(origin, clone)
    git(clone, "fetch", "origin")
    await rm(origin, { recursive: true })
    const settled = await settleBranch(clone, BRANCH, tip, ctx, deadline)
    expect(settled).toMatchObject({ deleted: true, landed_in: "origin/main", fetched: false })
    expect(settled.warnings).toEqual([
      "Origin was not fetched, so the proof that the branch landed uses the last fetch.",
    ])
  })

  test("is kept as not_landed when its commits were merged as another commit, which is what squashing does", async () => {
    const { origin, clone, tip, ctx, deadline } = await cloneWithTopic(1)
    git(origin, "fetch", clone, BRANCH)
    git(origin, "merge", "--squash", "FETCH_HEAD")
    git(origin, "commit", "-m", "squashed")
    expect(await settleBranch(clone, BRANCH, tip, ctx, deadline)).toEqual({
      deleted: false,
      landed_in: null,
      kept_because: "not_landed",
      fetched: true,
      warnings: [],
    })
    expect(isThere(clone)).toBe(true)
  })

  test("is kept as moved when the branch has moved on from the tip that was proven", async () => {
    const { clone, tip, ctx, deadline } = await cloneWithTopic(0)
    git(clone, "checkout", BRANCH)
    git(clone, "commit", "--allow-empty", "-m", "later")
    git(clone, "checkout", "main")
    const settled = await settleBranch(clone, BRANCH, tip, ctx, deadline)
    expect([settled.deleted, settled.kept_because]).toEqual([false, "moved"])
    expect(shaOf(clone, BRANCH)).not.toBe(tip)
  })

  test("is kept as delete_failed when git cannot delete it, as for a branch that is not there", async () => {
    const { clone, tip, ctx, deadline } = await cloneWithTopic(0)
    const settled = await settleBranch(clone, "ghost", tip, ctx, deadline)
    expect([settled.deleted, settled.kept_because]).toEqual([false, "delete_failed"])
  })
})

describe("a branch that is kept", () => {
  test("is kept as not_landed when it has commits of its own, and origin is fetched", async () => {
    const { clone, tip, ctx, deadline } = await cloneWithTopic(1)
    expect(await settleBranch(clone, BRANCH, tip, ctx, deadline)).toMatchObject({
      deleted: false,
      kept_because: "not_landed",
      fetched: true,
    })
    expect(isThere(clone)).toBe(true)
  })

  test("is kept as detached when the worktree had no branch, and nothing is fetched", async () => {
    const { clone, ctx, deadline } = await cloneWithTopic(0)
    expect(await settleBranch(clone, null, undefined, ctx, deadline)).toEqual({
      deleted: false,
      landed_in: null,
      kept_because: "detached",
      fetched: null,
      warnings: [],
    })
  })

  test("is kept as default_branch when it is origin's default branch", async () => {
    const { clone, ctx, deadline } = await cloneWithTopic(0)
    git(clone, "checkout", "--detach")
    const settled = await settleBranch(clone, "main", shaOf(clone, "main"), ctx, deadline)
    expect([settled.deleted, settled.kept_because, settled.fetched]).toEqual([false, "default_branch", true])
    expect(isThere(clone)).toBe(true)
  })

  test("is kept as checked_out when the main checkout is on it", async () => {
    const { clone, ctx, deadline } = await cloneWithTopic(0)
    const settled = await settleBranch(clone, "main", shaOf(clone, "main"), ctx, deadline)
    expect([settled.kept_because, settled.fetched]).toEqual(["checked_out", null])
  })

  test("is kept as checked_out when another worktree is on it", async () => {
    const { clone, tip, ctx, deadline } = await cloneWithTopic(0)
    const path = join(await tempDir(), "other")
    git(clone, "worktree", "add", path, BRANCH)
    expect((await settleBranch(clone, BRANCH, tip, ctx, deadline)).kept_because).toBe("checked_out")
    expect(isThere(clone)).toBe(true)
  })

  test("is not held by a worktree whose folder is gone, which git would prune", async () => {
    const { clone, tip, ctx, deadline } = await cloneWithTopic(0)
    const path = join(await tempDir(), "gone")
    await addWorktree(clone, { branch: "other", path, commit: tip }, ctx, deadline)
    git(path, "checkout", BRANCH)
    await rm(path, { recursive: true })
    expect((await settleBranch(clone, BRANCH, tip, ctx, deadline)).deleted).toBe(true)
  })

  test("is kept as not_landed, with a warning, when there is no origin, and nothing is fetched", async () => {
    const directory = await checkout()
    git(directory, "branch", BRANCH)
    const { ctx, deadline } = await isolatedCall()
    const settled = await settleBranch(directory, BRANCH, shaOf(directory, BRANCH), ctx, deadline)
    expect(settled).toMatchObject({ deleted: false, kept_because: "not_landed", fetched: null })
    expect(settled.warnings).toEqual([
      "The repository has no remote named origin to prove that the branch landed against.",
    ])
    expect(isThere(directory)).toBe(true)
  })

  test("is kept as not_landed, with a warning, when origin's default branch cannot be told", async () => {
    const { clone, tip, ctx, deadline } = await cloneWithTopic(0)
    git(clone, "remote", "set-url", "origin", "/nonexistent/remote")
    git(clone, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD")
    const settled = await settleBranch(clone, BRANCH, tip, ctx, deadline)
    expect(settled).toMatchObject({ deleted: false, kept_because: "not_landed", fetched: false })
    expect(settled.warnings).toHaveLength(2)
    expect(settled.warnings[1]).toContain("default branch of origin cannot be told")
  })

  test("is kept as delete_failed, with the failure in a warning, when git cannot read the repository", async () => {
    const { ctx, deadline } = await isolatedCall()
    const settled = await settleBranch(await tempDir(), BRANCH, "0".repeat(40), ctx, deadline)
    expect([settled.deleted, settled.kept_because, settled.fetched]).toEqual([false, "delete_failed", null])
    expect(settled.warnings).toEqual([
      expect.stringContaining("The branch could not be settled, and is kept: git could not read"),
    ])
  })
})

describe("the fetch of origin", () => {
  test("is skipped, with a warning, when the call's time leaves less than the reserve and the least a fetch is worth", async () => {
    const { clone, tip, ctx } = await cloneWithTopic(0)
    const runtime = await isolatedRuntime()
    const seconds = (LEAVE_RESERVE_MS + MIN_FETCH_MS - 1000) / 1000
    const deadline = startDeadline({ runtime, options: { wait_seconds: seconds } })
    const settled = await settleBranch(clone, BRANCH, tip, { ...ctx, runtime }, deadline)
    expect(settled).toMatchObject({ fetched: false, deleted: true })
    expect(settled.warnings).toHaveLength(1)
  })

  test("is made when the call's time leaves the reserve and the least a fetch is worth", async () => {
    const { clone, tip, ctx } = await cloneWithTopic(0)
    const runtime = await isolatedRuntime()
    const seconds = (LEAVE_RESERVE_MS + MIN_FETCH_MS + CLOCK_MARGIN_MS) / 1000
    const deadline = startDeadline({ runtime, options: { wait_seconds: seconds } })
    expect((await settleBranch(clone, BRANCH, tip, { ...ctx, runtime }, deadline)).fetched).toBe(true)
  })
})
