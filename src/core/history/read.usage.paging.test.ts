import { describe, expect, test } from "bun:test"
import type { FakeService } from "../service/testing"
import {
  DAY,
  DIRECTORY,
  HOUR,
  MINUTE,
  OTHER_DIRECTORY,
  T0,
  forkedFrom,
  held,
  messagesSetup,
  intercept,
  messageRequests,
  usageRead,
  usedAt,
} from "./read.testing"
import { HISTORY_PAGE_SIZE, MAX_HISTORY_PAGES } from "./read.schemas"
import { USAGE_CONCURRENCY } from "./read.usage"

const PERIOD = { from: "2026-03-01", to: "2026-03-02" }

describe("usage: pages of a session's messages", () => {
  test("reads a session of 450 messages in three pages, the cursor carrying the order, and counts them all", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_a", { created: T0 })
    for (let index = 0; index < 450; index += 1) usedAt(service, "ses_a", T0 + index * MINUTE, { input: 1 })
    const result = await usageRead(ctx, PERIOD)
    const pages = messageRequests(service, "ses_a")
    expect(pages).toHaveLength(3)
    expect(pages[0]!.query).toEqual({ type: "assistant", limit: String(HISTORY_PAGE_SIZE), order: "desc" })
    for (const page of pages.slice(1)) {
      expect(page.query).toEqual({ type: "assistant", limit: String(HISTORY_PAGE_SIZE), cursor: expect.any(String) })
    }
    expect(result.totals).toMatchObject({ sessions: 1, messages: 450, tokens: { input: 450 } })
    expect(result).not.toHaveProperty("partial")
  })

  test("stops paging at the page that reaches back before from, and counts the messages in the period", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_a", { created: T0 - DAY })
    for (let index = 350; index > 0; index -= 1) usedAt(service, "ses_a", T0 - index * MINUTE, { input: 1 })
    for (let index = 0; index < 100; index += 1) usedAt(service, "ses_a", T0 + index * MINUTE, { input: 1 })
    const result = await usageRead(ctx, PERIOD)
    expect(messageRequests(service, "ses_a")).toHaveLength(1)
    expect(result.totals).toMatchObject({ messages: 100 })
  })

  test("goes on past a page that is all in the period, and past messages that are after the period's end", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_a", { created: T0 })
    for (let index = 0; index < 250; index += 1) usedAt(service, "ses_a", T0 + HOUR + index * MINUTE, { input: 1 })
    for (let index = 0; index < 250; index += 1) usedAt(service, "ses_a", T0 + DAY + index * MINUTE, { input: 1 })
    const result = await usageRead(ctx, PERIOD)
    expect(messageRequests(service, "ses_a")).toHaveLength(3)
    expect(result.totals).toMatchObject({ messages: 250 })
  })

  test("stops a fork's read at the messages it copied, which are its source's", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_source", { created: T0 })
    for (let index = 0; index < 300; index += 1) usedAt(service, "ses_source", T0 + index * MINUTE, { input: 1 })
    service.clock.now = T0 + 6 * HOUR
    const fork = await forkedFrom(service, "ses_source")
    for (let index = 1; index <= 5; index += 1) usedAt(service, fork, T0 + 6 * HOUR + index * MINUTE, { input: 10 })
    const result = await usageRead(ctx, { ...PERIOD, group_by: ["kind"] })
    expect(messageRequests(service, fork)).toHaveLength(1)
    expect(result.totals).toMatchObject({ sessions: 2, messages: 305, tokens: { input: 350 } })
  })
})

describe("usage: a few sessions at a time", () => {
  test("reads at most four sessions at once, newest update first, and counts every one", async () => {
    const { service, runtime, ctx } = messagesSetup()
    const sessions = 10
    for (let index = 0; index < sessions; index += 1) {
      held(service, `ses_${index}`, { created: T0 })
      usedAt(service, `ses_${index}`, T0 + HOUR + index * MINUTE, { input: 1 })
    }
    let active = 0
    let peak = 0
    const started: string[] = []
    intercept(runtime, async (url, send) => {
      if (!url.pathname.endsWith("/message")) return send()
      started.push(url.pathname.split("/")[3]!)
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      return send()
    })
    const result = await usageRead(ctx, PERIOD)
    expect(USAGE_CONCURRENCY).toBe(4)
    expect(peak).toBe(USAGE_CONCURRENCY)
    expect(started).toEqual(Array.from({ length: sessions }, (_, index) => `ses_${sessions - 1 - index}`))
    expect(result.totals).toMatchObject({ sessions, messages: sessions })
  })
})

describe("usage: pages of the session list", () => {
  /** The newest session, in `DIRECTORY` with usage, then `count` sessions of another directory, each updated a minute before the one before. */
  function crowd(service: FakeService, count: number) {
    held(service, "ses_used", { created: T0, directory: DIRECTORY })
    usedAt(service, "ses_used", T0 + 2 * DAY, { input: 5 })
    for (let index = 0; index < count; index += 1) {
      held(service, `ses_${index}`, {
        created: T0,
        directory: OTHER_DIRECTORY,
        updated: T0 + DAY + (count - index) * MINUTE,
      })
    }
  }

  test("stops at the page limit before the period's start, says more, and is partial", async () => {
    const { service, ctx } = messagesSetup()
    crowd(service, MAX_HISTORY_PAGES * HISTORY_PAGE_SIZE + 10)
    const result = await usageRead(ctx, { from: "2026-03-01", to: "2026-03-04", directory: DIRECTORY })
    expect(result).toMatchObject({ more: true, partial: true, totals: { sessions: 1, messages: 1 } })
    expect(result).not.toHaveProperty("unread")
  })

  test("says nothing of more when the list reaches the period's start within the page limit", async () => {
    const { service, ctx } = messagesSetup()
    crowd(service, 3 * HISTORY_PAGE_SIZE)
    const result = await usageRead(ctx, { from: "2026-03-01", to: "2026-03-04", directory: DIRECTORY })
    expect(result).not.toHaveProperty("more")
    expect(result).not.toHaveProperty("partial")
  })
})
