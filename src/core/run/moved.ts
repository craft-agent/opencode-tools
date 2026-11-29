import type { SessionEntry } from "../service/reply"
import { LOCATION_SWITCHED, type MessageEntry } from "../service/reply.run"
import { bindingOf } from "./binding"

const IDLE = "idle"
const USER = "user"

/** What a session is read from: its times and the outcome of its newest turn. */
export type SessionView = Pick<SessionEntry, "time" | "outcome">

/**
 * Whether nothing ran since the tools moved the session: its binding names
 * `moved`, and the session's idle time is still that one. The turn the
 * service ran for the move is then empty, and a read looks past it.
 */
export function restsOnMove(session: Pick<SessionEntry, "time" | "metadata">): boolean {
  const moved = bindingOf(session.metadata)?.moved
  return moved !== undefined && moved === session.time.idle
}

/**
 * The session as it was before the moves, from the first message that remains
 * of its history: never busy when there is none; a turn that ended when it is
 * an `idle` message, which gives the outcome and both times; a turn with no
 * end otherwise.
 */
function viewBefore(session: Pick<SessionEntry, "time">, first: MessageEntry | undefined): SessionView {
  const { created, updated } = session.time
  if (first === undefined) return { time: { created, updated } }
  if (first.type !== IDLE) return { time: { created, updated, busy: first.created } }
  return {
    time: { created, updated, busy: first.created, idle: first.created },
    ...(first.outcome !== undefined && { outcome: first.outcome }),
  }
}

/**
 * The directory the newest turn of a session ran in, from its newest messages,
 * newest first, as the service works it out: the newest `user` message starts
 * the turn. The newest switch of location before it names the directory it
 * moved to; with none, the oldest one after it names the directory it moved
 * from; with none either, the turn ran where the session is, as it did for a
 * session with no `user` message on the page.
 */
export function turnDirectory(session: Pick<SessionEntry, "directory">, newestFirst: readonly MessageEntry[]): string {
  const start = newestFirst.findIndex((message) => message.type === USER)
  if (start < 0) return session.directory
  const before = newestFirst.slice(start + 1).find((message) => message.type === LOCATION_SWITCHED)
  if (before?.directory !== undefined) return before.directory
  const after = newestFirst
    .slice(0, start)
    .filter((message) => message.type === LOCATION_SWITCHED)
    .at(-1)
  return after?.previousDirectory ?? session.directory
}

/**
 * Looks past the moves at the head of a session's newest messages, newest
 * first. A move leaves an `idle` message after its `location-switched` one: the
 * empty turn the service runs for it. Every such pair is dropped from the
 * head, and the session is described as it was before them: never busy when
 * nothing remains, a turn that ended when an `idle` message does (its outcome
 * and time), a turn with no end otherwise. A switch of location that no
 * `idle` message follows belongs to a real turn and stays. `rest` is the page
 * without the pairs.
 */
export function beforeMoves(
  session: SessionView,
  newestFirst: readonly MessageEntry[],
): { view: SessionView; rest: MessageEntry[] } {
  let dropped = 0
  while (newestFirst[dropped]?.type === IDLE && newestFirst[dropped + 1]?.type === LOCATION_SWITCHED) dropped += 2
  const rest = newestFirst.slice(dropped)
  if (dropped === 0) {
    return { view: { time: session.time, ...(session.outcome !== undefined && { outcome: session.outcome }) }, rest }
  }
  return { view: viewBefore(session, rest[0]), rest }
}
