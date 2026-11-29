import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { checkout, cleanup, git, tempDir } from "../run/git.testing"
import { addWorktree, isGone } from "./git"
import { changedFiles, isAncestor, removeWorktree, unheldCommits, worktreeEntries } from "./git.leave"
import { isolatedCall, shaOf } from "./git.testing"

afterEach(cleanup)

/** A checkout on `main` with a worktree of the new branch `topic` made by `addWorktree`. */
async function withWorktree() {
  const directory = await checkout()
  const path = join(await tempDir(), "repo", "topic")
  const call = await isolatedCall()
  await addWorktree(directory, { branch: "topic", path, commit: shaOf(directory, "HEAD") }, call.ctx, call.deadline)
  return { directory, path, ...call }
}

describe("worktreeEntries", () => {
  test("lists the main checkout first and then each worktree with its branch", async () => {
    const { directory, path, ctx, deadline } = await withWorktree()
    expect(await worktreeEntries(path, ctx, deadline)).toEqual([
      { path: directory, branch: "main", locked: false, prunable: false },
      { path, branch: "topic", locked: false, prunable: false },
    ])
  })

  test("says a worktree is locked, with or without a reason, and that one on a detached HEAD has no branch", async () => {
    const { directory, path, ctx, deadline } = await withWorktree()
    const detached = join(await tempDir(), "detached")
    git(directory, "worktree", "add", "--detach", detached)
    git(directory, "worktree", "lock", path)
    git(directory, "worktree", "lock", "--reason", "on a stick", detached)
    const entries = await worktreeEntries(directory, ctx, deadline)
    expect(entries.find((entry) => entry.path === directory)?.locked).toBe(false)
    expect(entries.find((entry) => entry.path === path)).toMatchObject({ branch: "topic", locked: true })
    expect(entries.find((entry) => entry.path === detached)).toMatchObject({ branch: null, locked: true })
  })

  test("says a worktree whose folder is gone is prunable", async () => {
    const { directory, path, ctx, deadline } = await withWorktree()
    await rm(path, { recursive: true })
    expect((await worktreeEntries(directory, ctx, deadline)).map(({ prunable }) => prunable)).toEqual([false, true])
  })
})

describe("changedFiles", () => {
  test("is empty for a clean worktree, an ignored file not counted", async () => {
    const { path, ctx, deadline } = await withWorktree()
    await writeFile(join(path, ".gitignore"), "ignored.txt\n")
    git(path, "add", ".gitignore")
    git(path, "commit", "-m", "ignore")
    await writeFile(join(path, "ignored.txt"), "x")
    expect(await changedFiles(path, ctx, deadline)).toEqual([])
  })

  test("lists a modified, a staged and an untracked file, and every file of an untracked folder", async () => {
    const { path, ctx, deadline } = await withWorktree()
    await writeFile(join(path, "file.txt"), "changed")
    await writeFile(join(path, "staged.txt"), "x")
    git(path, "add", "staged.txt")
    await mkdir(join(path, "folder"))
    await writeFile(join(path, "folder", "a.txt"), "x")
    await writeFile(join(path, "folder", "b.txt"), "x")
    expect((await changedFiles(path, ctx, deadline)).sort()).toEqual([
      "file.txt",
      "folder/a.txt",
      "folder/b.txt",
      "staged.txt",
    ])
  })

  test("lists a renamed file once, by its new name", async () => {
    const { path, ctx, deadline } = await withWorktree()
    git(path, "mv", "file.txt", "renamed.txt")
    expect(await changedFiles(path, ctx, deadline)).toEqual(["renamed.txt"])
  })

  test("keeps a name with a space and a newline as it is", async () => {
    const { path, ctx, deadline } = await withWorktree()
    await writeFile(join(path, "two words\nand a line.txt"), "x")
    expect(await changedFiles(path, ctx, deadline)).toEqual(["two words\nand a line.txt"])
  })

  test("fails as upstream_error where git cannot read a status", async () => {
    const { ctx, deadline } = await isolatedCall()
    await expect(changedFiles(await tempDir(), ctx, deadline)).rejects.toMatchObject({ code: "upstream_error" })
  })
})

