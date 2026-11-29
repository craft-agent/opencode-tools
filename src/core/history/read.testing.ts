/**
 * Test support for the tests of `opencode_history_read`: the fake service, a
 * context whose runtime points at it, and a builder for the sessions it holds,
 * whoever made them. Imported by tests only; it uses no test runner's API.
 */
import { OpenCode } from "@opencode/client"
import { withBinding } from "../run/binding"
import { runBinding, runSetup, type RunSetup } from "../run/read.testing"
import { seedSession, type SeededSession } from "../run/start.testing"
import type { TokenCounts } from "../service/reply.history"
import {
  assistantOf,
  FAKE_ENDPOINT,
  fakeSession,
  fakeUsage,
  type FakeRuntime,
  type FakeService,
  type FakeServiceState,
  type FakeSession,
  type FakeUsage,
} from "../service/testing"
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
/** The model the usage of a test is written on unless it says another: the fake service's own default. */
export const ACME = { providerID: "acme", id: "model-1" }
/** Another model, for the tests that tell two apart. */
export const GLOBEX = { providerID: "globex", id: "model-9" }
/** The path of the service's statistics route. */
export const STATS_PATH = "/api/experimental/session/stats"
/** The token counts of a result that used none. */
export const NO_TOKENS: TokenCounts = { input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0 }

/** The token counts of a result that used `input` tokens and nothing else. */
export function tokens(input: number): TokenCounts {
  return { ...NO_TOKENS, input }
}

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

/** As `historySetup`, for a service without the statistics route, so that `usage` is read from the messages. */
export function messagesSetup(options: Parameters<typeof historySetup>[0] = {}): RunSetup {
  return historySetup({ ...options, state: { ...options.state, statsRefused: true } })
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

/** Calls `usage` for the period of `extra`, in UTC unless it says another time zone. */
export function usageRead(ctx: ToolContext, extra: Record<string, unknown>): Promise<HistoryReadOutput> {
  return readHistory({ method: "usage", timezone: "UTC", ...extra }, ctx)
}

/** Appends a finished assistant message with `usage` to the session, created at `at`; the clock stays there. */
export function usedAt(service: FakeService, sessionID: string, at: number, usage: FakeUsage = {}) {
  service.clock.now = at
  return fakeUsage(service, sessionID, usage)
}

/** Appends an assistant message that is still being written to the session, created at `at`: no usage, no end; the clock stays there. */
export function writingAt(service: FakeService, sessionID: string, at: number): void {
  service.clock.now = at
  const session = fakeSession(service, sessionID)
  session.messages.push(assistantOf(session, at))
}

/** Forks the session as the service does, at the clock, and returns the fork's id. */
export async function forkedFrom(service: FakeService, sessionID: string): Promise<string> {
  const client = OpenCode.make({ baseUrl: FAKE_ENDPOINT.url, headers: FAKE_ENDPOINT.headers, fetch: service.fetch })
  return (await client.session.fork({ sessionID })).id
}

/** The requests the service received for a page of messages, oldest first, of one session or of all. */
export function messageRequests(service: FakeService, sessionID = "[^/]+"): FakeService["requests"] {
  const path = new RegExp(`^/api/session/${sessionID}/message$`)
  return service.requests.filter((request) => request.method === "GET" && path.test(request.path))
}

/** The requests the service received for the statistics, oldest first. */
export function statsRequests(service: FakeService): FakeService["requests"] {
  return service.requests.filter((request) => request.method === "GET" && request.path === STATS_PATH)
}

/** Makes every request of the runtime pass through `handler`, which gets the URL and `send`, the request itself: it may act before or after it, or answer in its place. */
export function intercept(
  runtime: FakeRuntime,
  handler: (url: URL, send: () => Promise<Response>) => Promise<Response>,
): void {
  const inner = runtime.fetch
  runtime.fetch = ((input, init) =>
    handler(new URL(input instanceof Request ? input.url : input), () => inner(input, init))) as typeof globalThis.fetch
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
