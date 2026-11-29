import { realOrGiven } from "../paths"
import { boundTarget, type BoundTarget } from "../run/start.target"
import { runtimeOf } from "../runtime"
import type { ServiceConnection } from "../service/connect"
import type { ToolContext } from "../tool"
import { mainCheckout } from "./git"
import { worktreeRootOf } from "./layout"
import { refuseDirty, refuseLocked, refuseMainCheckout, refuseOutsideRoot } from "./leave.checks"
import { occupantsOf, type Occupants } from "./leave.occupants"
import type { LeaveInput } from "./leave.schemas"

/** What a call of `opencode_worktree_leave` has settled before it writes anything. */
export type LeavePlan = Occupants & {
  /** The run's own session, its binding and the worktree it leaves. */
  target: BoundTarget
  /** The real path of the repository's main checkout, where the sessions go and git runs. */
  main: string
  /** The real path of the root the tools make worktrees under. */
  root: string
}

/**
 * Checks what a call can be refused for, in order, and writes nothing: the
 * run's own session is found and still in its worktree (`not_found`, `stale`);
 * the worktree is not the main checkout (`main_checkout`), lies under the
 * worktree root (`outside_root`) and is not locked (`locked`); no session runs
 * in it (`running`) and each of the caller's sessions there can be moved
 * (`requireMovable`); and it holds no modified, staged or untracked file and,
 * on a detached HEAD, no commit that nothing else holds (`dirty`). Everything
 * but the first two is `invalid_argument` with the reason in `details`.
 */
export async function planLeave(service: ServiceConnection, args: LeaveInput, ctx: ToolContext): Promise<LeavePlan> {
  const target = await boundTarget(service, args.session, ctx)
  const { worktree, session } = target
  const { deadline } = service

  const main = await mainCheckout(worktree.directory, ctx, deadline)
  refuseMainCheckout(session.id, worktree, main)
  const root = worktreeRootOf(ctx.options, runtimeOf(ctx).env)
  await refuseOutsideRoot(worktree, root)
  await refuseLocked(worktree, ctx, deadline)
  const occupants = await occupantsOf(service, target, ctx)
  await refuseDirty(worktree, ctx, deadline)
  return { ...occupants, target, main, root: await realOrGiven(root) }
}
