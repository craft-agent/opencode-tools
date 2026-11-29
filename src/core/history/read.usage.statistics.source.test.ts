import { describe, expect, test } from "bun:test"
import { fakeProviderError, fakeSession, type FakeService } from "../service/testing"
import {
  ACME,
  CALLER,
  DAY,
  DIRECTORY,
  GLOBEX,
  HOUR,
  OTHER_CALLER,
  OTHER_DIRECTORY,
  STATS_PATH,
  T0,
  forkedFrom,
  held,
  historySetup,
  intercept,
  messageRequests,
  statsRequests,
  tokens,
  usageRead,
  usedAt,
} from "./read.testing"

const PERIOD = { from: "2026-03-01", to: "2026-03-04" }

/** One session with a step of 3 tokens on the model `acme/model-1`. */
function simple(service: FakeService): void {
  held(service, "ses_a", { created: T0, caller: CALLER })
  usedAt(service, "ses_a", T0 + HOUR, { input: 3, model: ACME, agent: "plan" })
}

describe("usage: where the statistics answer", () => {
  test.each([
    ["kind all", { kind: "all" }],
    ["own false", { own: false }],
    ["model and day as the groups", { group_by: ["day", "model"] }],
  ])("reads from the statistics with %s", async (_name, extra) => {
    const { service, ctx } = historySetup()
    simple(service)
    expect(await usageRead(ctx, { ...PERIOD, ...extra })).toMatchObject({ source: "statistics" })
    expect(messageRequests(service)).toHaveLength(0)
  })

  test.each([
    ["directory", { directory: DIRECTORY }],
    ["kind root", { kind: "root" }],
    ["kind subagent", { kind: "subagent" }],
    ["own", { own: true }],
    ["agent", { agent: "plan" }],
    ["model", { model: "acme/model-1" }],
    ["agent in group_by", { group_by: ["agent"] }],
    ["directory in group_by", { group_by: ["model", "directory"] }],
    ["kind in group_by", { group_by: ["kind", "day"] }],
  ])("reads from the messages with %s, and asks the statistics nothing", async (_name, extra) => {
    const { service, ctx } = historySetup()
    simple(service)
    expect(await usageRead(ctx, { ...PERIOD, ...extra })).toMatchObject({ source: "messages" })
    expect(statsRequests(service)).toHaveLength(0)
  })
})

describe("usage: a read that falls back to the messages", () => {
  test.each([["model"], ["day"], ["day", "model"]])(
    "reads a service without the statistics from the messages, grouped by %p",
    async (...groupBy) => {
      const { service, ctx } = historySetup({ state: { statsRefused: true } })
      simple(service)
      const result = await usageRead(ctx, { ...PERIOD, group_by: groupBy })
      expect(result).toMatchObject({ source: "messages", totals: { sessions: 1, messages: 1, tokens: tokens(3) } })
      expect(result).not.toHaveProperty("partial")
      expect(statsRequests(service)).toHaveLength(1)
      expect(messageRequests(service, "ses_a")).toHaveLength(1)
    },
  )

  test("reads from the messages when the first request failed in any other way, a reply that cannot be read included", async () => {
    for (const reply of [Response.json({}, { status: 500 }), Response.json({ data: { steps: "many" } })]) {
      const { service, ctx } = historySetup()
      simple(service)
      service.failNext(STATS_PATH, reply)
      expect(await usageRead(ctx, PERIOD)).toMatchObject({ source: "messages", totals: { messages: 1 } })
      expect(statsRequests(service)).toHaveLength(1)
    }
  })

  test("gives the error of the messages' own first request when the service fails in general", async () => {
    const { service, ctx } = historySetup()
    simple(service)
    service.failNext(STATS_PATH, Response.json({}, { status: 500 }))
    service.failNext("/api/session", Response.json({}, { status: 500 }))
    await expect(usageRead(ctx, PERIOD)).rejects.toMatchObject({ code: "upstream_error" })
    expect(messageRequests(service)).toHaveLength(0)
  })

  test("is ended by the call's own abort, which is not a failure to fall back from", async () => {
    const controller = new AbortController()
    const { service, runtime, ctx } = historySetup()
    simple(service)
    intercept(runtime, (url, send) => {
      if (url.pathname === STATS_PATH) controller.abort()
      return send()
    })
    const error = (await usageRead({ ...ctx, signal: controller.signal }, PERIOD).catch((e: unknown) => e)) as Error
    expect(error.name).toBe("AbortError")
    expect(messageRequests(service)).toHaveLength(0)
  })
})

