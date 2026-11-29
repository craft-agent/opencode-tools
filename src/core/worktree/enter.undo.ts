import { z } from "zod"
import { WAIT_SECONDS_OPTION, startDeadline, type Deadline } from "../deadline"
import { ToolError, isToolError } from "../errors"
import { sameBinding, unmarked, withBinding, withMoved, bindingOf, type Binding } from "../run/binding"
import { runtimeOf } from "../runtime"
import { connectService, type ServiceConnection } from "../service/connect"
import { MAX_SHOWN_DIRECTORY } from "../service/directory"
import { sessionOf, type SessionEntry } from "../service/reply"
import { inboxOf } from "../service/reply.control"
import { shown } from "../text"
import type { ToolContext } from "../tool"
import { markedByAnother } from "./enter.binding"
import { branchExists, deleteBranchAt, removeEmptyFolders, removeWorktreeByForce } from "./git"
import { moveSession } from "./move"

/** How long the undo of a failed call has, on the runtime's clock, even when the call's own time has ended. */
export const UNDO_MS = 15_000

const MS_PER_SECOND = 1000
/** The tool that removes a worktree and its branch once its session can be moved out. */
const LEAVE_TOOL = "opencode_worktree_leave"
/** The type of the inbox item a move waits as. */
const MOVE_ITEM = "move"

/** What an undo can fail to put back, in the order a failure names them. */
const LEFT = ["session", "worktree", "branch"] as const

/** What a failed call could not undo: its session, still in the worktree or with a binding not put back; the worktree; the branch. */
export type Left = (typeof LEFT)[number]

/** What a call has done by the time an undo runs, and what it needs to put back. */
export type Made = {
  /** The run's session. */
  sessionID: string
  /** The directory the session left, as the service spells it. */
  origin: string
  /** The top level of the checkout the worktree was made from, where git runs. */
  source: string
  /** The session's binding before the call marked it. */
  binding: Binding
  /** The idle time the session had when the call began. */
  idle: number | undefined
  /** The token of this call's mark. */
  token: string
  branch: string
  path: string
  /** The commit the branch was made at. */
  commit: string
  /** The folders making the worktree made, outermost first. */
  created: string[]
  /** The real path of the worktree, once it is known: where the move was sent. */
  destination?: string
}

const movePayload = z.looseObject({ payload: z.looseObject({ location: z.looseObject({ directory: z.string() }) }) })

/** What an undo's own work is given: the call's runtime, and no signal, so that a cancelled call still cleans up. */
type UndoContext = Pick<ToolContext, "runtime">

/** Where the session is as the undo found it: at the directory it left (or not), and whether the undo moved it back. */
type Placed = { atSource: boolean; movedBack: boolean }

/** What an undo left behind. */
export type Undone = {
  /** What could not be put back, in the order of `Left`. */
  left: Left[]
  /** Whether the session is still in the worktree, so that the worktree and the branch were not removed. */
  stillInside: boolean
}

/** Whether `item` is a move to `directory`. */
function movesTo(item: unknown, directory: string): boolean {
  const parsed = movePayload.safeParse(item)
  return parsed.success && parsed.data.payload.location.directory === directory
}

/** Cancels the moves to the worktree that wait in the session's inbox, which would land later in a worktree that is removed. */
async function withdrawMoves(service: ServiceConnection, made: Made): Promise<void> {
  const { destination } = made
  if (destination === undefined) return
  const { client } = service
  const waiting = inboxOf(await client.session.inbox.list({ sessionID: made.sessionID })).filter(
    (item) => item.type === MOVE_ITEM && movesTo(item, destination),
  )
  for (const item of waiting) await client.session.inbox.cancel({ sessionID: made.sessionID, inboxID: item.id })
}

/**
 * Brings the session back: where it is not at the directory it left (the move
 * may have landed though its call failed) it is moved back, and where it is,
 * the move that waits in its inbox is cancelled. Returns whether the session
 * was moved back.
 */
async function bringBack(service: ServiceConnection, made: Made, ctx: UndoContext): Promise<boolean> {
  const session = sessionOf(await service.client.session.get({ sessionID: made.sessionID }))
  if (session.directory === made.origin) {
    await withdrawMoves(service, made)
    return false
  }
  await moveSession(service, made.sessionID, made.origin, ctx)
  return true
}

/**
 * The binding that describes where the session is: the one it had, without the
 * call's mark, when it is at the directory it left; the one that names the new
 * branch when it is still in the worktree. In both, `moved` is the session's
 * idle time when the call's moves ran turns that a read must look past: it
 * was moved back, or its idle time changed since the call began.
 */
function describingBinding(made: Made, session: SessionEntry, at: Placed): Binding {
  const before = unmarked(made.binding)
  const placed = at.atSource ? before : { ...before, branch: made.branch }
  return at.movedBack || session.time.idle !== made.idle ? withMoved(placed, session.time.idle) : placed
}

