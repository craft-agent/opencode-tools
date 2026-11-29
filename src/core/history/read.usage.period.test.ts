import { describe, expect, test } from "bun:test"
import { fakeProviderError, fakeReply } from "../service/testing"
import {
  DAY,
  HOUR,
  NO_TOKENS,
  T0,
  forkedFrom,
  held,
  messagesSetup,
  tokens,
  usageRead,
  usedAt,
  writingAt,
} from "./read.testing"

const PERIOD = { from: "2026-03-01", to: "2026-03-02" }

describe("usage: the period", () => {
  test("counts a message created exactly at from, and not one created exactly at to or just before from", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_a", { created: T0 - DAY })
    usedAt(service, "ses_a", T0 - 1, { input: 1 })
    usedAt(service, "ses_a", T0, { input: 2 })
    usedAt(service, "ses_a", T0 + DAY - 1, { input: 4 })
    usedAt(service, "ses_a", T0 + DAY, { input: 8 })
    expect((await usageRead(ctx, PERIOD)).totals).toEqual({ sessions: 1, messages: 2, tokens: tokens(6) })
  })

  test("counts nothing of a session that overlaps the period but whose messages are all outside it", async () => {
    const { service, ctx } = messagesSetup()
    const session = held(service, "ses_renamed", { created: T0 - 2 * DAY })
    usedAt(service, "ses_renamed", T0 - DAY, { input: 5 })
    usedAt(service, "ses_renamed", T0 + DAY, { input: 7 })
    session.time.updated = T0 + HOUR
    const result = await usageRead(ctx, PERIOD)
    expect(result).toMatchObject({ totals: { sessions: 0, messages: 0, tokens: NO_TOKENS }, groups: [], total: 0 })
    expect(result).not.toHaveProperty("partial")
  })

  test("reads a period of days in the time zone, and cuts a day there", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_a", { created: T0 })
    usedAt(service, "ses_a", T0 + 14 * HOUR, { input: 1 })
    usedAt(service, "ses_a", T0 + 16 * HOUR, { input: 2 })
    service.clock.now = T0 + 20 * HOUR
    const result = await usageRead(ctx, { days: 1, timezone: "Asia/Tokyo", group_by: ["day"] })
    expect(result.period).toEqual({
      from: "2026-03-01T15:00:00Z",
      to: "2026-03-02T15:00:00Z",
      timezone: "Asia/Tokyo",
    })
    expect(result.groups).toEqual([{ day: "2026-03-02", messages: 1, tokens: tokens(2) }])
  })

  test("names a day by the time zone: 16:00 UTC is the next day in Tokyo and the same day in UTC", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_a", { created: T0 })
    usedAt(service, "ses_a", T0 + 16 * HOUR, { input: 1 })
    const period = { from: "2026-03-01T00:00:00Z", to: "2026-03-03T00:00:00Z", group_by: ["day"] }
    expect((await usageRead(ctx, { ...period, timezone: "Asia/Tokyo" })).groups).toMatchObject([{ day: "2026-03-02" }])
    expect((await usageRead(ctx, period)).groups).toMatchObject([{ day: "2026-03-01" }])
  })

  test("ends a period that has only a from at the call's time, and says so", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_a", { created: T0 })
    usedAt(service, "ses_a", T0 + HOUR, { input: 1 })
    usedAt(service, "ses_a", T0 + 5 * HOUR, { input: 2 })
    usedAt(service, "ses_a", T0 + 6 * HOUR, { input: 4 })
    service.clock.now = T0 + 5 * HOUR
    const result = await usageRead(ctx, { from: "2026-03-01" })
    expect(result.period).toEqual({ from: "2026-03-01T00:00:00Z", to: "2026-03-01T05:00:00Z", timezone: "UTC" })
    expect(result.totals).toMatchObject({ messages: 1, tokens: tokens(1) })
  })
})

