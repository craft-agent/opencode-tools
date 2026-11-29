import { describe, expect, test } from "bun:test"
import { DAY, HOUR, MINUTE, T0, held, historySetup, idsOf, readHistory } from "./read.testing"

const list = (ctx: Parameters<typeof readHistory>[1], extra: Record<string, unknown> = {}) =>
  readHistory({ method: "list", timezone: "UTC", ...extra }, ctx)

const MARCH_FIRST = { from: "2026-03-01", to: "2026-03-02" }

describe("list: the period's boundaries", () => {
  test("a session updated exactly at from is in, one updated just before is out", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_at", { created: T0 - DAY, updated: T0 })
    held(service, "ses_before", { created: T0 - DAY, updated: T0 - 1 })
    expect(idsOf(await list(ctx, MARCH_FIRST))).toEqual(["ses_at"])
  })

  test("a session created exactly at to is out, one created just before is in, however late it was updated", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_at", { created: T0 + DAY, updated: T0 + 2 * DAY })
    held(service, "ses_before", { created: T0 + DAY - 1, updated: T0 + 3 * DAY })
    expect(idsOf(await list(ctx, MARCH_FIRST))).toEqual(["ses_before"])
  })

  test("a session made before the period and updated in it is in, and one made and ended around it is out", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_old_but_used", { created: T0 - 30 * DAY, updated: T0 + 5 * MINUTE })
    held(service, "ses_around", { created: T0 - 2 * DAY, updated: T0 - DAY })
    held(service, "ses_later", { created: T0 + 2 * DAY, updated: T0 + 3 * DAY })
    expect(idsOf(await list(ctx, MARCH_FIRST))).toEqual(["ses_old_but_used"])
  })

  test("a period with only a from or only a to leaves the other side open", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_early", { created: T0 - 5 * DAY, updated: T0 - 4 * DAY })
    held(service, "ses_late", { created: T0 + 5 * DAY, updated: T0 + 6 * DAY })
    expect(idsOf(await list(ctx, { from: "2026-03-01" }))).toEqual(["ses_late"])
    expect(idsOf(await list(ctx, { to: "2026-03-01" }))).toEqual(["ses_early"])
    expect(idsOf(await list(ctx))).toEqual(["ses_late", "ses_early"])
  })

  test("a session only archived in the period is listed with archived true, and left out otherwise", async () => {
    const { service, ctx } = historySetup()
    const archivedAt = T0 + 12 * HOUR
    held(service, "ses_archived", { created: T0 - 20 * DAY, updated: archivedAt, archived: archivedAt })
    expect(idsOf(await list(ctx, MARCH_FIRST))).toEqual([])
    const result = await list(ctx, { ...MARCH_FIRST, archived: true })
    expect(result.sessions).toMatchObject([{ session: "ses_archived", archived: "2026-03-01T12:00:00Z" }])
  })

  test("a period with no session in it is an empty list, not an error", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_other", { created: T0 + 10 * DAY, updated: T0 + 11 * DAY })
    expect(await list(ctx, MARCH_FIRST)).toEqual({
      method: "list",
      service_started: false,
      period: { from: "2026-03-01T00:00:00Z", to: "2026-03-02T00:00:00Z", timezone: "UTC" },
      sessions: [],
      total: 0,
      offset: 0,
      truncated: false,
    })
  })
})

describe("list: reading the period", () => {
  test("states the period it read, only what it has, in UTC with its time zone", async () => {
    const { ctx } = historySetup()
    expect((await list(ctx, MARCH_FIRST)).period).toEqual({
      from: "2026-03-01T00:00:00Z",
      to: "2026-03-02T00:00:00Z",
      timezone: "UTC",
    })
    expect((await list(ctx, { from: "2026-03-01" })).period).toEqual({ from: "2026-03-01T00:00:00Z", timezone: "UTC" })
    expect((await list(ctx, { to: "2026-03-01" })).period).toEqual({ to: "2026-03-01T00:00:00Z", timezone: "UTC" })
    expect(await list(ctx)).not.toHaveProperty("period")
  })

  test("reads a date in the time zone given, and a `to` date as the start of that day", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_tokyo_morning", { created: T0 - 8 * HOUR, updated: T0 - 8 * HOUR })
    const result = await readHistory(
      { method: "list", from: "2026-03-01", to: "2026-03-02", timezone: "Asia/Tokyo" },
      ctx,
    )
    expect(result.period).toEqual({
      from: "2026-02-28T15:00:00Z",
      to: "2026-03-01T15:00:00Z",
      timezone: "Asia/Tokyo",
    })
    expect(idsOf(result)).toEqual(["ses_tokyo_morning"])
  })

  test("reads a date-time with an offset as it says, whatever the time zone", async () => {
    const { ctx } = historySetup()
    const result = await list(ctx, { from: "2026-03-01T09:00:00+09:00", to: "2026-03-01T12:00:00Z" })
    expect(result.period).toMatchObject({ from: "2026-03-01T00:00:00Z", to: "2026-03-01T12:00:00Z" })
  })

  test("takes days as the last N calendar days, today included, from the call's clock", async () => {
    const { service, ctx } = historySetup()
    service.clock.now = Date.UTC(2026, 2, 10, 12)
    held(service, "ses_out", { created: Date.UTC(2026, 2, 8, 22), updated: Date.UTC(2026, 2, 8, 23) })
    held(service, "ses_first_day", { created: Date.UTC(2026, 2, 8, 22), updated: Date.UTC(2026, 2, 9, 1) })
    held(service, "ses_today", { created: Date.UTC(2026, 2, 10, 10), updated: Date.UTC(2026, 2, 10, 11) })
    const result = await list(ctx, { days: 2 })
    expect(idsOf(result)).toEqual(["ses_today", "ses_first_day"])
    expect(result.period).toEqual({
      from: "2026-03-09T00:00:00Z",
      to: "2026-03-11T00:00:00Z",
      timezone: "UTC",
    })
  })
})
