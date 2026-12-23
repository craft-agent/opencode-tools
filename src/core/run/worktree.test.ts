import { afterEach, describe, expect, test } from "bun:test"
import { cp, mkdir, symlink, writeFile } from "node:fs/promises"
import { join, relative } from "node:path"
import { callOf, checkout, cleanup, git, runtimeWith, tempDir } from "./git.testing"
import { isLinkedWorktree, readWorktree, refuseProtected } from "./worktree"

afterEach(cleanup)

const worktreeOf = (directory: string) => ({ directory, repository: join(directory, ".git"), branch: "main" })

const read = (directory: string, runtime = runtimeWith()) => {
  const { ctx, deadline } = callOf(runtime)
  return readWorktree(directory, ctx, deadline)
}

describe("readWorktree", () => {
  test("reads a checkout", async () => {
    const directory = await checkout()
    expect(await read(directory)).toEqual(worktreeOf(directory))
  })

  test("reads a linked worktree, which shares the checkout's repository", async () => {
    const main = await checkout()
    const linked = join(await tempDir(), "linked")
    git(main, "worktree", "add", "-b", "side", linked)
    const worktree = await read(linked)
    expect(worktree.branch).toBe("side")
    expect(worktree.directory).toBe(linked)
    expect(worktree.repository).toBe((await read(main)).repository)
  })

  test("a detached HEAD has no branch", async () => {
    const directory = await checkout()
    git(directory, "checkout", "--detach")
    expect((await read(directory)).branch).toBeNull()
  })

  test("refuses a subdirectory, naming the top level", async () => {
    const directory = await checkout()
    const sub = join(directory, "sub")
    await mkdir(sub)
    await expect(read(sub)).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining(`the top level is "${directory}"`),
    })
  })

  test("refuses a directory outside any repository", async () => {
    const directory = await tempDir()
    await expect(read(directory)).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("is not in a Git worktree"),
    })
  })

  test("refuses a directory that does not exist, and a file", async () => {
    const directory = await tempDir()
    await expect(read(join(directory, "missing"))).rejects.toMatchObject({
      code: "not_found",
      message: expect.stringContaining("does not exist"),
    })
    const file = join(directory, "file")
    await writeFile(file, "x")
    await expect(read(file)).rejects.toMatchObject({
      code: "not_found",
      message: expect.stringContaining("is not a directory"),
    })
  })

  test("accepts a path through a symlink, and returns real paths", async () => {
    const directory = await checkout()
    const link = join(await tempDir(), "link")
    await symlink(directory, link)
    expect(await read(link)).toEqual(worktreeOf(directory))
  })

  test("refuses a bare repository", async () => {
    const directory = await tempDir()
    git(directory, "init", "--bare", "-b", "main")
    await expect(read(directory)).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("is not in a Git worktree"),
    })
  })

  test("says when git is missing", async () => {
    const directory = await checkout()
    const empty = await tempDir()
    await expect(read(directory, runtimeWith({ PATH: empty }))).rejects.toMatchObject({
      code: "upstream_error",
      message: expect.stringContaining("git is not installed"),
    })
  })
})

describe("isLinkedWorktree", () => {
  const linked = (directory: string) => {
    const { ctx, deadline } = callOf()
    return isLinkedWorktree(directory, ctx, deadline)
  }

  test("is true for a linked worktree, on a branch, detached or through a symlink", async () => {
    const main = await checkout()
    const worktree = join(await tempDir(), "linked")
    git(main, "worktree", "add", "-b", "side", worktree)
    expect(await linked(worktree)).toBe(true)
    const link = join(await tempDir(), "link")
    await symlink(worktree, link)
    expect(await linked(link)).toBe(true)
    git(worktree, "checkout", "--detach")
    expect(await linked(worktree)).toBe(true)
  })

  test("is false for a main checkout, a clone, a submodule and a directory outside any repository", async () => {
    const main = await checkout()
    const outside = await tempDir()
    const clone = join(await tempDir(), "clone")
    git(outside, "clone", main, clone)
    git(main, "-c", "protocol.file.allow=always", "submodule", "add", await checkout(), "module")
    for (const directory of [main, clone, join(main, "module"), outside]) {
      expect(await linked(directory)).toBe(false)
    }
  })

  test("is false for a copy of a linked worktree's folder, which git answers for as the original", async () => {
    const parent = await tempDir()
    const worktree = join(parent, "linked")
    const copy = join(parent, "copy")
    git(await checkout(), "worktree", "add", "-b", "side", worktree)
    await cp(worktree, copy, { recursive: true })
    expect(git(copy, "rev-parse", "--show-toplevel").trim()).toBe(copy)
    expect(await linked(copy)).toBe(false)
    expect(await linked(worktree)).toBe(true)
  })

  test("is false for a worktree whose registration names another file", async () => {
    const worktree = join(await tempDir(), "linked")
    git(await checkout(), "worktree", "add", "-b", "side", worktree)
    const gitDir = git(worktree, "rev-parse", "--path-format=absolute", "--git-dir").trim()
    for (const name of ["file.txt", "missing"]) {
      await writeFile(join(gitDir, "gitdir"), `${join(worktree, name)}\n`)
      expect(await linked(worktree)).toBe(false)
    }
  })

  test("is true for a worktree registered by a relative path", async () => {
    const main = await checkout()
    const worktree = join(await tempDir(), "linked")
    git(main, "worktree", "add", "-b", "side", worktree)
    const gitDir = git(worktree, "rev-parse", "--path-format=absolute", "--git-dir").trim()
    await writeFile(join(gitDir, "gitdir"), `${relative(gitDir, join(worktree, ".git"))}\n`)
    expect(await linked(worktree)).toBe(true)
  })

  test("is false for a subdirectory of a linked worktree", async () => {
    const worktree = join(await tempDir(), "linked")
    git(await checkout(), "worktree", "add", "-b", "side", worktree)
    const sub = join(worktree, "sub")
    await mkdir(sub)
    expect(await linked(sub)).toBe(false)
  })
})

describe("refuseProtected", () => {
  test("refuses the directory itself and a parent", async () => {
    const parent = await tempDir()
    const directory = join(parent, "work")
    await mkdir(directory)
    for (const protectedDir of [directory, parent]) {
      await expect(refuseProtected(worktreeOf(directory), [protectedDir])).rejects.toMatchObject({
        code: "forbidden",
        message: expect.stringContaining("protected directory"),
      })
    }
  })

  test("allows a sibling and an empty list", async () => {
    const parent = await tempDir()
    const directory = join(parent, "work")
    const sibling = join(parent, "work-two")
    await mkdir(directory)
    await mkdir(sibling)
    await refuseProtected(worktreeOf(directory), [sibling])
    await refuseProtected(worktreeOf(directory), [])
  })
})
