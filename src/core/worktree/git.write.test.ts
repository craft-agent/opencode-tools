import { afterEach, describe, expect, test } from "bun:test"
import { chmod, mkdir, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { checkout, cleanup, git, tempDir } from "../run/git.testing"
import { addWorktree, deleteBranchAt, removeEmptyFolders, removeWorktreeByForce } from "./git"
import { clonedCheckout, isolatedCall, shaOf } from "./git.testing"

afterEach(cleanup)

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  )
}

describe("addWorktree", () => {
  test("makes the worktree on the new branch at the commit, with no upstream", async () => {
    const { clone } = await clonedCheckout()
    const path = join(await tempDir(), "repo", "topic")
    const commit = shaOf(clone, "origin/main")
    const { ctx, deadline } = await isolatedCall()
    await addWorktree(clone, { branch: "topic", path, commit }, ctx, deadline)
    expect(git(path, "branch", "--show-current").trim()).toBe("topic")
    expect(shaOf(path, "HEAD")).toBe(commit)
    expect(() => git(clone, "config", "--get", "branch.topic.remote")).toThrow()
  })

  test("reports the folders it made, outermost first", async () => {
    const directory = await checkout()
    const base = await tempDir()
    const { ctx, deadline } = await isolatedCall()
    const deep = await addWorktree(
      directory,
      { branch: "deep", path: join(base, "a", "b", "deep"), commit: shaOf(directory, "HEAD") },
      ctx,
      deadline,
    )
    expect(deep.created).toEqual([join(base, "a"), join(base, "a", "b")])
    const next = await addWorktree(
      directory,
      { branch: "next", path: join(base, "a", "b", "next"), commit: shaOf(directory, "HEAD") },
      ctx,
      deadline,
    )
    expect(next.created).toEqual([])
  })

  test("a failing hook in the repository does not fail it", async () => {
    const directory = await checkout()
    const hook = join(directory, ".git", "hooks", "post-checkout")
    await writeFile(hook, "#!/bin/sh\nexit 1\n")
    await chmod(hook, 0o755)
    const path = join(await tempDir(), "repo", "topic")
    const { ctx, deadline } = await isolatedCall()
    await addWorktree(directory, { branch: "topic", path, commit: shaOf(directory, "HEAD") }, ctx, deadline)
    expect(await exists(join(path, "file.txt"))).toBe(true)
  })

  test("a branch that exists throws with git's words and leaves the folders it made removed", async () => {
    const directory = await checkout()
    const base = await tempDir()
    const commit = shaOf(directory, "HEAD")
    const { ctx, deadline } = await isolatedCall()
    await addWorktree(directory, { branch: "topic", path: join(base, "one", "topic"), commit }, ctx, deadline)
    await expect(
      addWorktree(directory, { branch: "topic", path: join(base, "two", "three", "topic"), commit }, ctx, deadline),
    ).rejects.toMatchObject({
      code: "upstream_error",
      message: expect.stringMatching(/already exists/),
    })
    expect(await exists(join(base, "two"))).toBe(false)
    expect(await exists(join(base, "one", "topic"))).toBe(true)
  })

  test("a failure keeps a folder this call did not make", async () => {
    const directory = await checkout()
    const base = await tempDir()
    await mkdir(join(base, "kept"))
    const { ctx, deadline } = await isolatedCall()
    await expect(
      addWorktree(directory, { branch: "bad", path: join(base, "kept", "bad"), commit: "0".repeat(40) }, ctx, deadline),
    ).rejects.toMatchObject({ code: "upstream_error" })
    expect(await exists(join(base, "kept"))).toBe(true)
  })
})

describe("removeWorktreeByForce", () => {
  test("removes a worktree that holds an untracked file", async () => {
    const directory = await checkout()
    const path = join(await tempDir(), "repo", "topic")
    const { ctx, deadline } = await isolatedCall()
    await addWorktree(directory, { branch: "topic", path, commit: shaOf(directory, "HEAD") }, ctx, deadline)
    await writeFile(join(path, "untracked.txt"), "x")
    expect(await removeWorktreeByForce(directory, path, ctx, deadline)).toBe(true)
    expect(await exists(path)).toBe(false)
    expect(git(directory, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1)
  })

  test("is true for a path that is no worktree", async () => {
    const { ctx, deadline } = await isolatedCall()
    expect(await removeWorktreeByForce(await checkout(), join(await tempDir(), "none"), ctx, deadline)).toBe(true)
  })

  test("is false for the main checkout, which stays", async () => {
    const directory = await checkout()
    const { ctx, deadline } = await isolatedCall()
    expect(await removeWorktreeByForce(directory, directory, ctx, deadline)).toBe(false)
    expect(await exists(join(directory, "file.txt"))).toBe(true)
  })
})

describe("deleteBranchAt", () => {
  test("deletes a branch that still points at the commit", async () => {
    const directory = await checkout()
    git(directory, "branch", "topic")
    const { ctx, deadline } = await isolatedCall()
    expect(await deleteBranchAt(directory, "topic", shaOf(directory, "topic"), ctx, deadline)).toBe(true)
    expect(git(directory, "branch", "--list", "topic")).toBe("")
  })

  test("keeps a branch that moved", async () => {
    const directory = await checkout()
    git(directory, "branch", "topic")
    const before = shaOf(directory, "topic")
    git(directory, "commit", "--allow-empty", "-m", "second")
    git(directory, "branch", "-f", "topic", "main")
    const { ctx, deadline } = await isolatedCall()
    expect(await deleteBranchAt(directory, "topic", before, ctx, deadline)).toBe(false)
    expect(shaOf(directory, "topic")).not.toBe(before)
  })

  test("is false for a branch that is not there", async () => {
    const directory = await checkout()
    const { ctx, deadline } = await isolatedCall()
    expect(await deleteBranchAt(directory, "none", shaOf(directory, "HEAD"), ctx, deadline)).toBe(false)
  })
})

describe("removeEmptyFolders", () => {
  test("removes empty folders, the innermost first, whatever the order given", async () => {
    const base = await tempDir()
    await mkdir(join(base, "a", "b"), { recursive: true })
    await removeEmptyFolders([join(base, "a", "b"), join(base, "a")])
    expect(await exists(join(base, "a"))).toBe(false)
    await mkdir(join(base, "c", "d"), { recursive: true })
    await removeEmptyFolders([join(base, "c"), join(base, "c", "d")])
    expect(await exists(join(base, "c"))).toBe(false)
  })

  test("keeps a folder that holds anything, and the ones around it", async () => {
    const base = await tempDir()
    await mkdir(join(base, "a", "b"), { recursive: true })
    await writeFile(join(base, "a", "b", "file.txt"), "x")
    await removeEmptyFolders([join(base, "a"), join(base, "a", "b"), join(base, "missing")])
    expect(await exists(join(base, "a", "b", "file.txt"))).toBe(true)
  })
})
