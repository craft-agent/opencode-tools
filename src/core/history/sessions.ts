import { sep } from "node:path"
import { realOrGiven } from "../paths"
import { PROVIDER_SEPARATOR, VARIANT_DEFAULT, VARIANT_SEPARATOR, modelText } from "../role"
import { bindingOf } from "../run/binding"
import { MAX_RUN_NAME } from "../run/read.schemas"
import { lineOf } from "../run/read.text"
import { directoryOf } from "../service/directory"
import type { HistorySession, TokenCounts } from "../service/reply.history"
import { MAX_ID } from "../service/schemas"
import type { ToolContext } from "../tool"
import { isoOf } from "./period"

/** The kinds of session a list can keep: those with no parent, those a run started as subagents, or both. */
export const SESSION_KINDS = ["root", "subagent", "all"] as const

/** One kind of session. */
export type SessionKind = (typeof SESSION_KINDS)[number]

/** What a list keeps of the sessions of a period, each filter that is given having to hold. */
export type SessionFilters = {
  /** A real path: the sessions of that directory and of any below it. */
  directory?: string
  /** The sessions whose agent is exactly this. */
  agent?: string
  /** The sessions on this model: `<provider>/<model>` or the model's id alone, with `#<variant>` where the variant has to match too. */
  model?: string
  kind: SessionKind
  /** True keeps the caller's own runs and their subagents. */
  own: boolean
  /** False leaves out the sessions that were archived. */
  archived: boolean
}

/** What a result says of a session, and nothing else of the service's row. */
export type HistoryEntry = {
  session: string
  /** A subagent's session: its parent's id. */
  parent?: string
  forked_from?: string
  /** Whether the caller's own run, or one of its subagents. */
  own: boolean
  title?: string
  directory: string
  agent?: string
  model?: string
  created: string
  updated: string
  archived?: string
  /** The session's own totals over its whole life. */
  tokens: TokenCounts
  cost?: number
}

/** What a result adds to a session beyond what every result has. */
export type EntryOptions = { caller: string; titles: boolean; costs: boolean }

const KIND_TESTS: Readonly<Record<SessionKind, (session: HistorySession) => boolean>> = {
  root: (session) => session.parentID === undefined,
  subagent: (session) => session.parentID !== undefined,
  all: () => true,
}

/** Whether the session is the caller's own run, or a subagent of one: its binding names the caller. */
function isOwn(session: HistorySession, caller: string): boolean {
  return bindingOf(session.metadata)?.caller === caller
}

/** Whether `directory` is `root` or inside it: `/work/project-2` is not inside `/work/project`. */
function isUnder(directory: string, root: string): boolean {
  return directory === root || directory.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)
}

/** Whether `wanted` names the model: with its provider or without, and with its variant, `default` standing for none, where `wanted` has one. */
export function modelMatches(wanted: string, model: NonNullable<HistorySession["model"]>): boolean {
  const variant = `${VARIANT_SEPARATOR}${model.variant ?? VARIANT_DEFAULT}`
  return [model.id, `${model.providerID}${PROVIDER_SEPARATOR}${model.id}`].some(
    (name) => wanted === name || wanted === `${name}${variant}`,
  )
}

/** Whether the session passes every filter that is given. */
export function matches(session: HistorySession, filters: SessionFilters, caller: string): boolean {
  return (
    (filters.archived || session.archived === undefined) &&
    KIND_TESTS[filters.kind](session) &&
    (filters.directory === undefined || isUnder(session.directory, filters.directory)) &&
    (filters.agent === undefined || session.agent === filters.agent) &&
    (filters.model === undefined || (session.model !== undefined && modelMatches(filters.model, session.model))) &&
    (!filters.own || isOwn(session, caller))
  )
}

/**
 * The session as a result gives it, built field by field: no metadata, no
 * permissions and no message ever pass. A title and a cost come only when
 * `options` ask for them, and a title only when the session has one that is not
 * empty once cleaned.
 */
export function entryOf(session: HistorySession, options: EntryOptions): HistoryEntry {
  const title = options.titles && session.title !== undefined ? lineOf(session.title, MAX_RUN_NAME) : ""
  return {
    session: session.id,
    ...(session.parentID !== undefined && { parent: session.parentID }),
    ...(session.forkedFrom !== undefined && { forked_from: session.forkedFrom }),
    own: isOwn(session, options.caller),
    ...(title !== "" && { title }),
    directory: session.directory,
    ...(session.agent !== undefined && { agent: lineOf(session.agent, MAX_RUN_NAME) }),
    ...(session.model !== undefined && { model: lineOf(modelText(session.model), MAX_ID) }),
    created: isoOf(session.time.created),
    updated: isoOf(session.time.updated),
    ...(session.archived !== undefined && { archived: isoOf(session.archived) }),
    tokens: session.tokens,
    ...(options.costs && { cost: session.cost }),
  }
}

/**
 * The directory a `directory` argument keeps the sessions of: an absolute path
 * (`invalid_argument` otherwise), normalized, and its real path when it exists,
 * since the service stores real paths. It is a filter, so it is not defaulted to
 * the working directory, is not refused for being where the tools are installed
 * and may no longer exist: the sessions of a removed worktree are history too.
 */
export async function filterDirectory(directory: string, ctx: Pick<ToolContext, "cwd">): Promise<string> {
  return realOrGiven(await directoryOf({ directory }, { cwd: ctx.cwd }))
}
