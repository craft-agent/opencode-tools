import { afterEach, describe, expect, test } from "bun:test"
import { cp, mkdir, rename, symlink, writeFile } from "node:fs/promises"
import { join, relative } from "node:path"
import { callOf, checkout, cleanup, cloneTo, git, runtimeWith, tempDir } from "./git.testing"
import { readWorktree, refuseProtected, worktreeKind } from "./worktree"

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

describe("worktreeKind", () => {
  const kind = (directory: string) => {
    const { ctx, deadline } = callOf()
    return worktreeKind(directory, ctx, deadline)
  }

  test("is linked for a linked worktree, on a branch, detached or through a symlink", async () => {
    const main = await checkout()
    const worktree = join(await tempDir(), "linked")
    git(main, "worktree", "add", "-b", "side", worktree)
    expect(await kind(worktree)).toBe("linked")
    const link = join(await tempDir(), "link")
    await symlink(worktree, link)
    expect(await kind(link)).toBe("linked")
    git(worktree, "checkout", "--detach")
    expect(await kind(worktree)).toBe("linked")
  })

  test("is own for a main checkout and a clone, shared or through a symlink", async () => {
    const main = await checkout()
    const parent = await tempDir()
    const clone = cloneTo(main, join(parent, "clone"))
    const shared = cloneTo(main, join(parent, "shared"), "--shared")
    const link = join(parent, "link")
    await symlink(clone, link)
    for (const directory of [main, clone, shared, link]) {
      expect(await kind(directory)).toBe("own")
    }
  })

  test("is undefined for a submodule and a directory outside any repository", async () => {
    const main = await checkout()
    git(main, "-c", "protocol.file.allow=always", "submodule", "add", await checkout(), "module")
    for (const directory of [join(main, "module"), await tempDir()]) {
      expect(await kind(directory)).toBeUndefined()
    }
  })

  test("is undefined for a checkout whose git directory lies elsewhere", async () => {
    const parent = await tempDir()
    const gitDir = join(parent, "separate.git")
    const separate = cloneTo(await checkout(), join(parent, "separate"), `--separate-git-dir=${gitDir}`)
    const symlinked = await checkout()
    const moved = join(parent, "moved.git")
    await rename(join(symlinked, ".git"), moved)
    await symlink(moved, join(symlinked, ".git"))
    for (const directory of [separate, symlinked]) {
      expect(await kind(directory)).toBeUndefined()
    }
  })

  test("is undefined for a subdirectory of a clone", async () => {
    const clone = cloneTo(await checkout(), join(await tempDir(), "clone"))
    const sub = join(clone, "sub")
    await mkdir(sub)
    expect(await kind(sub)).toBeUndefined()
  })

  test("is undefined for a copy of a linked worktree's folder, which git answers for as the original", async () => {
    const parent = await tempDir()
    const worktree = join(parent, "linked")
    const copy = join(parent, "copy")
    git(await checkout(), "worktree", "add", "-b", "side", worktree)
    await cp(worktree, copy, { recursive: true })
    expect(git(copy, "rev-parse", "--show-toplevel").trim()).toBe(copy)
    expect(await kind(copy)).toBeUndefined()
    expect(await kind(worktree)).toBe("linked")
  })

  test("is undefined for a worktree whose registration names another file", async () => {
    const worktree = join(await tempDir(), "linked")
    git(await checkout(), "worktree", "add", "-b", "side", worktree)
    const gitDir = git(worktree, "rev-parse", "--path-format=absolute", "--git-dir").trim()
    for (const name of ["file.txt", "missing"]) {
      await writeFile(join(gitDir, "gitdir"), `${join(worktree, name)}\n`)
      expect(await kind(worktree)).toBeUndefined()
    }
  })

  test("is linked for a worktree registered by a relative path", async () => {
    const main = await checkout()
    const worktree = join(await tempDir(), "linked")
    git(main, "worktree", "add", "-b", "side", worktree)
    const gitDir = git(worktree, "rev-parse", "--path-format=absolute", "--git-dir").trim()
    await writeFile(join(gitDir, "gitdir"), `${relative(gitDir, join(worktree, ".git"))}\n`)
    expect(await kind(worktree)).toBe("linked")
  })

  test("is undefined for a subdirectory of a linked worktree", async () => {
    const worktree = join(await tempDir(), "linked")
    git(await checkout(), "worktree", "add", "-b", "side", worktree)
    const sub = join(worktree, "sub")
    await mkdir(sub)
    expect(await kind(sub)).toBeUndefined()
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