/**
 * Writes the binding that describes where the session is now, and reads it
 * back. A binding that carries another call's mark is left: that call has the
 * session now. Returns whether the session holds the binding.
 */
async function bindBack(service: ServiceConnection, made: Made, at: Placed): Promise<boolean> {
  const { client } = service
  const sessionID = made.sessionID
  const current = sessionOf(await client.session.get({ sessionID }))
  if (markedByAnother(current, made.token)) return true
  const described = describingBinding(made, current, at)
  await client.session.update({ sessionID, metadata: withBinding(current.metadata, described) })
  return sameBinding(bindingOf(sessionOf(await client.session.get({ sessionID })).metadata), described)
}

/** What became of the session: where it is, and whether its binding says so. */
type Restored = { atSource: boolean; bound: boolean }

/**
 * Puts the session back where it was and bound as it was, on a connection of
 * its own. A session that cannot be brought back, or read, is taken to be
 * still in the worktree, and its binding, written where possible, names the
 * new branch so that it is not `stale` for the next call.
 */
async function restoreSession(made: Made, ctx: UndoContext, deadline: Deadline): Promise<Restored> {
  let service: ServiceConnection
  try {
    service = await connectService(ctx, { deadline })
  } catch {
    return { atSource: false, bound: false }
  }
  const at: Placed = { atSource: true, movedBack: false }
  try {
    at.movedBack = await bringBack(service, made, ctx)
  } catch {
    at.atSource = false
  }
  let bound = false
  try {
    bound = await bindBack(service, made, at)
  } catch {
    // The session is left, and is said to be.
  }
  return { atSource: at.atSource, bound }
}

/** The part of the sentence of an error that names what is left. */
function leftText(made: Made, what: Left): string {
  switch (what) {
    case "session":
      return `the binding of session ${made.sessionID} was not put back`
    case "worktree":
      return `the worktree ${shown(made.path, MAX_SHOWN_DIRECTORY)} was not removed`
    case "branch":
      return `the branch ${shown(made.branch)} was not deleted`
  }
}

/** What an error says of a session that is still in the worktree: where, that nothing was removed, and which tool removes it. */
function stillInsideText(made: Made): string {
  return `session ${made.sessionID} is still in the worktree at ${shown(made.path, MAX_SHOWN_DIRECTORY)} on branch ${shown(made.branch)}, and neither was removed; ${LEAVE_TOOL} removes them once the session can be moved`
}

/**
 * Undoes what a failed call did after the worktree was made, each step on its
 * own and with `UNDO_MS` of its own, whether or not the call's time has ended
 * or it was cancelled. The session is brought back to the directory it left
 * and bound as it was. Only a session that is there lets the rest go on: the
 * worktree is removed by force, the branch deleted while it points at the
 * commit it was made at, and the folders the call made removed where empty.
 * A session that could not be brought back, or read, is still in the worktree:
 * nothing there is removed, its binding names the new branch where it can be
 * written, and `left` is all three.
 */
export async function undoEnter(made: Made, ctx: UndoContext): Promise<Undone> {
  const runtime = runtimeOf(ctx)
  const own = { runtime }
  const deadline = startDeadline({ runtime, options: { [WAIT_SECONDS_OPTION]: UNDO_MS / MS_PER_SECOND } })

  const session = await restoreSession(made, own, deadline)
  if (!session.atSource) return { left: [...LEFT], stillInside: true }

  const left = new Set<Left>()
  if (!session.bound) left.add("session")
  const attempt = async (what: Left, step: () => Promise<boolean>): Promise<void> => {
    try {
      if (!(await step())) left.add(what)
    } catch {
      left.add(what)
    }
  }
  await attempt("worktree", () => removeWorktreeByForce(made.source, made.path, own, deadline))
  await attempt(
    "branch",
    async () =>
      (await deleteBranchAt(made.source, made.branch, made.commit, own, deadline)) ||
      !(await branchExists(made.source, made.branch, own, deadline)),
  )
  await removeEmptyFolders(made.created)
  return { left: LEFT.filter((what) => left.has(what)), stillInside: false }
}

/**
 * The error a failed call ends with: the first error, in its own code, and
 * when something could not be undone its message gains a sentence naming what
 * is left and its details gain `left`. An error that is not a `ToolError`, a
 * cancellation among them, is returned as it is.
 */
export function failedWith(error: unknown, made: Made, undone: Undone): unknown {
  const { left, stillInside } = undone
  if (left.length === 0 || !isToolError(error)) return error
  const parts = stillInside ? [stillInsideText(made)] : left.map((what) => leftText(made, what))
  return new ToolError(error.code, `${error.message} It could not be undone completely: ${parts.join("; ")}.`, {
    cause: error,
    details: { ...error.details, left: [...left] },
  })
}
