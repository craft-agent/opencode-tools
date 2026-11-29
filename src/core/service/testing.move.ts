/**
 * The route of the fake service (see `testing.ts`) that moves a session to
 * another directory, with what a move leaves behind: the project of a linked
 * worktree, the directories that do not exist and the directory a turn ran in.
 * What a real OpenCode 2.4.2 service was seen to answer, typed by the client's
 * own types; uses no test runner's API.
 */
import type {
  InvalidRequestError,
  SessionInboxDelivery,
  SessionInboxMove,
  SessionMessageInfo,
  SessionMessageLocationSwitched,
  SessionMoveInput,
} from "@opencode/client"
import type { ControlContext, ControlRoute } from "./testing.control"
import { deliverInbox, endTurn, nextMessageId, ROOT_SUBPATH, startTurn, switchLocation } from "./testing.lifecycle"
import { failUnrouted } from "./testing.models"
import type { FakePlayer } from "./testing.play"
import type { Call, FakeReply, FakeSession, FakeSessionState } from "./testing.sessions"

const HTTP_NO_CONTENT = 204
const HTTP_BAD_REQUEST = 400
/** The delivery of a move that names none. */
const STEER = "steer" satisfies SessionInboxDelivery

const NO_CONTENT: FakeReply = { status: HTTP_NO_CONTENT }

/** The part of `FakeSessionState` the move and the reads after it use. */
export type FakeMoveState = {
  /** Directories that do not exist: a move to one answers 400 and a turn that ran in one has no diff. Default none. */
  missingDirectories: string[]
  /** By linked worktree directory, the directory of its main checkout: both are one project. Default none. */
  linkedWorktrees: Record<string, string>
}

/** The initial move state. */
export function defaultMoveState(): FakeMoveState {
  return { missingDirectories: [], linkedWorktrees: {} }
}

/** The directory of the main checkout of `directory`: itself, unless it is a linked worktree. */
export function mainCheckoutOf(state: Pick<FakeMoveState, "linkedWorktrees">, directory: string): string {
  return state.linkedWorktrees[directory] ?? directory
}

/** The id the fake gives the project of a directory: one project per main checkout, which its linked worktrees share. */
export function projectIdOf(state: Pick<FakeMoveState, "linkedWorktrees">, directory: string): string {
  return `project:${mainCheckoutOf(state, directory)}`
}

function missingDirectory(directory: string): FakeReply {
  const body: InvalidRequestError = {
    _tag: "InvalidRequestError",
    message: `Directory does not exist: ${directory}`,
  }
  return { status: HTTP_BAD_REQUEST, body }
}

/** The id of a move item that waits in the inbox of `session`, for a move that no route made: not the id of any message or item it holds. */
function pendingMoveId(session: FakeSession): string {
  return `${session.id}:move${session.messages.length + session.inbox.length + 1}`
}

/** Wakes a session that was moved while it was not running: it runs an empty execution, which takes up what waits in its inbox when the service runs prompts and else ends at once as `succeeded`. */
function wake(state: FakeSessionState, session: FakeSession, now: number): void {
  if (state.runsPrompts && session.inbox.length > 0) {
    const delivered = startTurn(state, session, now, deliverInbox)
    if (delivered.some((message) => message.type === "user" || message.type === "synthetic")) {
      failUnrouted(state, session, now)
    }
    return
  }
  session.time.busy = now
  endTurn(state, session, now, "succeeded")
}

/**
 * Moves a session to `directory` as the service does: one that is not running
 * is moved before the call returns, with the `location-switched` message and
 * the wake that follows it; one that is running gets a `move` item in its
 * inbox, which its next step applies (a `queue` one waits like any queued
 * item). Its direct children that are still in its old directory are moved the
 * same way, each by its own state, and theirs in turn. The directory is not
 * checked. `newItemId` names the item of a running session.
 */
export function moveSession(
  service: FakePlayer,
  session: FakeSession,
  directory: string,
  delivery: SessionInboxDelivery = STEER,
  newItemId: (session: FakeSession) => string = pendingMoveId,
): void {
  const { state, clock } = service
  const now = clock.now
  const children = state.sessions.filter(
    (child) => child.parentID === session.id && child.location.directory === session.location.directory,
  )
  const target = {
    location: { directory },
    projectID: projectIdOf(state, directory),
    subpath: ROOT_SUBPATH,
  } satisfies SessionInboxMove["payload"]
  if (state.active.includes(session.id)) {
    session.inbox.push({
      id: newItemId(session),
      sessionID: session.id,
      time: { created: now },
      type: "move",
      delivery,
      payload: target,
    } satisfies SessionInboxMove)
  } else {
    session.messages.push(switchLocation(session, target, now, nextMessageId(session)))
    wake(state, session, now)
  }
  for (const child of children) moveSession(service, child, directory, delivery, newItemId)
}

/** The body of a move request: the client's input without the session, which the path names. */
type MoveBody = Omit<SessionMoveInput, "sessionID">

/** Moves the session; the destination must exist. Unknown session: the router's 404. */
function move(session: FakeSession, { body }: Call, context: ControlContext): FakeReply {
  const { directory, delivery } = body as MoveBody
  if (context.state.missingDirectories.includes(directory)) return missingDirectory(directory)
  moveSession(context, session, directory, delivery, context.newMessageId)
  return NO_CONTENT
}

function isLocationSwitched(message: SessionMessageInfo): message is SessionMessageLocationSwitched {
  return message.type === "location-switched"
}

/**
 * The directory the session's newest turn ran in, as the service works it
 * out: the newest `user` message is the turn's start. The newest switch of
 * location before it names the directory in its `location`; with none, the
 * first one after it names it in `previous`; with none either, it is the
 * session's current directory, as it is for a session with no `user` message.
 */
export function turnDirectory(session: FakeSession): string {
  const { messages } = session
  const start = messages.map((message) => message.type).lastIndexOf("user")
  if (start < 0) return session.location.directory
  const before = messages.slice(0, start).filter(isLocationSwitched).at(-1)
  if (before !== undefined) return before.location.directory
  const after = messages.slice(start + 1).find(isLocationSwitched)
  return after?.previous?.location.directory ?? session.location.directory
}

/** The route that moves one session. */
export const MOVE_ROUTES: ControlRoute[] = [["POST", /^\/api\/session\/([^/]+)\/move$/, move]]
