import { realpath } from "node:fs/promises"
import type { Binding } from "../run/binding"
import { lookAtRun, summarizeRun } from "../run/summary"
import type { ServiceConnection } from "../service/connect"
import type { SessionEntry } from "../service/reply"
import { loadLocation } from "../service/location"
import type { ToolContext } from "../tool"
import { startPoint } from "./enter.base"
import { bindMoved, markSession, releaseMark, requireMark } from "./enter.binding"
import { planEnter, type EnterPlan } from "./enter.plan"
import type { EnterInput, EnterOutput } from "./enter.schemas"
import { enterFailedWith, undoEnter, type Made } from "./enter.undo"
import { addWorktree } from "./git"
import { moveSession } from "./move"

/**
 * From the worktree that was made to the binding of the moved session: the
 * service loads the worktree, the session is looked at again, moved and bound.
 * What it learns of the destination is recorded in `made`, so that a failure
 * can be undone.
 */
async function moveIn(
  service: ServiceConnection,
  plan: EnterPlan,
  made: Made,
  ctx: ToolContext,
): Promise<{ held: SessionEntry; bound: Binding }> {
  const { branch, path } = plan
  const destination = await realpath(path)
  made.destination = destination
  await loadLocation(service, destination, ctx)
  await requireMark(service, made.sessionID, made.token)

  const arrived = await moveSession(service, made.sessionID, destination, ctx)
  return bindMoved(service, arrived, plan.target.binding, branch, destination)
}

/**
 * Makes the worktree and the branch, moves the session into it and binds it
 * to the branch, after every check of `planEnter`. The session is marked as a
 * start marks it, and looked at again before it is moved, so that a start that
 * marked it meanwhile is not moved from under. A failure of the making of the
 * worktree takes the call's mark back and nothing else, since it removes what
 * it made itself. A failure after it undoes everything this call did
 * (`undoEnter`) and fails with its first error. The run is read after the
 * move, so a failure to read it is the result's `run_error`.
 */
export async function enterWorktree(
  service: ServiceConnection,
  args: EnterInput,
  ctx: ToolContext,
): Promise<EnterOutput> {
  const plan = await planEnter(service, args, ctx)
  const { session, binding, worktree } = plan.target
  const start = await startPoint(worktree.directory, plan.base, ctx, service.deadline)

  const token = await markSession(service, session, binding, ctx)
  const made: Made = {
    sessionID: session.id,
    origin: session.directory,
    source: worktree.directory,
    binding,
    idle: session.time.idle,
    token,
    branch: plan.branch,
    path: plan.path,
    commit: start.sha,
    created: [],
  }
  try {
    const { created } = await addWorktree(
      made.source,
      { branch: plan.branch, path: plan.path, commit: start.sha },
      ctx,
      service.deadline,
    )
    made.created = created
  } catch (error) {
    await releaseMark(service, session.id, binding, token)
    throw error
  }
  let moved: Awaited<ReturnType<typeof moveIn>>
  try {
    moved = await moveIn(service, plan, made, ctx)
  } catch (error) {
    throw enterFailedWith(error, made, await undoEnter(made, ctx))
  }

  const { held, bound } = moved
  return {
    service_started: service.started,
    session: held.id,
    directory: held.directory,
    branch: plan.branch,
    base: { ref: start.ref, sha: start.sha },
    moved_from: made.origin,
    fetched: start.fetched,
    warnings: start.warnings,
    ...(await summarizeRun(service, bound, ctx, () => lookAtRun(service, held, ctx))),
  }
}
