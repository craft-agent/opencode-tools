import { randomUUID } from "node:crypto"
import { ToolError } from "../errors"
import { bindingOf, sameBinding, unmarked, withBinding, withMoved, type Binding } from "../run/binding"
import { runtimeOf } from "../runtime"
import type { ServiceConnection } from "../service/connect"
import { cleaned } from "../service/errors"
import { sessionOf, type SessionEntry } from "../service/reply"
import type { ToolContext } from "../tool"

/** The parts of a moved session a call compares, in the order a failure names them. */
const PARTS = ["binding", "directory"] as const

type Part = (typeof PARTS)[number]

/** The error of a call that finds another call's mark on the session. */
function takenOver(sessionID: string): ToolError {
  return new ToolError("stale", `Another call is continuing session ${cleaned(sessionID)}; try again in a moment.`)
}

/** Whether the mark of `held`'s binding is the one with `token`. */
export function holdsMark(held: Pick<SessionEntry, "metadata">, token: string): boolean {
  return bindingOf(held.metadata)?.starting?.token === token
}

/** Whether `held`'s binding carries a mark that is not the one with `token`: another call is setting the session up. */
export function markedByAnother(held: Pick<SessionEntry, "metadata">, token: string): boolean {
  const mark = bindingOf(held.metadata)?.starting
  return mark !== undefined && mark.token !== token
}

/**
 * Takes this call's mark back from the session, which stays: only while the
 * mark there is still this call's, since another call's is not this one's to
 * remove. Its own failure is ignored: the failure that made the call give up
 * is the one the caller needs.
 */
export async function releaseMark(
  service: ServiceConnection,
  sessionID: string,
  binding: Binding,
  token: string,
): Promise<void> {
  try {
    const held = sessionOf(await service.client.session.get({ sessionID }))
    if (holdsMark(held, token)) {
      await service.client.session.update({ sessionID, metadata: withBinding(held.metadata, unmarked(binding)) })
    }
  } catch {
    // The failure that made the call give up is the one the caller needs.
  }
}

/**
 * Looks at the session again and fails as `stale` when its mark is no longer
 * the one with `token`: another call has marked it since. Returns the session
 * as read.
 */
export async function requireMark(service: ServiceConnection, sessionID: string, token: string): Promise<SessionEntry> {
  const held = sessionOf(await service.client.session.get({ sessionID }))
  if (!holdsMark(held, token)) throw takenOver(sessionID)
  return held
}

/**
 * Marks the session as a start does, with the time and a fresh token of this
 * call, every other field of its binding and every other key of its metadata
 * kept, and reads it back: where the mark is not this call's, another call
 * marked it at the same moment and this one fails as `stale`. A failure takes
 * the mark back when it is still this call's. Returns the token.
 */
export async function markSession(
  service: ServiceConnection,
  session: SessionEntry,
  binding: Binding,
  ctx: Pick<ToolContext, "runtime">,
): Promise<string> {
  const token = randomUUID()
  const marked: Binding = { ...binding, starting: { at: runtimeOf(ctx).now(), token } }
  try {
    await service.client.session.update({ sessionID: session.id, metadata: withBinding(session.metadata, marked) })
    await requireMark(service, session.id, token)
  } catch (error) {
    await releaseMark(service, session.id, binding, token)
    throw error
  }
  return token
}

/** The parts of `held` that differ from what a call bound it to, in `PARTS` order. */
function differencesOf(held: SessionEntry, bound: Binding, directory: string): Part[] {
  const same: Record<Part, boolean> = {
    binding: sameBinding(bindingOf(held.metadata), bound),
    directory: held.directory === directory,
  }
  return PARTS.filter((part) => !same[part])
}

/**
 * Binds the session that has arrived in `directory` to the branch of its new
 * checkout (none on a detached HEAD): the binding it had, without its mark,
 * with `branch` and the idle time the move left as `moved`, every other key of
 * its metadata kept. The session is read back, and must hold that binding and
 * be in `directory`; a difference is `upstream_error` naming the parts.
 * Returns the session as read back and the binding it holds.
 */
export async function bindMoved(
  service: ServiceConnection,
  arrived: SessionEntry,
  binding: Binding,
  branch: string | null,
  directory: string,
): Promise<{ held: SessionEntry; bound: Binding }> {
  const bound = withMoved({ ...unmarked(binding), branch }, arrived.time.idle)
  await service.client.session.update({ sessionID: arrived.id, metadata: withBinding(arrived.metadata, bound) })
  const held = sessionOf(await service.client.session.get({ sessionID: arrived.id }))
  const differences = differencesOf(held, bound, directory)
  if (differences.length > 0) {
    throw new ToolError(
      "upstream_error",
      `The OpenCode service did not report back the session as it was moved and bound (${differences.join(", ")}).`,
    )
  }
  return { held, bound }
}
