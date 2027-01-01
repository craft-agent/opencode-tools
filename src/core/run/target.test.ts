import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, rm, symlink } from "node:fs/promises"
import { dirname, join } from "node:path"
import { WAIT_SECONDS_OPTION } from "../deadline"
import type { ToolRuntime } from "../runtime"
import type { ToolOptions } from "../tool"
import { WORKTREE_ROOT_OPTION, worktreeRootOf } from "../worktree/layout"
import { checkout, cleanup, cloneTo, fakeGit, git, runtimeWith, tempDir } from "./git.testing"
import { TARGET_WORKTREE_ROOT_CLONES_OPTION, TARGET_WORKTREE_ROOT_OPTION, targetOf, widensTargets } from "./target"
import { clonesWidenedTo, linkedWorktrees, targetCall, targetUnder, widenedTo } from "./target.testing"

afterEach(cleanup)

const target = (directory: string, options: ToolOptions, runtime?: ToolRuntime) => {
  const { ctx, deadline } = targetCall(options, runtime)
  return targetOf(directory, ctx, deadline)
}

describe("widensTargets", () => {
  test("only true turns it on", () => {
    expect(widensTargets({ options: { [TARGET_WORKTREE_ROOT_OPTION]: true } })).toBe(true)
    for (const value of [false, "true", 1]) {
      expect(widensTargets({ options: { [TARGET_WORKTREE_ROOT_OPTION]: value } })).toBe(false)
    }
    expect(widensTargets({})).toBe(false)
  })
})

