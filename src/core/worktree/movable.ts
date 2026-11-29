import { refuseRunning } from "../run/start.busy"
import type { RunState } from "../run/state"
import { lookAtRun } from "../run/summary"
import type { ServiceConnection } from "../service/connect"
import { cleaned } from "../service/errors"
import type { SessionEntry } from "../service/reply"
import { inboxOf } from "../service/reply.control"
import type { ToolContext } from "../tool"
import { refused } from "./refusal"

/** Who needs the run idle, as the refusal of a running one says it. */
const MOVING = "a move"
/** The state of a run with nothing active whose newest turn has no end written yet. */
const RUNNING = "running" satisfies RunState

/**
 * Refuses a move of the run of `session` that a wake would turn into a turn
 * nobody set up, as `invalid_argument` with `details.reason`: `running` while
 * a session of the run (itself or a subagent of it) is in the service's active
 * set; `unended` when its newest turn has no end written, whether it has just
 * begun or stopped or stopped without its end, which the move's wake could
 * take up again in the new worktree; `unread` when anything
 * waits in its inbox, which the wake would start a turn on.
 */
export async function requireMovable(
  service: ServiceConnection,
  session: SessionEntry,
  ctx: Pick<ToolContext, "runtime">,
): Promise<void> {
  const id = cleaned(session.id)
  await refuseRunning(service, session, MOVING)

  const waiting = inboxOf(await service.client.session.inbox.list({ sessionID: session.id })).length
  if (waiting > 0) {
    throw refused(
      "unread",
      `Session ${id} has ${waiting} ${waiting === 1 ? "item" : "items"} waiting in its inbox; a move would start a turn on ${waiting === 1 ? "it" : "them"} in the new worktree. Continue the run first.`,
    )
  }

  const { state } = await lookAtRun(service, session, ctx)
  if (state.resumes || state.state === RUNNING) {
    throw refused(
      "unended",
      `Session ${id} has a turn with no end written: it has just begun or stopped, or it stopped without its end. A wake after a move could take it up again in the new worktree. Wait for the run, or continue it, first.`,
    )
  }
}
