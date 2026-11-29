import { describe, expect, spyOn, test } from "bun:test"
import { REQUEST_TIMEOUT_MS } from "../service/connect"
import type { FakeService } from "../service/testing"
import {
  MINUTE,
  HOUR,
  T0,
  held,
  messagesSetup,
  intercept,
  messageRequests,
  readHistory,
  usageRead,
  usedAt,
} from "./read.testing"
import { USAGE_REQUEST_TIMEOUT_MS } from "./read.usage"

const PERIOD = { from: "2026-03-01", to: "2026-03-02" }
const SECOND = 1000

/** `count` sessions, `ses_0` the oldest update, each with one message of `index + 1` tokens. */
function sessions(service: FakeService, count: number): void {
  for (let index = 0; index < count; index += 1) {
    held(service, `ses_${index}`, { created: T0 })
    usedAt(service, `ses_${index}`, T0 + HOUR + index * MINUTE, { input: index + 1 })
  }
}

const isMessageRequest = (url: URL) => /\/message$/.test(url.pathname)

describe("usage: the call's time", () => {
  test("starts no session once less than the reserve is left, counts those it did not start, and succeeds with whole sessions", async () => {
    const { service, runtime, ctx } = messagesSetup({ waitSeconds: 10 })
    sessions(service, 10)
    intercept(runtime, (url, send) => {
      if (isMessageRequest(url)) service.clock.now += 2 * SECOND
      return send()
    })
    const result = await usageRead(ctx, PERIOD)
    expect(result).toMatchObject({
      totals: { sessions: 4, messages: 4, tokens: { input: 7 + 8 + 9 + 10 } },
      partial: true,
      unread: { sessions: 6 },
    })
    expect(result).not.toHaveProperty("more")
  })

  test("starts no session at all when the call has less than the reserve to begin with, and still gives a result", async () => {
    const { service, ctx } = messagesSetup({ waitSeconds: 2 })
    sessions(service, 3)
    const result = await usageRead(ctx, PERIOD)
    expect(messageRequests(service)).toHaveLength(0)
    expect(result).toMatchObject({
      totals: { sessions: 0, messages: 0 },
      groups: [],
      partial: true,
      unread: { sessions: 3 },
    })
  })

  test("counts nothing of a session whose read the call's time ended in the middle of, and says it was not read", async () => {
    const { service, runtime, ctx } = messagesSetup({ waitSeconds: 10 })
    held(service, "ses_long", { created: T0 })
    for (let index = 0; index < 250; index += 1) usedAt(service, "ses_long", T0 + index * MINUTE, { input: 1 })
    intercept(runtime, (url, send) => {
      if (isMessageRequest(url)) service.clock.now += 11 * SECOND
      return send()
    })
    const result = await usageRead(ctx, PERIOD)
    expect(messageRequests(service, "ses_long")).toHaveLength(1)
    expect(result).toMatchObject({ totals: { sessions: 0, messages: 0 }, partial: true, unread: { sessions: 1 } })
  })

  test("gives every request of a usage read the longer limit, and every request of a list the usual one", async () => {
    const timeout = spyOn(AbortSignal, "timeout")
    try {
      const { service, ctx } = messagesSetup()
      sessions(service, 2)
      await usageRead(ctx, PERIOD)
      expect(new Set(timeout.mock.calls.map(([ms]) => ms))).toEqual(new Set([USAGE_REQUEST_TIMEOUT_MS]))
      timeout.mockClear()
      await readHistory({ method: "list" }, ctx)
      expect(new Set(timeout.mock.calls.map(([ms]) => ms))).toEqual(new Set([REQUEST_TIMEOUT_MS]))
    } finally {
      timeout.mockRestore()
    }
  })
})

describe("usage: a session that cannot be read", () => {
  test("is counted as unread, with nothing of its first page, when its second is refused; the other sessions are counted", async () => {
    const { service, runtime, ctx } = messagesSetup()
    held(service, "ses_bad", { created: T0 })
    for (let index = 0; index < 250; index += 1) usedAt(service, "ses_bad", T0 + index * MINUTE, { input: 100 })
    held(service, "ses_good", { created: T0 })
    for (let index = 0; index < 3; index += 1) usedAt(service, "ses_good", T0 + HOUR + index * MINUTE, { input: 1 })
    intercept(runtime, (url, send) =>
      url.pathname.endsWith("/ses_bad/message") && url.searchParams.has("cursor")
        ? Promise.resolve(Response.json({}, { status: 500 }))
        : send(),
    )
    const result = await usageRead(ctx, PERIOD)
    expect(result).toMatchObject({
      totals: { sessions: 1, messages: 3, tokens: { input: 3 } },
      partial: true,
      unread: { sessions: 1 },
    })
    expect(messageRequests(service, "ses_bad")).toHaveLength(1)
  })

  test("is skipped without a word when it was deleted between the list and its read", async () => {
    const { service, runtime, ctx } = messagesSetup()
    sessions(service, 3)
    held(service, "ses_gone", { created: T0, updated: T0 + 10 * HOUR })
    intercept(runtime, async (url, send) => {
      const response = await send()
      if (url.pathname === "/api/session") {
        service.state.sessions = service.state.sessions.filter((session) => session.id !== "ses_gone")
      }
      return response
    })
    const result = await usageRead(ctx, PERIOD)
    expect(result).toMatchObject({ totals: { sessions: 3, messages: 3 } })
    expect(result).not.toHaveProperty("partial")
    expect(result).not.toHaveProperty("unread")
  })

  test("never hides the call's own abort: it ends the call as an abort, not as an unread session", async () => {
    const controller = new AbortController()
    const { service, runtime, ctx } = messagesSetup()
    sessions(service, 3)
    intercept(runtime, (url, send) => {
      if (isMessageRequest(url)) controller.abort()
      return send()
    })
    const error = (await usageRead({ ...ctx, signal: controller.signal }, PERIOD).catch((e: unknown) => e)) as Error
    expect(error.name).toBe("AbortError")
  })
})
