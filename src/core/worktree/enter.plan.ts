import { lstat } from "node:fs/promises"
import { ToolError } from "../errors"
import { boundTarget, type BoundTarget } from "../run/start.target"
import { runtimeOf } from "../runtime"
import type { ServiceConnection } from "../service/connect"
import { MAX_SHOWN_DIRECTORY } from "../service/directory"
import { shown } from "../text"
import type { ToolContext } from "../tool"
import { DEFAULT_BASE, type EnterBase, type EnterInput } from "./enter.schemas"
import { branchExists, checkBranchName, mainCheckout, originUrl } from "./git"
import { repositoryName, worktreePath, worktreeRootOf } from "./layout"
import { requireMovable } from "./movable"
import { refused } from "./refusal"

/** What `lstat` fails with where nothing is: no entry, or a file where a folder of the path should be. */
const NOTHING_THERE = ["ENOENT", "ENOTDIR"]

/** What a call of `opencode_worktree_enter` has settled before it writes anything. */
export type EnterPlan = {
  /** The run's own session, its binding and the worktree it leaves. */
  target: BoundTarget
  /** The new branch. */
  branch: string
  /** Where the branch starts. */
  base: EnterBase
  /** Where the new worktree goes: nothing is there yet. */
  path: string
}

/** Whether anything is at `path`, a dangling symlink included. */
async function occupied(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (NOTHING_THERE.includes((error as NodeJS.ErrnoException).code ?? "")) return false
    throw new ToolError("upstream_error", `${shown(path, MAX_SHOWN_DIRECTORY)} could not be checked.`, { cause: error })
  }
}

/**
 * Checks what a call can be refused for, in order, and writes nothing: the
 * run's own session is found and still in its worktree (`not_found`, `stale`);
 * the run can be moved (`requireMovable`); the branch name is one git accepts
 * (reason `branch`) and no branch has it (`branch_exists`); nothing is at the
 * worktree's path (`path_exists`); and `origin` exists when the branch starts
 * from its default branch (`no_remote`). Everything but the first two is
 * `invalid_argument` with the reason in `details`.
 */
export async function planEnter(service: ServiceConnection, args: EnterInput, ctx: ToolContext): Promise<EnterPlan> {
  const target = await boundTarget(service, args.session, ctx)
  await requireMovable(service, target.session, ctx)

  const source = target.worktree.directory
  const { deadline } = service
  const { branch } = args
  await checkBranchName(source, branch, ctx, deadline)
  if (await branchExists(source, branch, ctx, deadline)) {
    throw refused("branch_exists", `The branch ${shown(branch)} already exists; name a branch that is not there yet.`)
  }

  const remote = await originUrl(source, ctx, deadline)
  const root = worktreeRootOf(ctx.options, runtimeOf(ctx).env)
  const path = worktreePath(root, repositoryName(remote, await mainCheckout(source, ctx, deadline)), branch)
  if (await occupied(path)) {
    throw refused(
      "path_exists",
      `${shown(path, MAX_SHOWN_DIRECTORY)} already exists, where the worktree of ${shown(branch)} would go; name another branch.`,
    )
  }

  const base = args.base ?? DEFAULT_BASE
  if (base === "default" && remote === undefined) {
    throw refused(
      "no_remote",
      'The repository has no remote named origin to start the branch from; pass base "head" to start it at the commit the session\'s checkout is on.',
    )
  }
  return { target, branch, base, path }
}
