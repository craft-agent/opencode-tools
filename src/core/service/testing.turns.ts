/**
 * The routes of the fake service (see `testing.ts`) that read what a session's
 * turns left: its messages, what it is paused on and what its newest turn
 * changed. Typed by the client's own types; uses no test runner's API.
 */
import type {
  InvalidCursorError,
  InvalidRequestError,
  MessageNotFoundError,
  PermissionListOutput,
  SessionDiffOutput,
  SessionFormListOutput,
  SessionMessageGetOutput,
  SessionMessagesResponse,
  UnknownError,
} from "@opencode/client"
import { turnDirectory } from "./testing.move"
import { ORDER_ASC, ORDER_DESC, pageOf, readCursor } from "./testing.paging"
import type { Call, FakeReply, FakeSession, FakeSessionState, SessionCall } from "./testing.sessions"

const HTTP_OK = 200
const HTTP_BAD_REQUEST = 400
const HTTP_NOT_FOUND = 404
const HTTP_INTERNAL_ERROR = 500
const DEFAULT_PAGE = 50
/** The most messages a page may be asked to hold. */
const MAX_PAGE = 200
/** What the service answers when it fails on something it does not name. */
const UNKNOWN_ERROR: UnknownError = {
  _tag: "UnknownError",
  message: "Unexpected server error. Check server logs for details.",
  ref: "err_fake",
}

/** Takes a session out of the active set with no end written, as `fakeStop` does. */
export type StopSession = (sessionID: string) => void

/** A route of one existing session: the router answers an unknown one itself. `call.params` are the path's captures, the session's id first. */
export type TurnRoute = [
  method: string,
  pattern: RegExp,
  handler: (session: FakeSession, call: Call, stop: StopSession, state: FakeSessionState) => FakeReply,
]

function ok(body: unknown): FakeReply {
  return { status: HTTP_OK, body }
}

function badRequest(body: InvalidCursorError | InvalidRequestError): FakeReply {
  return { status: HTTP_BAD_REQUEST, body }
}

/**
 * The messages newest first unless `order` says `asc`, of the `type` asked for
 * (before the page is cut), at most `limit`, which is at most `MAX_PAGE`. A
 * page that holds a message comes with the cursor of the next, the last page
 * too, and an empty page with none. A cursor carries the order but not the
 * `type`, which is read from each request, and is refused together with an
 * `order`.
 */
function messages(session: FakeSession, { query }: SessionCall): FakeReply {
  const limit = query.limit === undefined ? DEFAULT_PAGE : Number(query.limit)
  if (limit > MAX_PAGE) {
    return badRequest({
      _tag: "InvalidRequestError",
      message: `Expected a value less than or equal to ${MAX_PAGE}\n  at ["limit"]`,
      kind: "Query",
    })
  }
  if (query.cursor !== undefined && query.order !== undefined) {
    return badRequest({ _tag: "InvalidCursorError", message: "Cursor cannot be combined with order" })
  }
  const cursor = readCursor(query.cursor)
  const ascending = (cursor?.filters.order ?? query.order) === ORDER_ASC
  const ordered = ascending ? [...session.messages] : [...session.messages].reverse()
  const matching = ordered.filter((message) => query.type === undefined || message.type === query.type)
  const { data, cursor: next } = pageOf(matching, cursor?.offset ?? 0, limit, {
    order: ascending ? ORDER_ASC : ORDER_DESC,
  })
  return ok({ data, cursor: next } satisfies SessionMessagesResponse)
}

/** The one message of the session with the id the path names. */
function message(session: FakeSession, { params }: Call): FakeReply {
  const messageID = params[1]!
  const found = session.messages.find((candidate) => candidate.id === messageID)
  if (found) return ok({ data: found } satisfies { data: SessionMessageGetOutput })
  const body: MessageNotFoundError = {
    _tag: "MessageNotFoundError",
    sessionID: session.id,
    messageID,
    message: `Message not found: ${messageID}`,
  }
  return { status: HTTP_NOT_FOUND, body }
}

/** What a test set on the session as its newest turn's changes, or a 500 when the directory that turn ran in does not exist. */
function diff(session: FakeSession, _call: Call, _stop: StopSession, state: FakeSessionState): FakeReply {
  if (state.missingDirectories.includes(turnDirectory(session))) {
    return { status: HTTP_INTERNAL_ERROR, body: UNKNOWN_ERROR }
  }
  return ok({ data: session.diff } satisfies { data: SessionDiffOutput })
}

/** The routes, each answering what a test set on the session; the `context` of a diff request is kept in the fake's request log, not applied. */
export const TURN_ROUTES: TurnRoute[] = [
  ["GET", /^\/api\/session\/([^/]+)\/message$/, messages],
  ["GET", /^\/api\/session\/([^/]+)\/message\/([^/]+)$/, message],
  [
    "GET",
    /^\/api\/session\/([^/]+)\/permission$/,
    (session) => ok({ data: session.pending } satisfies { data: PermissionListOutput }),
  ],
  [
    "GET",
    /^\/api\/session\/([^/]+)\/form$/,
    (session) => ok({ data: session.forms } satisfies { data: SessionFormListOutput }),
  ],
  ["GET", /^\/api\/session\/([^/]+)\/diff$/, diff],
]