describe("targetOf", () => {
  test("keeps the directory as given with the setting off, without running git or reading the root", async () => {
    const trace = join(await tempDir(), "ran")
    const runtime = runtimeWith({ PATH: await fakeGit(`: > '${trace}'`) })
    const { root, worktrees } = await linkedWorktrees()
    const directory = `${worktrees[0]}/`
    const unset: ToolOptions = { [WORKTREE_ROOT_OPTION]: "relative" }
    for (const options of [unset, { ...unset, [TARGET_WORKTREE_ROOT_OPTION]: false }]) {
      expect(await target(directory, options, runtime)).toBe(directory)
    }
    expect(await Bun.file(trace).exists()).toBe(false)
    await target(directory, widenedTo(root), runtime)
    expect(await Bun.file(trace).exists()).toBe(true)
  })

  test("gives every linked worktree under the root the same root", async () => {
    const { root, worktrees } = await linkedWorktrees(2)
    for (const worktree of worktrees) expect(await target(worktree, widenedTo(root))).toBe(targetUnder(root))
  })

  test("keeps a linked worktree outside the root, a sibling with the root's name as a prefix included", async () => {
    const { main } = await linkedWorktrees()
    const base = await tempDir()
    const root = join(base, "wt")
    const sibling = join(base, "wt-other", "side")
    await mkdir(root)
    git(main, "worktree", "add", "-b", "other", sibling)
    expect(await target(sibling, widenedTo(root))).toBe(sibling)
    expect(await target(sibling, widenedTo(await tempDir()))).toBe(sibling)
  })

  test("keeps the root itself, though it is a linked worktree", async () => {
    const [worktree] = (await linkedWorktrees()).worktrees
    expect(await target(worktree!, widenedTo(worktree!))).toBe(worktree!)
  })

  test("tells a worktree under a root that is a checkout itself from that checkout", async () => {
    const { main } = await linkedWorktrees()
    const inside = join(main, "acme", "inside")
    git(main, "worktree", "add", "-b", "inside", inside)
    expect(await target(inside, widenedTo(main))).toBe(`${main}/`)
    expect(await target(main, widenedTo(main))).toBe(main)
  })

  test("keeps a main checkout and a clone of its own under the root", async () => {
    const { main, root } = await linkedWorktrees()
    expect(await target(main, widenedTo(dirname(main)))).toBe(main)
    const clone = join(root, "clone")
    git(root, "clone", main, clone)
    expect(await target(clone, widenedTo(root))).toBe(clone)
  })

  test("gives a clone under the root, plain or shared, the root when clones count", async () => {
    const { main, root, worktrees } = await linkedWorktrees()
    const clones = [cloneTo(main, join(root, "clone")), cloneTo(main, join(root, "shared"), "--shared")]
    for (const directory of [...clones, worktrees[0]!]) {
      expect(await target(directory, clonesWidenedTo(root))).toBe(targetUnder(root))
    }
  })

  test("tells a clone under a root that is a checkout itself from that checkout", async () => {
    const main = await checkout()
    const inside = cloneTo(main, join(main, "acme", "inside"))
    expect(await target(inside, clonesWidenedTo(main))).toBe(`${main}/`)
    expect(await target(main, clonesWidenedTo(main))).toBe(main)
  })

  test("keeps a clone outside the root when clones count", async () => {
    const main = await checkout()
    const clone = cloneTo(main, join(await tempDir(), "clone"))
    expect(await target(clone, clonesWidenedTo(await tempDir()))).toBe(clone)
  })

  test("keeps a submodule and a clone with a separate git directory when clones count", async () => {
    const { main, root } = await linkedWorktrees()
    const job = cloneTo(main, join(root, "job"))
    git(job, "-c", "protocol.file.allow=always", "submodule", "add", await checkout(), "module")
    const gitDir = join(await tempDir(), "separate.git")
    const separate = cloneTo(main, join(root, "separate"), `--separate-git-dir=${gitDir}`)
    for (const directory of [join(job, "module"), separate]) {
      expect(await target(directory, clonesWidenedTo(root))).toBe(directory)
    }
  })

  test("keeps a clone when git fails", async () => {
    const { main, root } = await linkedWorktrees()
    const clone = cloneTo(main, join(root, "clone"))
    const runtime = runtimeWith({ PATH: await fakeGit("exit 128") })
    expect(await target(clone, clonesWidenedTo(root), runtime)).toBe(clone)
  })

  test("counts clones only beside the widening, and only for true itself", async () => {
    const { main, root } = await linkedWorktrees()
    const clone = cloneTo(main, join(root, "clone"))
    const alone = { [WORKTREE_ROOT_OPTION]: root, [TARGET_WORKTREE_ROOT_CLONES_OPTION]: true }
    expect(await target(clone, alone)).toBe(clone)
    for (const value of [false, "true", 1]) {
      const options = { ...widenedTo(root), [TARGET_WORKTREE_ROOT_CLONES_OPTION]: value }
      expect(await target(clone, options)).toBe(clone)
    }
  })

  test("keeps a directory that no longer exists", async () => {
    const { root, worktrees } = await linkedWorktrees()
    await rm(worktrees[0]!, { recursive: true })
    expect(await target(worktrees[0]!, widenedTo(root))).toBe(worktrees[0]!)
  })

  test("gives the root's real path through symlinks to the root and the directory", async () => {
    const { root, worktrees } = await linkedWorktrees()
    const links = await tempDir()
    const rootLink = join(links, "root")
    const worktreeLink = join(links, "worktree")
    await symlink(root, rootLink)
    await symlink(worktrees[0]!, worktreeLink)
    expect(await target(worktrees[0]!, widenedTo(rootLink))).toBe(targetUnder(root))
    expect(await target(worktreeLink, widenedTo(root))).toBe(targetUnder(root))
    expect(await target(worktreeLink, widenedTo(rootLink))).toBe(targetUnder(root))
  })

  test("keeps the directory when git fails, is missing or answers nonsense", async () => {
    const { root, worktrees } = await linkedWorktrees()
    const directory = worktrees[0]!
    for (const bin of [await fakeGit("exit 128"), await fakeGit("echo nonsense"), await tempDir()]) {
      expect(await target(directory, widenedTo(root), runtimeWith({ PATH: bin }))).toBe(directory)
    }
  })

  test("keeps the directory when git answers after the call's time", async () => {
    const { root, worktrees } = await linkedWorktrees()
    const directory = worktrees[0]!
    const slow = runtimeWith({ PATH: await fakeGit(`/bin/sleep 0.5\nexec '${Bun.which("git")}' "$@"`) })
    const within = (seconds: number) => target(directory, { ...widenedTo(root), [WAIT_SECONDS_OPTION]: seconds }, slow)
    expect(await within(0.1)).toBe(directory)
    expect(await within(20)).toBe(targetUnder(root))
  })

  test("never swallows a cancellation", async () => {
    const { root, worktrees } = await linkedWorktrees()
    const { ctx, deadline } = targetCall(widenedTo(root), runtimeWith(), AbortSignal.abort())
    await expect(targetOf(worktrees[0]!, ctx, deadline)).rejects.toMatchObject({ name: "AbortError" })
  })

  test("refuses an invalid worktree_root setting", async () => {
    await expect(target(await checkout(), widenedTo("relative"))).rejects.toMatchObject({ code: "invalid_argument" })
  })

  test("takes the default root from the call's environment", async () => {
    const env = { PATH: process.env.PATH ?? "", HOME: await tempDir(), XDG_DATA_HOME: await tempDir() }
    const root = worktreeRootOf({}, env)
    const worktree = join(root, "acme", "side")
    git(await checkout(), "worktree", "add", "-b", "side", worktree)
    expect(await target(worktree, { [TARGET_WORKTREE_ROOT_OPTION]: true }, runtimeWith(env))).toBe(targetUnder(root))
  })
})