describe("unheldCommits", () => {
  test("is zero for a branch's own commits, and for a detached HEAD at one", async () => {
    const { path, ctx, deadline } = await withWorktree()
    expect(await unheldCommits(path, ctx, deadline)).toBe(0)
    git(path, "commit", "--allow-empty", "-m", "on the branch")
    expect(await unheldCommits(path, ctx, deadline)).toBe(0)
    git(path, "checkout", "--detach")
    expect(await unheldCommits(path, ctx, deadline)).toBe(0)
  })

  test("counts the commits of a detached HEAD that no branch holds", async () => {
    const { path, ctx, deadline } = await withWorktree()
    git(path, "checkout", "--detach")
    git(path, "commit", "--allow-empty", "-m", "one")
    git(path, "commit", "--allow-empty", "-m", "two")
    expect(await unheldCommits(path, ctx, deadline)).toBe(2)
  })

  test("does not count a commit a tag or a remote-tracking ref holds", async () => {
    const { directory, path, ctx, deadline } = await withWorktree()
    git(path, "checkout", "--detach")
    git(path, "commit", "--allow-empty", "-m", "tagged")
    git(directory, "tag", "kept", shaOf(path, "HEAD"))
    git(path, "commit", "--allow-empty", "-m", "remote")
    git(directory, "update-ref", "refs/remotes/origin/side", shaOf(path, "HEAD"))
    expect(await unheldCommits(path, ctx, deadline)).toBe(0)
  })
})

describe("isAncestor", () => {
  test("is true for a commit in the history, and for the commit itself", async () => {
    const directory = await checkout()
    const first = shaOf(directory, "HEAD")
    git(directory, "commit", "--allow-empty", "-m", "second")
    const { ctx, deadline } = await isolatedCall()
    expect(await isAncestor(directory, first, shaOf(directory, "HEAD"), ctx, deadline)).toBe(true)
    expect(await isAncestor(directory, first, first, ctx, deadline)).toBe(true)
  })

  test("is false for a commit that is not in the history", async () => {
    const directory = await checkout()
    const first = shaOf(directory, "HEAD")
    git(directory, "commit", "--allow-empty", "-m", "second")
    const { ctx, deadline } = await isolatedCall()
    expect(await isAncestor(directory, shaOf(directory, "HEAD"), first, ctx, deadline)).toBe(false)
  })

  test("fails as upstream_error for a commit that does not exist", async () => {
    const directory = await checkout()
    const { ctx, deadline } = await isolatedCall()
    await expect(isAncestor(directory, "0".repeat(40), shaOf(directory, "HEAD"), ctx, deadline)).rejects.toMatchObject({
      code: "upstream_error",
    })
  })
})

describe("removeWorktree", () => {
  test("removes a clean worktree with the ignored files in it", async () => {
    const { directory, path, ctx, deadline } = await withWorktree()
    await writeFile(join(path, ".gitignore"), "ignored.txt\n")
    git(path, "add", ".gitignore")
    git(path, "commit", "-m", "ignore")
    await writeFile(join(path, "ignored.txt"), "x")
    expect(await removeWorktree(directory, path, ctx, deadline)).toEqual({ removed: true })
    expect(await isGone(path)).toBe(true)
    expect(git(directory, "branch", "--list", "topic")).toContain("topic")
  })

  test("refuses a worktree with an untracked file, in git's own words, and leaves it", async () => {
    const { directory, path, ctx, deadline } = await withWorktree()
    await writeFile(join(path, "untracked.txt"), "x")
    const removal = await removeWorktree(directory, path, ctx, deadline)
    expect(removal).toEqual({ removed: false, reason: expect.stringMatching(/untracked files/) })
    expect(await isGone(path)).toBe(false)
  })

  test("refuses a locked worktree, and the main checkout", async () => {
    const { directory, path, ctx, deadline } = await withWorktree()
    git(directory, "worktree", "lock", path)
    expect((await removeWorktree(directory, path, ctx, deadline)).removed).toBe(false)
    expect((await removeWorktree(directory, directory, ctx, deadline)).removed).toBe(false)
    expect(await isGone(path)).toBe(false)
    expect(await isGone(directory)).toBe(false)
  })
})

describe("isGone", () => {
  test("is true for a path with nothing at it, and false for one that has", async () => {
    const base = await tempDir()
    expect(await isGone(join(base, "none"))).toBe(true)
    expect(await isGone(base)).toBe(false)
  })
})
