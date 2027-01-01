/**
 * Test support for the tests of what a write names as its target: a checkout
 * and linked worktrees of it under a root of their own, and a context that
 * turns the widening on. Imported by tests only; it uses no test runner's API.
 */
import { join } from "node:path"
import { startDeadline } from "../deadline"
import type { ToolContext, ToolOptions } from "../tool"
import { WORKTREE_ROOT_OPTION } from "../worktree/layout"
import { checkout, git, runtimeWith, tempDir } from "./git.testing"
import { TARGET_WORKTREE_ROOT_CLONES_OPTION, TARGET_WORKTREE_ROOT_OPTION } from "./target"

/**
 * A main checkout, a root, and `count` linked worktrees of the checkout at
 * `<root>/acme/side-<n>`, each on the new branch `side-<n>`. Every path is
 * real; `cleanup` of `git.testing` removes them.
 */
export async function linkedWorktrees(count = 1): Promise<{ main: string; root: string; worktrees: string[] }> {
  const main = await checkout()
  const root = await tempDir()
  const worktrees = Array.from({ length: count }, (_, index) => {
    const branch = `side-${index + 1}`
    const worktree = join(root, "acme", branch)
    git(main, "worktree", "add", "-b", branch, worktree)
    return worktree
  })
  return { main, root, worktrees }
}

/** The target a write in a worktree under `root` names with the widening on. */
export function targetUnder(root: string): string {
  return `${root}/`
}

/** The settings that turn the widening on, with `root` as the worktree root. */
export function widenedTo(root: string): ToolOptions {
  return { [TARGET_WORKTREE_ROOT_OPTION]: true, [WORKTREE_ROOT_OPTION]: root }
}

/** The settings of `widenedTo`, with clones under the root counted too. */
export function clonesWidenedTo(root: string): ToolOptions {
  return { ...widenedTo(root), [TARGET_WORKTREE_ROOT_CLONES_OPTION]: true }
}

/** `ctx` with the widening on and `root` as the worktree root, beside its other settings. */
export function widenedContext(ctx: ToolContext, root: string): ToolContext {
  return { ...ctx, options: { ...ctx.options, ...widenedTo(root) } }
}

/** The real `PATH` and `HOME`, which git needs in the runtime of a fake service. */
export function gitEnv(): Record<string, string> {
  return { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" }
}

/** The context and the deadline of a call with these settings. */
export function targetCall(options: ToolOptions, runtime = runtimeWith(), signal?: AbortSignal) {
  const ctx: ToolContext = { cwd: "/", caller: "test-caller", options, runtime, ...(signal && { signal }) }
  return { ctx, deadline: startDeadline(ctx) }
}
