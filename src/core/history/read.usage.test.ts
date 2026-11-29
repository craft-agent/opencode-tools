import { describe, expect, test } from "bun:test"
import { MAX_LISTED } from "../service/schemas"
import type { FakeService } from "../service/testing"
import {
  ACME,
  CALLER,
  DAY,
  DIRECTORY,
  GLOBEX,
  HOUR,
  NO_TOKENS,
  OTHER_CALLER,
  OTHER_DIRECTORY,
  T0,
  held,
  messagesSetup,
  tokens,
  usageRead,
  usedAt,
} from "./read.testing"

const PERIOD = { from: "2026-03-01", to: "2026-03-03" }

/**
 * Three sessions, five messages: the caller's root session `ses_a` in `DIRECTORY` (acme/model-1 `plan` 10 tokens,
 * globex/model-9 `build` 20), another caller's root session `ses_b` in `OTHER_DIRECTORY` (acme/model-1 `scout` 1, on the
 * next day) and a subagent `ses_c` of `ses_a` (acme/model-1 `scout` 5).
 */
function fixture(service: FakeService): void {
  held(service, "ses_a", { created: T0, caller: CALLER })
  held(service, "ses_b", { created: T0, caller: OTHER_CALLER, directory: OTHER_DIRECTORY })
  held(service, "ses_c", { created: T0, caller: CALLER, parentID: "ses_a" })
  usedAt(service, "ses_a", T0 + HOUR, { input: 10, model: ACME, agent: "plan" })
  usedAt(service, "ses_a", T0 + 2 * HOUR, { input: 20, model: GLOBEX, agent: "build" })
  usedAt(service, "ses_c", T0 + 3 * HOUR, { input: 5, model: ACME, agent: "scout" })
  usedAt(service, "ses_b", T0 + DAY + HOUR, { input: 1, model: ACME, agent: "scout" })
  service.clock.now = T0 + 2 * DAY
}

describe("usage: totals and groups", () => {
  test("counts a session's assistant messages whole, under the model they were written on", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_a", { created: T0 })
    usedAt(service, "ses_a", T0 + HOUR, {
      input: 10,
      output: 4,
      reasoning: 3,
      cacheRead: 2,
      cacheWrite: 1,
      model: ACME,
    })
    usedAt(service, "ses_a", T0 + 2 * HOUR, { input: 5, model: ACME })
    const all = { input: 15, output: 4, reasoning: 3, cache_read: 2, cache_write: 1 }
    expect(await usageRead(ctx, PERIOD)).toEqual({
      method: "usage",
      service_started: false,
      period: { from: "2026-03-01T00:00:00Z", to: "2026-03-03T00:00:00Z", timezone: "UTC" },
      source: "messages",
      group_by: ["model"],
      totals: { sessions: 1, messages: 2, tokens: all },
      groups: [{ model: "acme/model-1", messages: 2, tokens: all }],
      total: 1,
      truncated: false,
    })
  })

  test("adds up the sessions of several callers, directories and kinds", async () => {
    const { service, ctx } = messagesSetup()
    fixture(service)
    const result = await usageRead(ctx, { ...PERIOD, group_by: ["model"] })
    expect(result.totals).toEqual({ sessions: 3, messages: 4, tokens: tokens(36) })
    expect(result.groups).toEqual([
      { model: "globex/model-9", messages: 1, tokens: tokens(20) },
      { model: "acme/model-1", messages: 3, tokens: tokens(16) },
    ])
    expect(result).not.toHaveProperty("partial")
  })

  test("splits a session whose messages are on two models and by two agents, and groups by both", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_a", { created: T0 })
    usedAt(service, "ses_a", T0 + HOUR, { input: 1, model: ACME, agent: "plan" })
    usedAt(service, "ses_a", T0 + 2 * HOUR, { input: 2, model: ACME, agent: "build" })
    usedAt(service, "ses_a", T0 + 3 * HOUR, { input: 4, model: GLOBEX, agent: "build" })
    const result = await usageRead(ctx, { ...PERIOD, group_by: ["model", "agent"] })
    expect(result.groups).toEqual([
      { model: "globex/model-9", agent: "build", messages: 1, tokens: tokens(4) },
      { model: "acme/model-1", agent: "build", messages: 1, tokens: tokens(2) },
      { model: "acme/model-1", agent: "plan", messages: 1, tokens: tokens(1) },
    ])
    expect(result.totals).toMatchObject({ sessions: 1, messages: 3 })
  })

  test("takes the model without its variant, so that two variants are one group", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_a", { created: T0 })
    usedAt(service, "ses_a", T0 + HOUR, { input: 1, model: { ...ACME, variant: "high" } })
    usedAt(service, "ses_a", T0 + 2 * HOUR, { input: 1, model: { ...ACME, variant: "low" } })
    expect((await usageRead(ctx, PERIOD)).groups).toEqual([{ model: "acme/model-1", messages: 2, tokens: tokens(2) }])
  })

  const BY_FIELD = [
    [
      "model",
      [
        { model: "globex/model-9", messages: 1, tokens: tokens(20) },
        { model: "acme/model-1", messages: 3, tokens: tokens(16) },
      ],
    ],
    [
      "agent",
      [
        { agent: "build", messages: 1, tokens: tokens(20) },
        { agent: "plan", messages: 1, tokens: tokens(10) },
        { agent: "scout", messages: 2, tokens: tokens(6) },
      ],
    ],
    [
      "directory",
      [
        { directory: DIRECTORY, messages: 3, tokens: tokens(35) },
        { directory: OTHER_DIRECTORY, messages: 1, tokens: tokens(1) },
      ],
    ],
    [
      "kind",
      [
        { kind: "root", messages: 3, tokens: tokens(31) },
        { kind: "subagent", messages: 1, tokens: tokens(5) },
      ],
    ],
    [
      "day",
      [
        { day: "2026-03-01", messages: 3, tokens: tokens(35) },
        { day: "2026-03-02", messages: 1, tokens: tokens(1) },
      ],
    ],
  ] as const

  test.each(BY_FIELD)("groups by %s alone, and each group carries only that field", async (field, groups) => {
    const { service, ctx } = messagesSetup()
    fixture(service)
    const result = await usageRead(ctx, { ...PERIOD, group_by: [field] })
    expect(result.group_by).toEqual([field])
    expect(result.groups).toEqual(groups as never)
    expect(result.totals).toEqual({ sessions: 3, messages: 4, tokens: tokens(36) })
  })

  test("orders the days oldest first, and within a day the groups with the most tokens first", async () => {
    const { service, ctx } = messagesSetup()
    fixture(service)
    const result = await usageRead(ctx, { ...PERIOD, group_by: ["day", "model"] })
    expect(result.groups?.map(({ day, model }) => `${day} ${model}`)).toEqual([
      "2026-03-01 globex/model-9",
      "2026-03-01 acme/model-1",
      "2026-03-02 acme/model-1",
    ])
  })

  test("gives zeros, no groups and no error for a period with nothing in it", async () => {
    const { service, ctx } = messagesSetup()
    fixture(service)
    const result = await usageRead(ctx, { from: "2026-04-01", to: "2026-04-02" })
    expect(result).toMatchObject({ totals: { sessions: 0, messages: 0, tokens: NO_TOKENS }, groups: [], total: 0 })
    expect(result).not.toHaveProperty("partial")
    expect(result).not.toHaveProperty("unread")
  })
})

