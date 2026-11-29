import { describe, expect, test } from "bun:test"
import { MAX_LISTED } from "../service/schemas"
import { fakeProviderError, type FakeService } from "../service/testing"
import {
  ACME,
  DAY,
  GLOBEX,
  HOUR,
  T0,
  forkedFrom,
  held,
  historySetup,
  listRequests,
  messageRequests,
  statsRequests,
  tokens,
  usageRead,
  usedAt,
} from "./read.testing"

const PERIOD = { from: "2026-03-01", to: "2026-03-04" }

/**
 * Two sessions on 2026-03-01 and 2026-03-02, nothing on the 03rd: the root `ses_a` (acme/model-1 10 tokens, globex/model-9 20, and
 * acme/model-1 1 on the next day) and its subagent `ses_c` (acme/model-1 on the variant `high`, 5).
 */
function fixture(service: FakeService): void {
  held(service, "ses_a", { created: T0 })
  held(service, "ses_c", { created: T0, parentID: "ses_a" })
  usedAt(service, "ses_a", T0 + HOUR, { input: 10, model: ACME })
  usedAt(service, "ses_a", T0 + 2 * HOUR, { input: 20, model: GLOBEX })
  usedAt(service, "ses_c", T0 + 3 * HOUR, { input: 5, model: { ...ACME, variant: "high" } })
  usedAt(service, "ses_a", T0 + DAY + HOUR, { input: 1, model: ACME })
  service.clock.now = T0 + 4 * DAY
}

/** The ranges the statistics were asked for, oldest first, each as its two ends. */
function ranges(service: FakeService): [number, number][] {
  return statsRequests(service)
    .map(({ query }): [number, number] => [Number(query.from), Number(query.to)])
    .sort((a, b) => a[0] - b[0])
}

describe("usage from the statistics: the whole period", () => {
  test("is one request, which needs no list of sessions and no session's messages, and groups by model by default", async () => {
    const { service, ctx } = historySetup()
    fixture(service)
    expect(await usageRead(ctx, PERIOD)).toEqual({
      method: "usage",
      service_started: false,
      period: { from: "2026-03-01T00:00:00Z", to: "2026-03-04T00:00:00Z", timezone: "UTC" },
      source: "statistics",
      group_by: ["model"],
      totals: { sessions: 2, messages: 4, tokens: tokens(36) },
      groups: [
        { model: "globex/model-9", messages: 1, tokens: tokens(20) },
        { model: "acme/model-1", messages: 3, tokens: tokens(16) },
      ],
      total: 2,
      truncated: false,
    })
    expect(statsRequests(service)).toHaveLength(1)
    expect(statsRequests(service)[0]?.query).toMatchObject({
      from: String(T0),
      to: String(T0 + 3 * DAY),
      tools: "none",
    })
    expect(listRequests(service)).toHaveLength(0)
    expect(messageRequests(service)).toHaveLength(0)
  })

  test("adds the variants of a model together into one group, without the variant", async () => {
    const { service, ctx } = historySetup()
    fixture(service)
    const result = await usageRead(ctx, { ...PERIOD, group_by: ["model"] })
    expect(result.groups).toContainEqual({ model: "acme/model-1", messages: 3, tokens: tokens(16) })
  })

  test("counts a step that failed without usage with no tokens, and its session counts", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_a", { created: T0 })
    usedAt(service, "ses_a", T0 + HOUR, { input: 3, model: ACME })
    service.clock.now = T0 + 2 * HOUR
    fakeProviderError(service, "ses_a", { type: "provider.invalid-request", message: "refused" })
    const result = await usageRead(ctx, PERIOD)
    expect(result.totals).toEqual({ sessions: 1, messages: 2, tokens: tokens(3) })
    expect(result.groups).toEqual([{ model: "acme/model-1", messages: 2, tokens: tokens(3) }])
  })

  test("does not count the messages a fork copied again, and counts the ones it made", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_source", { created: T0 })
    usedAt(service, "ses_source", T0 + HOUR, { input: 10 })
    usedAt(service, "ses_source", T0 + 2 * HOUR, { input: 20 })
    service.clock.now = T0 + 3 * HOUR
    const fork = await forkedFrom(service, "ses_source")
    usedAt(service, fork, T0 + 4 * HOUR, { input: 5 })
    expect((await usageRead(ctx, PERIOD)).totals).toEqual({ sessions: 2, messages: 3, tokens: tokens(35) })
  })

  test("rounds the costs to six decimals and leaves them out unless asked for", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_a", { created: T0 })
    usedAt(service, "ses_a", T0 + HOUR, { input: 1, cost: 0.1, model: ACME })
    usedAt(service, "ses_a", T0 + 2 * HOUR, { input: 1, cost: 0.2, model: ACME })
    usedAt(service, "ses_a", T0 + 3 * HOUR, { input: 1, cost: 0.0000004, model: GLOBEX })
    const result = await usageRead(ctx, { ...PERIOD, costs: true })
    expect(result.totals?.cost).toBe(0.3)
    expect(result.groups?.map(({ model, cost }) => [model, cost])).toEqual([
      ["acme/model-1", 0.3],
      ["globex/model-9", 0],
    ])
    expect((await usageRead(ctx, PERIOD)).totals).not.toHaveProperty("cost")
  })
})

