import { afterEach, describe, expect, test } from "bun:test"
import { join } from "node:path"
import { checkout, cleanup, git, tempDir } from "../run/git.testing"
import { shown } from "../text"
import { branchExists, checkBranchName, commitOf, mainCheckout, originUrl } from "./git"
import { clonedCheckout, isolatedCall, shaOf } from "./git.testing"

afterEach(cleanup)

describe("mainCheckout", () => {
  test("is the checkout itself", async () => {
    const directory = await checkout()
    const { ctx, deadline } = await isolatedCall()
    expect(await mainCheckout(directory, ctx, deadline)).toBe(directory)
  })

  test("is the main checkout from a linked worktree", async () => {
    const directory = await checkout()
    const linked = join(await tempDir(), "linked")
    git(directory, "worktree", "add", "-b", "topic", linked)
    const { ctx, deadline } = await isolatedCall()
    expect(await mainCheckout(linked, ctx, deadline)).toBe(directory)
  })

  test("a directory that is no repository is upstream_error", async () => {
    const { ctx, deadline } = await isolatedCall()
    await expect(mainCheckout(await tempDir(), ctx, deadline)).rejects.toMatchObject({ code: "upstream_error" })
  })
})

describe("originUrl", () => {
  test("is the URL of origin", async () => {
    const { origin, clone } = await clonedCheckout()
    const { ctx, deadline } = await isolatedCall()
    expect(await originUrl(clone, ctx, deadline)).toBe(origin)
  })

  test("is undefined with no origin", async () => {
    const { ctx, deadline } = await isolatedCall()
    expect(await originUrl(await checkout(), ctx, deadline)).toBeUndefined()
  })
})

describe("checkBranchName", () => {
  test.each([["topic"], ["feature/add-it"], ["v1.2"]])("takes %p", async (branch) => {
    const { ctx, deadline } = await isolatedCall()
    await expect(checkBranchName(await checkout(), branch, ctx, deadline)).resolves.toBeUndefined()
  })

  test.each([["-x"], ["--help"], [""], ["a b"], ["a..b"], ["x.lock"], ["a~1"], ["@{-1}"], ["HEAD"], ["a\nb"]])(
    "refuses %p, naming it",
    async (branch) => {
      const { ctx, deadline } = await isolatedCall()
      await expect(checkBranchName(await checkout(), branch, ctx, deadline)).rejects.toMatchObject({
        code: "invalid_argument",
        details: { reason: "branch" },
        message: expect.stringContaining(shown(branch)),
      })
    },
  )
})

describe("branchExists", () => {
  test.each([
    ["main", true],
    ["mai", false],
    ["topic", false],
  ])("%p is %p", async (branch, expected) => {
    const { ctx, deadline } = await isolatedCall()
    expect(await branchExists(await checkout(), branch, ctx, deadline)).toBe(expected)
  })

  test("a remote-tracking branch is no local one", async () => {
    const { clone } = await clonedCheckout()
    const { ctx, deadline } = await isolatedCall()
    expect(await branchExists(clone, "origin/main", ctx, deadline)).toBe(false)
  })
})

describe("commitOf", () => {
  test("is the full id of what a ref resolves to", async () => {
    const directory = await checkout()
    git(directory, "tag", "-a", "-m", "release", "v1")
    const { ctx, deadline } = await isolatedCall()
    const sha = shaOf(directory, "HEAD")
    expect(sha).toMatch(/^[0-9a-f]{40}$/)
    for (const ref of ["HEAD", "main", "v1", sha, sha.slice(0, 8)]) {
      expect(await commitOf(directory, ref, ctx, deadline)).toBe(sha)
    }
  })

  test.each([["nope"], [""], ["-x"], ["--all"], ["HEAD:file.txt"]])("is undefined for %p", async (ref) => {
    const { ctx, deadline } = await isolatedCall()
    expect(await commitOf(await checkout(), ref, ctx, deadline)).toBeUndefined()
  })
})
