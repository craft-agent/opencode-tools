import { dirname } from "node:path"
import type { Deadline } from "../deadline"
import { ToolError } from "../errors"
import { lookAtRun, summarizeRun } from "../run/summary"
import { readWorktree } from "../run/worktree"
import type { ServiceConnection } from "../service/connect"
import { MAX_SHOWN_DIRECTORY } from "../service/directory"
import { loadLocation } from "../service/location"
import { shown } from "../text"
import type { ToolContext } from "../tool"
import { LOCAL_BRANCHES, commitOf, isGone, removeEmptyFolders } from "./git"
import { removeWorktree, type Removal } from "./git.leave"
import { settleBranch } from "./leave.branch"
import { planLeave, type LeavePlan } from "./leave.plan"
import { reasonOf } from "./leave.reason"
import type { LeaveInput, LeaveOutput } from "./leave.schemas"
import { leaveFailedWith, moveOut, putBack, type Route } from "./leave.sessions"

/**
 * Removes the worktree at `path` without force, from the main checkout.
 * Returns the warnings of a removal that git did not report as done but whose
 * directory is gone. Where the directory is still there, git's refusal is
 * `upstream_error`, with git's text and the words that nothing was removed; a
 * failure to run git, or of the call's time, is thrown as it is.
 */
async function removeFolder(main: string, path: string, ctx: ToolContext, deadline: Deadline): Promise<string[]> {
  let removal: Removal
  try {
    removal = await removeWorktree(main, path, ctx, deadline)
  } catch (error) {
    if (!(await isGone(path))) throw error
    return [`git did not finish removing the worktree, but its directory is gone: ${reasonOf(error)}`]
  }
  if (removal.removed) return []
  const named = shown(path, MAX_SHOWN_DIRECTORY)
  const said = removal.reason === "" ? "" : `: ${removal.reason}`
  if (await isGone(path)) return [`git refused to remove the worktree ${named}${said}, but its directory is gone.`]
  throw new ToolError("upstream_error", `git refused to remove the worktree ${named}${said}. Nothing was removed.`)
}

/** Asks the service to read its worktrees again, which it caches; a failure is a warning, since the worktree is gone. */
async function refreshInventory(service: ServiceConnection, projectID: string): Promise<string[]> {
  try {
    await service.client.worktree.refresh({ projectID })
    return []
  } catch (error) {
    return [`The service's list of worktrees was not refreshed: ${reasonOf(error)}`]
  }
}

/**
 * Carries out a plan (`planLeave`): the sessions the plan names are moved to
 * the main checkout (`moveOut`), the worktree is removed without force, the
 * empty folder of its repository under the root is removed, the service is
 * asked to refresh its worktrees, and the branch is deleted once it has landed
 * (`settleBranch`). A failure before the removal is done puts the sessions
 * back and fails with its first error, naming the sessions that could not be
 * put back; after it nothing is undone, and what could not be finished is a
 * warning. The run is read after the move, so a failure to read it is the
 * result's `run_error`.
 */
export async function carryOutLeave(
  service: ServiceConnection,
  plan: LeavePlan,
  ctx: ToolContext,
): Promise<LeaveOutput> {
  const { target, main, root, movers, leftBehind } = plan
  const { session, worktree } = target
  const { deadline } = service

  const home = await readWorktree(main, ctx, deadline)
  await loadLocation(service, home.directory, ctx)
  const route: Route = { home, from: worktree.directory }
  const { marked, last } = await moveOut(service, movers, route, ctx)

  let tip: string | undefined
  let warnings: string[]
  try {
    if (worktree.branch !== null) {
      tip = await commitOf(home.directory, `${LOCAL_BRANCHES}${worktree.branch}`, ctx, deadline)
    }
    warnings = await removeFolder(home.directory, worktree.directory, ctx, deadline)
  } catch (error) {
    throw leaveFailedWith(error, await putBack(marked, [], route, ctx), route)
  }

  const folder = dirname(worktree.directory)
  if (folder !== root) await removeEmptyFolders([folder])
  warnings.push(...(await refreshInventory(service, session.projectID)))
  const branch = await settleBranch(home.directory, worktree.branch, tip, ctx, deadline)

  return {
    service_started: service.started,
    session: session.id,
    removed: worktree.directory,
    moved_to: home.directory,
    sessions: movers.map((mover) => mover.session.id),
    left_behind: leftBehind,
    branch: worktree.branch,
    branch_deleted: branch.deleted,
    landed_in: branch.landed_in,
    kept_because: branch.kept_because,
    fetched: branch.fetched,
    warnings: [...warnings, ...branch.warnings],
    ...(await summarizeRun(service, last.bound, ctx, () => lookAtRun(service, last.held, ctx))),
  }
}

/** Leaves a worktree: `planLeave` checks everything, then `carryOutLeave` moves, removes and settles the branch. */
export async function leaveWorktree(
  service: ServiceConnection,
  args: LeaveInput,
  ctx: ToolContext,
): Promise<LeaveOutput> {
  return carryOutLeave(service, await planLeave(service, args, ctx), ctx)
}