describe("usage from the statistics: by day", () => {
  test("is one request for the whole period and one for each day, and gives a group for each day that had a step", async () => {
    const { service, ctx } = historySetup()
    fixture(service)
    const result = await usageRead(ctx, { ...PERIOD, group_by: ["day"] })
    expect(result).toMatchObject({ source: "statistics", group_by: ["day"], total: 2, truncated: false })
    expect(result.groups).toEqual([
      { day: "2026-03-01", messages: 3, tokens: tokens(35) },
      { day: "2026-03-02", messages: 1, tokens: tokens(1) },
    ])
    expect(result.totals).toEqual({ sessions: 2, messages: 4, tokens: tokens(36) })
    expect(result).not.toHaveProperty("partial")
    expect(ranges(service)).toEqual([
      [T0, T0 + 3 * DAY],
      [T0, T0 + DAY],
      [T0 + DAY, T0 + 2 * DAY],
      [T0 + 2 * DAY, T0 + 3 * DAY],
    ])
  })

  test.each([["day", "model"] as const, ["model", "day"] as const])(
    "gives a group for each day and model, days oldest first, when grouped by %p and %p",
    async (...groupBy) => {
      const { service, ctx } = historySetup()
      fixture(service)
      const result = await usageRead(ctx, { ...PERIOD, group_by: groupBy })
      expect(result.groups).toEqual([
        { day: "2026-03-01", model: "globex/model-9", messages: 1, tokens: tokens(20) },
        { day: "2026-03-01", model: "acme/model-1", messages: 2, tokens: tokens(15) },
        { day: "2026-03-02", model: "acme/model-1", messages: 1, tokens: tokens(1) },
      ])
      expect(result.totals).toEqual({ sessions: 2, messages: 4, tokens: tokens(36) })
    },
  )

  test("asks for the first and the last day only as far as the period reaches", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_a", { created: T0 })
    for (const at of [5 * HOUR, 7 * HOUR, DAY + HOUR, 2 * DAY + 11 * HOUR, 2 * DAY + 13 * HOUR]) {
      usedAt(service, "ses_a", T0 + at, { input: 1 })
    }
    const result = await usageRead(ctx, { from: "2026-03-01T06:00", to: "2026-03-03T12:00", group_by: ["day"] })
    expect(result.totals).toMatchObject({ messages: 3 })
    expect(result.groups?.map(({ day, messages }) => `${day} ${messages}`)).toEqual([
      "2026-03-01 1",
      "2026-03-02 1",
      "2026-03-03 1",
    ])
    expect(ranges(service)).toEqual([
      [T0 + 6 * HOUR, T0 + 2 * DAY + 12 * HOUR],
      [T0 + 6 * HOUR, T0 + DAY],
      [T0 + DAY, T0 + 2 * DAY],
      [T0 + 2 * DAY, T0 + 2 * DAY + 12 * HOUR],
    ])
  })

  test("asks for a period inside one day as one day", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_a", { created: T0 })
    usedAt(service, "ses_a", T0 + 8 * HOUR, { input: 1 })
    const result = await usageRead(ctx, { from: "2026-03-01T06:00", to: "2026-03-01T18:00", group_by: ["day"] })
    expect(result.groups).toEqual([{ day: "2026-03-01", messages: 1, tokens: tokens(1) }])
    expect(ranges(service)).toEqual([
      [T0 + 6 * HOUR, T0 + 18 * HOUR],
      [T0 + 6 * HOUR, T0 + 18 * HOUR],
    ])
  })

  test("cuts the days where they start in a time zone ahead of UTC", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_a", { created: T0 })
    for (const at of [T0 - 10 * HOUR, T0 + 14 * HOUR, T0 + 16 * HOUR]) usedAt(service, "ses_a", at, { input: 1 })
    const result = await usageRead(ctx, {
      from: "2026-03-01",
      to: "2026-03-03",
      timezone: "Asia/Tokyo",
      group_by: ["day"],
    })
    expect(result.groups?.map(({ day }) => day)).toEqual(["2026-03-01", "2026-03-02"])
    const start = T0 - 9 * HOUR
    expect(ranges(service)).toEqual([
      [start, start + 2 * DAY],
      [start, start + DAY],
      [start + DAY, start + 2 * DAY],
    ])
  })

  test("steps on the calendar over the change of the clocks, whose day is 23 hours", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_a", { created: T0 })
    const messages = [
      [8, 4, 59],
      [8, 5, 0],
      [9, 3, 59],
      [9, 4, 0],
      [10, 3, 59],
      [10, 4, 0],
    ]
    for (const [day, hour, minute] of messages) {
      usedAt(service, "ses_a", Date.UTC(2026, 2, day, hour, minute), { input: 1 })
    }
    const period = { from: "2026-03-07", to: "2026-03-10", timezone: "America/New_York", group_by: ["day"] }
    const result = await usageRead(ctx, period)
    expect(result.groups?.map(({ day, messages: count }) => `${day} ${count}`)).toEqual([
      "2026-03-07 1",
      "2026-03-08 2",
      "2026-03-09 2",
    ])
    const midnight = (day: number) => Date.UTC(2026, 2, day, day < 8 ? 5 : 4)
    expect(ranges(service).slice(1)).toEqual([
      [midnight(7), Date.UTC(2026, 2, 8, 5)],
      [Date.UTC(2026, 2, 8, 5), Date.UTC(2026, 2, 9, 4)],
      [Date.UTC(2026, 2, 9, 4), Date.UTC(2026, 2, 10, 4)],
    ])
  })

  test("cuts the groups to the size of a list and says so, while the totals count every day", async () => {
    const { service, ctx } = historySetup()
    const days = MAX_LISTED + 20
    held(service, "ses_a", { created: T0 })
    for (let day = 0; day < days; day += 1) usedAt(service, "ses_a", T0 + day * DAY + HOUR, { input: 1 })
    const result = await usageRead(ctx, { from: "2026-03-01", to: "2026-06-29", group_by: ["day"] })
    expect(result.groups).toHaveLength(MAX_LISTED)
    expect(result.groups?.[0]?.day).toBe("2026-03-01")
    expect(result).toMatchObject({ total: days, truncated: true, totals: { sessions: 1, messages: days } })
    expect(result).not.toHaveProperty("partial")
  })
})