describe("usage: costs", () => {
  test("leaves costs out unless asked for", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_a", { created: T0 })
    usedAt(service, "ses_a", T0 + HOUR, { input: 1, cost: 0.5 })
    const result = await usageRead(ctx, PERIOD)
    expect(result.totals).not.toHaveProperty("cost")
    expect(result.groups?.[0]).not.toHaveProperty("cost")
  })

  test("sums the costs as the service wrote them and rounds the sums to six decimals", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_a", { created: T0 })
    held(service, "ses_b", { created: T0 })
    usedAt(service, "ses_a", T0 + HOUR, { input: 1, cost: 0.1, model: ACME })
    usedAt(service, "ses_b", T0 + 2 * HOUR, { input: 1, cost: 0.2, model: ACME })
    usedAt(service, "ses_b", T0 + 3 * HOUR, { input: 1, cost: 0.0000004, model: GLOBEX })
    const result = await usageRead(ctx, { ...PERIOD, costs: true })
    expect(result.totals?.cost).toBe(0.3)
    expect(result.groups?.map(({ model, cost }) => [model, cost])).toEqual([
      ["acme/model-1", 0.3],
      ["globex/model-9", 0],
    ])
  })
})

describe("usage: what a result holds", () => {
  test("holds nothing of a message's content", async () => {
    const { service, ctx } = messagesSetup()
    held(service, "ses_a", { created: T0, title: "marker-title-71" })
    const message = usedAt(service, "ses_a", T0 + HOUR, { input: 1 })
    message.content.push({ type: "text", text: "marker-text-42" })
    const result = JSON.stringify(await usageRead(ctx, PERIOD))
    expect(result).not.toContain("marker-text-42")
    expect(result).not.toContain("marker-title-71")
  })

  test("cuts the groups to the size of a list and says so, while the totals still count everything", async () => {
    const { service, ctx } = messagesSetup()
    const count = MAX_LISTED + 20
    for (let index = 0; index < count; index += 1) {
      held(service, `ses_${index}`, { created: T0, directory: `/d/${index}` })
      usedAt(service, `ses_${index}`, T0 + HOUR, { input: 1 })
    }
    const result = await usageRead(ctx, { ...PERIOD, group_by: ["directory"] })
    expect(result.groups).toHaveLength(MAX_LISTED)
    expect(result).toMatchObject({ total: count, truncated: true, totals: { sessions: count, messages: count } })
    expect(result).not.toHaveProperty("partial")
  })
})
