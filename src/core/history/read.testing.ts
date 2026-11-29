/**
 * Test support for the tests of `opencode_history_read`: the fake service, a
 * context whose runtime points at it, and a builder for the sessions it holds,
 * whoever made them. Imported by tests only; it uses no test runner's API.
 */
import { withBinding } from "../run/binding"
import { runBinding, runSetup, type RunSetup } from "../run/read.testing"
import { seedSession, type SeededSession } from "../run/start.testing"
import type { FakeService, FakeServiceState, FakeSession } from "../service/testing"
import { invoke, type ToolContext } from "../tool"
import type { HistoryReadOutput } from "./read.schemas"
import { opencodeHistoryRead } from "./read.tool"

/** Whoever the calls of a test are made for. */
export const CALLER = "alpha"
/** Another caller, whose runs the history lists too. */
export const OTHER_CALLER = "beta"
/** The directory the sessions of a test are in unless it says another. */
export const DIRECTORY = "/work/project"
/** A moment the times of a test count from: 2026-03-01 at midnight UTC. */
export const T0 = Date.UTC(2026, 2, 1)
export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR
/** The directory a test uses for sessions that are not in `DIRECTORY`. */
export const OTHER_DIRECTORY = "/work/other"

/** What a test says of a session it puts in the service. */
export type Held = Omit<SeededSession, "id" | "directory" | "model" | "metadata"> & {
  directory?: string
  /** The caller whose run it is; left out, a session a person made. */
  caller?: string
  model?: FakeSession["model"]
  created?: number
  updated?: number
  archived?: number
  title?: string
  cost?: number
}

/** A fake service, a runtime for it and a context to call the tool with, made for `CALLER` unless the test says another. */
export function historySetup(
  options: { state?: Partial<FakeServiceState>; caller?: string; running?: boolean; waitSeconds?: number } = {},
): RunSetup {
  const { running, ...rest } = options
  return runSetup({ caller: CALLER, ...rest, ...(running !== undefined && { runtime: { running } }) })
}

/** Puts a session the service holds, as a run of `caller` or a person made it. */
export function held(service: FakeService, id: string, init: Held = {}): FakeSession {
  const { directory, caller, model, created, updated, archived, title, cost, ...seed } = init
  const session = seedSession(service, {
    id,
    directory: directory ?? DIRECTORY,
    ...(caller !== undefined && { metadata: withBinding(undefined, runBinding(caller)) }),
    ...seed,
  })
  if (model !== undefined) session.model = model
  if (created !== undefined) session.time.created = created
  if (updated !== undefined) session.time.updated = updated
  if (archived !== undefined) session.time.archived = archived
  if (title !== undefined) session.title = title
  if (cost !== undefined) session.cost = cost
  return session
}

/** Calls `opencode_history_read` as the entry points do. */
export function readHistory(args: Record<string, unknown>, ctx: ToolContext): Promise<HistoryReadOutput> {
  return invoke(opencodeHistoryRead, args, ctx)
}

/** The ids of the sessions a result lists, in order. */
export function idsOf(result: HistoryReadOutput): string[] {
  return (result.sessions ?? []).map((entry) => entry.session)
}

/** The requests the service received for a session's messages, permissions, inbox or forms: none, for a tool that reads no content. */
export function contentRequests(service: FakeService): FakeService["requests"] {
  return service.requests.filter((request) => /message|permission|inbox|form/.test(request.path))
}

/** The requests for a page of sessions the service received, oldest first. */
export function listRequests(service: FakeService): FakeService["requests"] {
  return service.requests.filter((request) => request.method === "GET" && request.path === "/api/session")
}