describe("usage: a fork", () => {
  test("does not count the messages it copied again, counts its own, and counts the source's once", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_source", { created: T0 })
    usedAt(service, "ses_source", T0 + HOUR, { input: 10 })
    usedAt(service, "ses_source", T0 + 2 * HOUR, { input: 20 })
    service.clock.now = T0 + 3 * HOUR
    const fork = await forkedFrom(service, "ses_source")
    usedAt(service, fork, T0 + 4 * HOUR, { input: 5 })
    const result = await usageRead(ctx, { ...PERIOD, group_by: ["kind"] })
    expect(result.totals).toEqual({ sessions: 2, messages: 3, tokens: tokens(35) })
    expect(result.groups).toEqual([{ kind: "root", messages: 3, tokens: tokens(35) }])
  })

  test("counts nothing of a fork with no message of its own, and its copy of a message that ended without usage is not counted again", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_source", { created: T0 })
    usedAt(service, "ses_source", T0 + HOUR, { input: 10 })
    fakeReply(service, "ses_source", "no usage")
    service.clock.now = T0 + 2 * HOUR
    await forkedFrom(service, "ses_source")
    const result = await usageRead(ctx, PERIOD)
    expect(result.totals).toEqual({ sessions: 1, messages: 2, tokens: tokens(10) })
    expect(result).not.toHaveProperty("partial")
  })
})

describe("usage: a message that ended without usage", () => {
  test("counts with no tokens under its model, and its session counts, as a step its provider refused does", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_a", { created: T0 })
    held(service, "ses_refused", { created: T0, updated: T0 + 2 * HOUR })
    usedAt(service, "ses_a", T0 + HOUR, { input: 3 })
    service.clock.now = T0 + 2 * HOUR
    fakeProviderError(service, "ses_a", { type: "provider.invalid-request", message: "refused" })
    fakeReply(service, "ses_refused", "nothing else")
    const result = await usageRead(ctx, PERIOD)
    expect(result.totals).toEqual({ sessions: 2, messages: 3, tokens: tokens(3) })
    expect(result.groups).toEqual([{ model: "acme/model-1", messages: 3, tokens: tokens(3) }])
    expect(result).not.toHaveProperty("partial")
    expect(result).not.toHaveProperty("unread")
  })

  test("adds no cost, and counts under its own agent", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_a", { created: T0, agent: "build" })
    usedAt(service, "ses_a", T0 + HOUR, { input: 3, cost: 0.5, agent: "plan" })
    service.clock.now = T0 + 2 * HOUR
    fakeReply(service, "ses_a", "refused")
    const result = await usageRead(ctx, { ...PERIOD, costs: true, group_by: ["agent"] })
    expect(result.groups).toEqual([
      { agent: "plan", messages: 1, tokens: tokens(3), cost: 0.5 },
      { agent: "build", messages: 1, tokens: NO_TOKENS, cost: 0 },
    ])
  })

  test("a session with only such a message counts in totals.sessions", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_a", { created: T0, updated: T0 + HOUR })
    service.clock.now = T0 + HOUR
    fakeReply(service, "ses_a", "refused")
    expect((await usageRead(ctx, PERIOD)).totals).toEqual({ sessions: 1, messages: 1, tokens: NO_TOKENS })
  })
})

describe("usage: a message still being written", () => {
  test("is not added to anything, and is counted as unread, so the result is partial", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_a", { created: T0 })
    held(service, "ses_only_writing", { created: T0, updated: T0 + 2 * HOUR })
    usedAt(service, "ses_a", T0 + HOUR, { input: 3 })
    writingAt(service, "ses_a", T0 + 2 * HOUR)
    writingAt(service, "ses_only_writing", T0 + 2 * HOUR)
    const result = await usageRead(ctx, PERIOD)
    expect(result).toMatchObject({ totals: { sessions: 1, messages: 1, tokens: tokens(3) }, partial: true })
    expect(result.unread).toEqual({ messages: 2 })
  })

  test("is not counted when it is outside the period", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_a", { created: T0 - DAY })
    writingAt(service, "ses_a", T0 - HOUR)
    usedAt(service, "ses_a", T0 + HOUR, { input: 1 })
    const result = await usageRead(ctx, PERIOD)
    expect(result).not.toHaveProperty("unread")
    expect(result).not.toHaveProperty("partial")
  })
})
