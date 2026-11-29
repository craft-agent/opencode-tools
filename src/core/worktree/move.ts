import { ToolError } from "../errors"
import { turnEnded } from "../run/state"
import { runtimeOf } from "../runtime"
import type { Deadline } from "../deadline"
import type { ServiceConnection } from "../service/connect"
import { MAX_SHOWN_DIRECTORY } from "../service/directory"
import { cleaned } from "../service/errors"
import { activeOf, sessionOf, type SessionEntry } from "../service/reply"
import { shown } from "../text"
import type { ToolContext } from "../tool"

/** How long a move leaves between two looks at the session, on the runtime's clock. */
export const MOVE_POLL_MS = 250
/** How long a move looks for the session to arrive and settle, on the runtime's clock, within the call's time. */
export const MOVE_SETTLE_MS = 10_000

const MS_PER_SECOND = 1000

/** The error of a session that has not arrived: the settle time ended, or, when the call had less than that, the call's own. */
function notArrived(sessionID: string, directory: string, limitMs: number, deadline: Deadline): ToolError {
  const id = cleaned(sessionID)
  const named = shown(directory, MAX_SHOWN_DIRECTORY)
  return limitMs === MOVE_SETTLE_MS
    ? new ToolError(
        "upstream_error",
        `Session ${id} did not arrive in the worktree ${named} within ${MOVE_SETTLE_MS / MS_PER_SECOND} seconds.`,
      )
    : deadline.ended(`session ${id} to arrive in the worktree ${named}`)
}

/**
 * Moves the session to `directory` and waits until it has arrived: its
 * directory is `directory`, it is not in the service's active set and its
 * newest turn, the empty one the service runs for the move, has its end. It
 * looks every `MOVE_POLL_MS` for `MOVE_SETTLE_MS` at most, and within the
 * call's time; a session that has not arrived by then is `upstream_error`,
 * and the move may still land later. Returns the session as last read.
 */
export async function moveSession(
  service: ServiceConnection,
  sessionID: string,
  directory: string,
  ctx: Pick<ToolContext, "runtime" | "signal">,
): Promise<SessionEntry> {
  const rt = runtimeOf(ctx)
  const { client, deadline } = service
  await client.session.move({ sessionID, directory })

  const limitMs = deadline.within(MOVE_SETTLE_MS)
  const endsAt = rt.now() + limitMs
  for (;;) {
    // A call with nothing left cannot send another request: its time is what ends the wait.
    if (deadline.remaining() <= 0) throw notArrived(sessionID, directory, limitMs, deadline)
    const session = sessionOf(await client.session.get({ sessionID }))
    if (
      session.directory === directory &&
      turnEnded(session) &&
      !activeOf(await client.session.active()).has(sessionID)
    ) {
      return session
    }
    const leftMs = endsAt - rt.now()
    if (leftMs <= 0) throw notArrived(sessionID, directory, limitMs, deadline)
    await rt.sleep(Math.min(MOVE_POLL_MS, leftMs), ctx.signal)
  }
}
