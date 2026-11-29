import { describe, expect, test } from "bun:test"
import { MAX_LISTED, MAX_LIST_CHARS } from "../service/schemas"
import type { FakeService } from "../service/testing"
import { MAX_DAYS } from "./period"
import { HISTORY_PAGE_SIZE, MAX_HISTORY_PAGES } from "./read.schemas"
import { MINUTE, T0, held, historySetup, idsOf, listRequests, readHistory } from "./read.testing"

const list = (ctx: Parameters<typeof readHistory>[1], extra: Record<string, unknown> = {}) =>
  readHistory({ method: "list", timezone: "UTC", ...extra }, ctx)

const idAt = (index: number) => `ses_${String(index).padStart(5, "0")}`
const updatedAt = (index: number) => T0 + index * MINUTE

/** The directory of the sessions whose count the limits are tested by: short, so that `MAX_LISTED` entries are within `MAX_LIST_CHARS`. */
const SHORT = "/w"

/** `count` sessions, the one with the highest index updated last. */
function many(service: FakeService, count: number, overrides: Parameters<typeof held>[2] = {}) {
  for (let index = 0; index < count; index += 1) {
    held(service, idAt(index), { directory: SHORT, updated: updatedAt(index), ...overrides })
  }
}

/** What `list` followed from `offset` 0 gives, call by call. */
async function walk(ctx: Parameters<typeof readHistory>[1], extra: Record<string, unknown> = {}) {
  const calls = []
  for (let offset: number | undefined = 0; offset !== undefined;) {
    const result = await list(ctx, { ...extra, offset })
    calls.push(result)
    offset = result.next_offset
  }
  return calls
}

describe("list: pages of the service", () => {
  test("follows the cursor, which carries the filters, until the page that reaches back before from", async () => {
    const { service, ctx } = historySetup()
    many(service, 700)
    const result = await list(ctx, { from: new Date(updatedAt(150)).toISOString() })
    const pages = listRequests(service)
    expect(pages).toHaveLength(3)
    expect(pages.map((request) => request.query.cursor)).toEqual([undefined, expect.any(String), expect.any(String)])
    expect(pages.every((request) => request.query.limit === String(HISTORY_PAGE_SIZE))).toBe(true)
    expect(pages.slice(1).every((request) => !("parentID" in request.query))).toBe(true)
    expect(result.total).toBe(550)
    expect(result).not.toHaveProperty("more")
    expect(idsOf(result)[0]).toBe(idAt(699))
  })

  test("stops at the first page when it already reaches back before from", async () => {
    const { service, ctx } = historySetup()
    many(service, 450)
    const result = await list(ctx, { from: new Date(updatedAt(300)).toISOString() })
    expect(listRequests(service)).toHaveLength(1)
    expect(result).toMatchObject({ total: 150 })
    expect(result).not.toHaveProperty("more")
  })

  test("makes one request, and says nothing of more, when the list ends on its first page", async () => {
    const { service, ctx } = historySetup()
    many(service, 30)
    const result = await list(ctx, { days: MAX_DAYS })
    expect(listRequests(service)).toHaveLength(1)
    expect(result).toMatchObject({ total: 30, truncated: false })
    expect(result).not.toHaveProperty("more")
  })

  test("stops after MAX_HISTORY_PAGES pages and says more, so that total is a lower bound", async () => {
    const { service, ctx } = historySetup()
    many(service, MAX_HISTORY_PAGES * HISTORY_PAGE_SIZE + 10)
    const result = await list(ctx, { from: "2026-03-01" })
    expect(listRequests(service)).toHaveLength(MAX_HISTORY_PAGES)
    expect(result).toMatchObject({ more: true, total: MAX_HISTORY_PAGES * HISTORY_PAGE_SIZE, truncated: true })
  })

  test("says nothing of more when the list ends on the last page it may read", async () => {
    const { service, ctx } = historySetup()
    many(service, (MAX_HISTORY_PAGES - 1) * HISTORY_PAGE_SIZE + 10)
    const result = await list(ctx, { from: "2026-03-01" })
    expect(listRequests(service)).toHaveLength(MAX_HISTORY_PAGES)
    expect(result).not.toHaveProperty("more")
  })

  test("with no from, stops once more sessions matched than the list can show from the offset, and says more", async () => {
    const { service, ctx } = historySetup()
    many(service, 450)
    const result = await list(ctx)
    expect(listRequests(service)).toHaveLength(1)
    expect(result).toMatchObject({ more: true, total: HISTORY_PAGE_SIZE, truncated: true, next_offset: MAX_LISTED })
    expect(result.sessions).toHaveLength(MAX_LISTED)
  })

  test("with no from, reads on for what the offset asks for", async () => {
    const { service, ctx } = historySetup()
    many(service, 450)
    const result = await list(ctx, { offset: 250 })
    expect(listRequests(service)).toHaveLength(2)
    expect(result).toMatchObject({ more: true, total: 2 * HISTORY_PAGE_SIZE, next_offset: 350 })
    expect(idsOf(result)[0]).toBe(idAt(449 - 250))
  })

  test("with no from, counts only the sessions that match when it decides it has enough", async () => {
    const { service, ctx } = historySetup()
    many(service, 300)
    held(service, "ses_scout", { directory: SHORT, agent: "scout", updated: T0 })
    const result = await list(ctx, { agent: "scout" })
    expect(listRequests(service)).toHaveLength(2)
    expect(result).toMatchObject({ total: 1 })
    expect(result).not.toHaveProperty("more")
  })
})

