import { ToolError, isToolError } from "../errors"
import type { Binding } from "../run/binding"
import type { Worktree } from "../run/worktree"
import { runtimeOf } from "../runtime"
import { connectService, type ServiceConnection } from "../service/connect"
import { MAX_SHOWN_DIRECTORY } from "../service/directory"
import { cleaned } from "../service/errors"
import { sessionOf, type SessionEntry } from "../service/reply"
import { shown } from "../text"
import type { ToolContext } from "../tool"
import { bindMoved, markSession, markedByAnother, releaseMark, requireMark } from "./enter.binding"
import type { Mover } from "./leave.occupants"
import { moveSession } from "./move"
import { withdrawMoves } from "./move.withdraw"
import { undoDeadline, type UndoContext } from "./undo.context"

/** What `details.left` says of a leave that could not put its sessions back. */
const LEFT_SESSIONS = "sessions"

/** A session of the leave, marked by this call. */
export type Marked = Mover & {
  /** The token of this call's mark. */
  token: string
}

/** Where the sessions go and where they come from. */
export type Route = {
  /** The main checkout, where the sessions go, and its branch. */
  home: Worktree
  /** The directory of the worktree they leave. */
  from: string
}

/** What a leave has done to a session that a move out leaves in the main checkout: where it is and the binding it holds. */
export type Arrived = { held: SessionEntry; bound: Binding }

/** Marks every session as a start does, before any of them moves. Where one cannot be marked, the marks already placed are taken back and the call fails. */
async function markAll(service: ServiceConnection, movers: readonly Mover[], ctx: ToolContext): Promise<Marked[]> {
  const marked: Marked[] = []
  try {
    for (const mover of movers) {
      marked.push({ ...mover, token: await markSession(service, mover.session, mover.binding, ctx) })
    }
  } catch (error) {
    for (const held of marked) await releaseMark(service, held.session.id, held.binding, held.token)
    throw error
  }
  return marked
}

/** Looks at the session again, moves it to the main checkout and binds it to the branch there. */
async function moveOne(service: ServiceConnection, held: Marked, route: Route, ctx: ToolContext): Promise<Arrived> {
  const { session, binding, token } = held
  await requireMark(service, session.id, token)
  const arrived = await moveSession(service, session.id, route.home.directory, ctx)
  return bindMoved(service, arrived, binding, route.home.branch, route.home.directory)
}

/**
 * Puts one session back, on the connection of the putting back. A session that
 * is not in the main checkout has its waiting move there cancelled and its
 * mark taken back where it is still this call's. One that is there is moved
 * back into the worktree and bound as it was, with the idle time the move back
 * left as `moved`; where that fails it is bound to the main checkout, as it is
 * there. Returns false for a session that is in the main checkout, or whose
 * state could not be read, so that it is reported.
 */
async function putBackOne(service: ServiceConnection, held: Marked, route: Route, ctx: UndoContext): Promise<boolean> {
  const { session, binding, token } = held
  try {
    const current = sessionOf(await service.client.session.get({ sessionID: session.id }))
    if (current.directory !== route.home.directory) {
      await withdrawMoves(service, session.id, route.home.directory)
      await releaseMark(service, session.id, binding, token)
      return true
    }
    if (markedByAnother(current, token)) return false
    try {
      const back = await moveSession(service, session.id, route.from, ctx)
      await bindMoved(service, back, binding, binding.branch, route.from)
      return true
    } catch {
      const here = sessionOf(await service.client.session.get({ sessionID: session.id }))
      if (here.directory === route.home.directory) {
        await bindMoved(service, here, binding, route.home.branch, route.home.directory)
      }
      return false
    }
  } catch {
    return false
  }
}

/**
 * Puts the sessions of a failed leave back, with `UNDO_MS` of the putting
 * back's own, whether or not the call's time has ended or it was cancelled.
 * `moved` are the sessions whose move was sent, whether or not it landed, and
 * are put back in reverse order; `waiting` are the ones that were never sent
 * and only have their marks taken back. Returns the ids of the sessions that
 * could not be put back, which sit in the main checkout; where the putting
 * back cannot connect to the service, that is every one of `moved`.
 */
export async function putBack(
  moved: readonly Marked[],
  waiting: readonly Marked[],
  route: Route,
  ctx: UndoContext,
): Promise<string[]> {
  const runtime = runtimeOf(ctx)
  let service: ServiceConnection
  try {
    service = await connectService({ runtime }, { deadline: undoDeadline(runtime) })
  } catch {
    return moved.map((held) => held.session.id)
  }
  for (const held of waiting) await releaseMark(service, held.session.id, held.binding, held.token)
  const stranded: string[] = []
  for (const held of [...moved].reverse()) {
    if (!(await putBackOne(service, held, route, { runtime }))) stranded.unshift(held.session.id)
  }
  return stranded
}

/**
 * The error a failed leave ends with: the first error, in its own code, and
 * when sessions could not be put back its message gains a sentence naming them
 * and its details gain `left: ["sessions"]` and `sessions`, their ids. An
 * error that is not a `ToolError`, a cancellation among them, is returned as
 * it is.
 */
export function leaveFailedWith(error: unknown, stranded: readonly string[], route: Route): unknown {
  if (stranded.length === 0 || !isToolError(error)) return error
  const many = stranded.length > 1
  const ids = stranded.map((id) => cleaned(id)).join(", ")
  return new ToolError(
    error.code,
    `${error.message} It could not be undone completely: ${many ? "sessions" : "session"} ${ids} could not be moved back into the worktree ${shown(route.from, MAX_SHOWN_DIRECTORY)} and ${many ? "sit" : "sits"} in the main checkout ${shown(route.home.directory, MAX_SHOWN_DIRECTORY)}, bound to it.`,
    { cause: error, details: { ...error.details, left: [LEFT_SESSIONS], sessions: [...stranded] } },
  )
}

/**
 * Moves the sessions to the main checkout, one after another in the order
 * given, and binds each to the branch there. Every session is marked first, as
 * a start marks it, and looked at again before it is moved, so that a start
 * that marked it meanwhile is not moved from under; another call's mark fails
 * the call as `stale` with every mark this call placed taken back and nothing
 * moved. A failure while moving puts back what was moved (`putBack`) and fails
 * with its first error, which names the sessions that could not be put back.
 * Returns the sessions as they were marked, and the last one as it arrived.
 */
export async function moveOut(
  service: ServiceConnection,
  movers: readonly Mover[],
  route: Route,
  ctx: ToolContext,
): Promise<{ marked: Marked[]; last: Arrived }> {
  const marked = await markAll(service, movers, ctx)
  let sent = 0
  let last: Arrived | undefined
  try {
    for (const held of marked) {
      sent += 1
      last = await moveOne(service, held, route, ctx)
    }
  } catch (error) {
    throw leaveFailedWith(error, await putBack(marked.slice(0, sent), marked.slice(sent), route, ctx), route)
  }
  return { marked, last: last! }
}
