import { describe, expect, spyOn, test } from "bun:test"
import { REQUEST_TIMEOUT_MS } from "../service/connect"
import type { FakeService } from "../service/testing"
import { DAY, HOUR, STATS_PATH, T0, held, historySetup, intercept, tokens, usageRead, usedAt } from "./read.testing"
import { USAGE_CONCURRENCY, USAGE_REQUEST_TIMEOUT_MS } from "./read.usage"

const SECOND = 1000
const DAYS = 10
const PERIOD = { from: "2026-03-01", to: "2026-03-11", group_by: ["day"] }

/** One session with a step on each of the `DAYS` days, `index + 1` tokens on day `index` counted from 2026-03-01. */
function daily(service: FakeService): void {
  held(service, "ses_a", { created: T0 })
  for (let index = 0; index < DAYS; index += 1) usedAt(service, "ses_a", T0 + index * DAY + HOUR, { input: index + 1 })
}

/** The day `index` days after 2026-03-01, as a result names it. */
const dayText = (index: number) => `2026-03-${String(index + 1).padStart(2, "0")}`

const isDayRequest = (url: URL, from: number) =>
  url.pathname === STATS_PATH && url.searchParams.get("from") === String(from)

describe("usage from the statistics: the call's time", () => {
  test("starts no day once less than the reserve is left, newest first, counts the days it did not start, and keeps the totals whole", async () => {
    const { service, runtime, ctx } = historySetup({ waitSeconds: 10 })
    daily(service)
    intercept(runtime, (url, send) => {
      if (url.pathname === STATS_PATH) service.clock.now += 2 * SECOND
      return send()
    })
    const result = await usageRead(ctx, PERIOD)
    const read = result.groups?.map(({ day }) => day) ?? []
    expect(read.length).toBeGreaterThan(0)
    expect(read.length).toBeLessThanOrEqual(USAGE_CONCURRENCY)
    expect(read).toEqual(Array.from({ length: read.length }, (_, index) => dayText(DAYS - read.length + index)))
    expect(result).toMatchObject({
      source: "statistics",
      totals: { sessions: 1, messages: DAYS, tokens: tokens(55) },
      partial: true,
      unread: { days: DAYS - read.length },
    })
    expect(result).not.toHaveProperty("more")
  })

  test("starts no day at all when the call has less than the reserve to begin with, and still gives the totals", async () => {
    const { service, ctx } = historySetup({ waitSeconds: 2 })
    daily(service)
    const result = await usageRead(ctx, PERIOD)
    expect(result).toMatchObject({
      totals: { messages: DAYS, tokens: tokens(55) },
      groups: [],
      total: 0,
      partial: true,
      unread: { days: DAYS },
    })
  })

  test("is whole, and not partial, for a period read by model, however little of the call is left", async () => {
    const { service, runtime, ctx } = historySetup({ waitSeconds: 10 })
    daily(service)
    intercept(runtime, (url, send) => {
      if (url.pathname === STATS_PATH) service.clock.now += 9 * SECOND
      return send()
    })
    const result = await usageRead(ctx, { ...PERIOD, group_by: ["model"] })
    expect(result).toMatchObject({ totals: { messages: DAYS }, total: 1 })
    expect(result).not.toHaveProperty("partial")
    expect(result).not.toHaveProperty("unread")
  })

  test("gives every request of a statistics read the longer limit", async () => {
    const { service, ctx } = historySetup()
    daily(service)
    const timeout = spyOn(AbortSignal, "timeout")
    try {
      await usageRead(ctx, PERIOD)
      expect(new Set(timeout.mock.calls.map(([ms]) => ms))).toEqual(new Set([USAGE_REQUEST_TIMEOUT_MS]))
    } finally {
      timeout.mockRestore()
    }
    expect(USAGE_REQUEST_TIMEOUT_MS).toBeGreaterThan(REQUEST_TIMEOUT_MS)
  })
})

describe("usage from the statistics: a day that cannot be read", () => {
  test("is counted as unread, whether the service failed or its reply cannot be read; the other days and the totals are whole", async () => {
    const { service, runtime, ctx } = historySetup()
    daily(service)
    intercept(runtime, (url, send) => {
      if (isDayRequest(url, T0 + 2 * DAY)) return Promise.resolve(Response.json({}, { status: 500 }))
      if (isDayRequest(url, T0 + 5 * DAY)) return Promise.resolve(Response.json({ data: { steps: -1 } }))
      return send()
    })
    const result = await usageRead(ctx, PERIOD)
    expect(result).toMatchObject({
      totals: { sessions: 1, messages: DAYS, tokens: tokens(55) },
      partial: true,
      unread: { days: 2 },
      total: DAYS - 2,
    })
    expect(result.groups?.map(({ day }) => day)).not.toContain("2026-03-03")
    expect(result.groups?.map(({ day }) => day)).not.toContain("2026-03-06")
  })

  test("never hides the call's own abort: it ends the call as an abort, not as an unread day", async () => {
    const controller = new AbortController()
    const { service, runtime, ctx } = historySetup()
    daily(service)
    intercept(runtime, (url, send) => {
      if (isDayRequest(url, T0 + 3 * DAY)) controller.abort()
      return send()
    })
    const error = (await usageRead({ ...ctx, signal: controller.signal }, PERIOD).catch((e: unknown) => e)) as Error
    expect(error.name).toBe("AbortError")
  })
})

describe("usage from the statistics: a few days at a time", () => {
  test("asks for at most four days at once, newest first, and counts every one", async () => {
    const { service, runtime, ctx } = historySetup()
    daily(service)
    let active = 0
    let peak = 0
    const started: number[] = []
    let wholePeriod = true
    intercept(runtime, async (url, send) => {
      if (url.pathname !== STATS_PATH || wholePeriod) {
        wholePeriod &&= url.pathname !== STATS_PATH
        return send()
      }
      started.push(Number(url.searchParams.get("from")))
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      return send()
    })
    const result = await usageRead(ctx, PERIOD)
    expect(peak).toBe(USAGE_CONCURRENCY)
    expect(started).toEqual(Array.from({ length: DAYS }, (_, index) => T0 + (DAYS - 1 - index) * DAY))
    expect(result.total).toBe(DAYS)
    expect(result).not.toHaveProperty("partial")
  })
})