describe("list: offset and next_offset", () => {
  test("walk a list of 250 matches to its end, with no gap and no repeat", async () => {
    const { service, ctx } = historySetup()
    many(service, 250)
    const calls = await walk(ctx)
    const ids = calls.flatMap(idsOf)
    expect(ids).toEqual(Array.from({ length: 250 }, (_, index) => idAt(249 - index)))
    expect(calls.map((call) => call.offset)).toEqual([0, 100, 200])
    expect(calls.map((call) => call.truncated)).toEqual([true, true, false])
    expect(calls.at(-1)).not.toHaveProperty("next_offset")
    expect(calls.at(-1)).not.toHaveProperty("more")
  })

  test("walk a list read through a from just the same", async () => {
    const { service, ctx } = historySetup()
    many(service, 250)
    const calls = await walk(ctx, { from: "2026-03-01" })
    expect(calls.flatMap(idsOf)).toHaveLength(250)
    expect(new Set(calls.flatMap(idsOf)).size).toBe(250)
    expect(calls.map((call) => call.total)).toEqual([250, 250, 250])
  })

  test("an offset past the end is an empty list as counted, not an error", async () => {
    const { service, ctx } = historySetup()
    many(service, 5)
    const result = await list(ctx, { offset: 50 })
    expect(result).toEqual({
      method: "list",
      service_started: false,
      sessions: [],
      total: 5,
      offset: 50,
      truncated: false,
    })
  })
})

describe("list: size", () => {
  test("leaves out a session whose id is too long to be used again, and moves next_offset past everything it looked at", async () => {
    const { service, ctx } = historySetup()
    many(service, MAX_LISTED)
    held(service, `ses_${"x".repeat(250)}`, { directory: SHORT, updated: updatedAt(50) + 1 })
    const result = await list(ctx)
    expect(result.sessions).toHaveLength(MAX_LISTED)
    expect(idsOf(result).every((id) => id.length < 20)).toBe(true)
    expect(result).toMatchObject({ total: MAX_LISTED + 1, truncated: true, next_offset: MAX_LISTED + 1 })
    expect(await list(ctx, { offset: MAX_LISTED + 1 })).toMatchObject({ sessions: [], truncated: false })
  })

  test("keeps at most MAX_LISTED entries and says it left some out, where to go on included", async () => {
    const { service, ctx } = historySetup()
    many(service, MAX_LISTED + 20)
    const result = await list(ctx)
    expect(result.sessions).toHaveLength(MAX_LISTED)
    expect(result).toMatchObject({ total: MAX_LISTED + 20, truncated: true, next_offset: MAX_LISTED })
  })

  test("keeps within MAX_LIST_CHARS as JSON, and goes on from the first entry it left out", async () => {
    const { service, ctx } = historySetup()
    many(service, MAX_LISTED - 10, { directory: `/work/${"d".repeat(300)}` })
    const result = await list(ctx)
    const kept = result.sessions!.length
    expect(kept).toBeLessThan(MAX_LISTED - 10)
    expect(JSON.stringify(result.sessions).length).toBeLessThanOrEqual(MAX_LIST_CHARS + 2)
    expect(result).toMatchObject({ total: MAX_LISTED - 10, truncated: true, next_offset: kept })
    const rest = await list(ctx, { offset: kept })
    expect(idsOf(rest)[0]).toBe(idAt(MAX_LISTED - 10 - 1 - kept))
  })
})
