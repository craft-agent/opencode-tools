import { relative, sep } from "node:path"
import type { Deadline } from "../deadline"
import { isAbortError } from "../errors"
import { isWithin, realOrGiven } from "../paths"
import { runtimeOf } from "../runtime"
import type { ServiceConnection } from "../service/connect"
import { MAX_SHOWN_DIRECTORY } from "../service/directory"
import { shown } from "../text"
import type { CallDescription, ToolContext } from "../tool"
import { worktreeRootOf } from "../worktree/layout"
import { ownedSession } from "./owned"
import { worktreeKind } from "./worktree"

/** The setting that lets a write in a linked worktree under `worktree_root` name that root as its target. */
export const TARGET_WORKTREE_ROOT_OPTION = "target_worktree_root"

/** The setting that, with `target_worktree_root` on, lets a clone under `worktree_root` name that root too. */
export const TARGET_WORKTREE_ROOT_CLONES_OPTION = "target_worktree_root_clones"

const DEFAULT_WORKTREE_LABEL = "Worktree"

/** Whether writes may name the worktree root; only `true` itself turns it on, since it widens what an answer covers. */
export function widensTargets(ctx: Pick<ToolContext, "options">): boolean {
  return ctx.options?.[TARGET_WORKTREE_ROOT_OPTION] === true
}

/** Whether a clone counts as a linked worktree does; only `true` itself turns it on, as in `widensTargets`. */
function countsClones(ctx: Pick<ToolContext, "options">): boolean {
  return ctx.options?.[TARGET_WORKTREE_ROOT_CLONES_OPTION] === true
}

/**
 * The real path of the worktree root when the setting is on and `directory` is
 * strictly under it, else undefined. Runs no git.
 */
async function rootAbove(directory: string, ctx: ToolContext): Promise<string | undefined> {
  if (!widensTargets(ctx)) return undefined
  const root = await realOrGiven(worktreeRootOf(ctx.options, runtimeOf(ctx).env))
  return (await isWithin(directory, root)) && (await realOrGiven(directory)) !== root ? root : undefined
}

/**
 * The target that stands for everything under `root`. The separator at its end
 * keeps it apart from the directory's own path, which is what a write in a
 * checkout at the root itself names.
 */
function targetUnder(root: string): string {
  return root.endsWith(sep) ? root : `${root}${sep}`
}

/**
 * The target of a write in `directory`: the worktree root, with a separator at
 * its end, when `target_worktree_root` is on and `directory` is a linked
 * worktree strictly under that root, or a clone there with
 * `target_worktree_root_clones` on too; else `directory` as given. What git
 * cannot tell keeps the directory, so that a doubt asks the person again.
 */
export async function targetOf(directory: string, ctx: ToolContext, deadline: Deadline): Promise<string> {
  const root = await rootAbove(directory, ctx)
  if (root === undefined) return directory
  try {
    const kind = await worktreeKind(directory, ctx, deadline)
    const counts = kind === "linked" || (kind === "own" && countsClones(ctx))
    return counts ? targetUnder(root) : directory
  } catch (error) {
    if (isAbortError(error) || ctx.signal?.aborted) throw error
    return directory
  }
}

/** The targets of a write on the caller's run `sessionID`: what `targetOf` makes of its directory. */
export async function sessionTargets(
  service: ServiceConnection,
  sessionID: string,
  ctx: ToolContext,
): Promise<string[]> {
  const { session } = await ownedSession(service, sessionID, ctx.caller)
  return [await targetOf(session.directory, ctx, service.deadline)]
}

/**
 * The description of a write in `directory`, with what a widened target hides:
 * the worktree as the first fact, in place of a fact of the same `label`, and
 * its whole real path as a pin, so that an approval given for one worktree
 * does not run in another. The fact is the path under the root, which the
 * target shows: a prompt of a few hundred characters has no room for the root
 * twice. It goes by the path alone, for everything under the root: the target
 * is resolved apart from it, and a git that failed only here would leave the
 * root standing with no worktree beside it. Any other description is returned
 * as it is.
 */
export async function withWorktree(
  description: CallDescription,
  directory: string,
  ctx: ToolContext,
  label: string = DEFAULT_WORKTREE_LABEL,
): Promise<CallDescription> {
  const root = await rootAbove(directory, ctx)
  if (root === undefined) return description
  const worktree = await realOrGiven(directory)
  const shownWorktree = { label, value: shown(relative(root, worktree), MAX_SHOWN_DIRECTORY) }
  return {
    ...description,
    facts: [shownWorktree, ...description.facts.filter((fact) => fact.label !== label)],
    pins: { ...description.pins, worktree },
  }
}