/**
 * Five sessions held by two callers in two directories: a root with a subagent, another caller's root, a fork with a step of
 * its own, and a fork with none; on four models and variants, with cache and reasoning tokens and costs, and a step that failed.
 */
function busy(service: FakeService): void {
  held(service, "ses_a", { created: T0, caller: CALLER })
  held(service, "ses_b", { created: T0, caller: OTHER_CALLER, directory: OTHER_DIRECTORY })
  held(service, "ses_c", { created: T0, caller: CALLER, parentID: "ses_a" })
  usedAt(service, "ses_a", T0 + HOUR, { input: 10, output: 2, cost: 0.1, model: ACME })
  usedAt(service, "ses_a", T0 + 2 * HOUR, { input: 20, cacheRead: 3, cost: 0.2, model: { ...ACME, variant: "high" } })
  usedAt(service, "ses_c", T0 + 3 * HOUR, { input: 5, reasoning: 6, model: ACME })
  usedAt(service, "ses_a", T0 + DAY + HOUR, { input: 7, cost: 0.05, model: GLOBEX })
  usedAt(service, "ses_b", T0 + DAY + 2 * HOUR, { input: 1, cacheWrite: 4, model: { ...GLOBEX, variant: "low" } })
  service.clock.now = T0 + DAY + 3 * HOUR
  fakeProviderError(service, "ses_b", { type: "provider.invalid-request", message: "refused" })
}

/** Forks the busy sessions once all is done, as a person does: one fork takes a step of its own, one takes none. */
async function forked(service: FakeService): Promise<void> {
  service.clock.now = T0 + DAY + 4 * HOUR
  const fork = await forkedFrom(service, "ses_a")
  await forkedFrom(service, "ses_c")
  usedAt(service, fork, T0 + DAY + 5 * HOUR, { input: 100, model: ACME })
  service.clock.now = T0 + 5 * DAY
}

describe("usage: the same period read both ways", () => {
  const GROUPS = [["model"], ["day"], ["day", "model"], ["model", "day"]]

  test.each(GROUPS)(
    "gives the same totals and groups from the statistics as from the messages, grouped by %p",
    async (...groupBy) => {
      const { service, ctx } = historySetup()
      busy(service)
      await forked(service)
      const call = { ...PERIOD, costs: true, group_by: groupBy }
      const fromStatistics = await usageRead(ctx, call)
      service.state.statsRefused = true
      const fromMessages = await usageRead(ctx, call)
      expect([fromStatistics.source, fromMessages.source]).toEqual(["statistics", "messages"])
      expect(fromStatistics.totals).toEqual(fromMessages.totals)
      expect(fromStatistics.groups).toEqual(fromMessages.groups)
      expect(fromMessages.totals).toMatchObject({ sessions: 4, messages: 7, tokens: { input: 143 } })
      expect([fromStatistics.total, fromStatistics.truncated]).toEqual([fromMessages.total, fromMessages.truncated])
    },
  )

  test("differs in the sessions only when one took a prompt and nothing else, which the statistics count", async () => {
    const { service, ctx } = historySetup()
    busy(service)
    await forked(service)
    held(service, "ses_asked", { created: T0, updated: T0 + 2 * HOUR })
    fakeSession(service, "ses_asked").messages.push({
      id: "msg_1",
      time: { created: T0 + HOUR },
      type: "user",
      text: "hi",
    })
    const fromStatistics = await usageRead(ctx, PERIOD)
    service.state.statsRefused = true
    const fromMessages = await usageRead(ctx, PERIOD)
    expect(fromMessages.totals?.sessions).toBe(4)
    expect(fromStatistics.totals).toEqual({ ...fromMessages.totals, sessions: 5 } as never)
    expect(fromStatistics.groups).toEqual(fromMessages.groups)
  })
})
