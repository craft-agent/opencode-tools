import { WAIT_SECONDS_OPTION, startDeadline, type Deadline } from "../deadline"
import type { ToolRuntime } from "../runtime"
import type { ToolContext } from "../tool"

/** How long the undo of a failed call has, on the runtime's clock, even when the call's own time has ended. */
export const UNDO_MS = 15_000

const MS_PER_SECOND = 1000

/** What an undo's own work is given: the call's runtime, and no signal, so that a cancelled call still cleans up. */
export type UndoContext = Pick<ToolContext, "runtime">

/** The time of an undo's own: `UNDO_MS` from now on the runtime's clock, whether or not the call's has ended. */
export function undoDeadline(runtime: ToolRuntime): Deadline {
  return startDeadline({ runtime, options: { [WAIT_SECONDS_OPTION]: UNDO_MS / MS_PER_SECOND } })
}
