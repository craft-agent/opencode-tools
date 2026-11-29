import { describe, expect, test } from "bun:test"
import { ToolError } from "../errors"
import { UNREADABLE_REPLY } from "./errors"
import { sessionOf } from "./reply"
import { historyPageOf, historySessionOf, statisticsOf, usagePageOf } from "./reply.history"

function unreadable(read: () => unknown): void {
  try {
    read()
  } catch (error) {
    expect(error).toBeInstanceOf(ToolError)
    expect((error as ToolError).code).toBe("upstream_error")
    expect((error as ToolError).message).toBe(UNREADABLE_REPLY)
    return
  }
  throw new Error("expected the reply to be unreadable")
}

const counts = { input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } }
const flat = { input: 1, output: 2, reasoning: 3, cache_read: 4, cache_write: 5 }
const session = {
  id: "ses_1",
  projectID: "prj_1",
  agent: "build",
  location: { directory: "/work/project" },
  time: { created: 1, updated: 2 },
  cost: 0.5,
  tokens: counts,
}
const model = { providerID: "acme", id: "model-1" }
const assistant = {
  id: "msg_1",
  type: "assistant",
  time: { created: 10, completed: 11 },
  agent: "build",
  model,
  tokens: counts,
  cost: 0.25,
  content: [{ type: "text", text: "secret words" }],
}

describe("historySessionOf", () => {
  test("gives the totals of a session and when it was archived", () => {
    const read = historySessionOf({ ...session, time: { created: 1, updated: 2, archived: 9 } })
    expect(read.tokens).toEqual(flat)
    expect(read.cost).toBe(0.5)
    expect(read.archived).toBe(9)
    expect(historySessionOf(session).archived).toBeUndefined()
    expect("archived" in historySessionOf(session)).toBe(false)
  })

  test("gives the shared fields as sessionOf does", () => {
    const { tokens, cost, ...shared } = historySessionOf(session)
    expect(tokens).toEqual(flat)
    expect(cost).toBe(0.5)
    expect(shared).toEqual(sessionOf(session))
  })

  test("refuses a session without totals or with a count that is not usable", () => {
    const { tokens: _tokens, ...noTokens } = session
    const { cost: _cost, ...noCost } = session
    const bad: unknown[] = [
      noTokens,
      noCost,
      { ...session, cost: -1 },
      { ...session, cost: "1" },
      { ...session, tokens: { ...counts, input: -1 } },
      { ...session, tokens: { ...counts, output: "2" } },
      { ...session, tokens: { ...counts, cache: { read: 4 } } },
      { ...session, tokens: { ...counts, reasoning: Number.POSITIVE_INFINITY } },
    ]
    for (const reply of bad) unreadable(() => historySessionOf(reply))
  })
})

describe("historyPageOf", () => {
  test("gives the sessions of the page with the next cursor when it is a string", () => {
    const page = historyPageOf({ data: [session, { ...session, id: "ses_2" }], cursor: { next: "c2" } })
    expect(page.sessions.map((entry) => entry.id)).toEqual(["ses_1", "ses_2"])
    expect(page.next).toBe("c2")
  })

  test("gives no next cursor when it is null, absent or empty", () => {
    for (const cursor of [{ next: null }, {}, { next: "" }]) {
      expect("next" in historyPageOf({ data: [session], cursor })).toBe(false)
    }
  })

  test("refuses a page without a cursor or with a bad row", () => {
    unreadable(() => historyPageOf({ data: [session] }))
    unreadable(() => historyPageOf({ data: [{ ...session, cost: undefined }], cursor: {} }))
    unreadable(() => historyPageOf({ cursor: {} }))
  })
})

describe("usagePageOf", () => {
  test("reads assistant rows and nothing of their content", () => {
    expect(usagePageOf({ data: [assistant], cursor: { next: "c3" } })).toEqual({
      messages: [{ created: 10, completed: 11, agent: "build", model, tokens: flat, cost: 0.25 }],
      count: 1,
      next: "c3",
    })
  })

  test("skips other types without reading them, but counts them", () => {
    const page = usagePageOf({
      data: [{ type: "user", text: "hi" }, assistant, { type: "idle", outcome: "succeeded" }, { type: "other" }],
      cursor: { next: null },
    })
    expect(page.messages).toHaveLength(1)
    expect(page.count).toBe(4)
    expect("next" in page).toBe(false)
  })

  test("reads a running message without totals", () => {
    const { tokens: _tokens, cost: _cost, ...running } = { ...assistant, time: { created: 10 } }
    expect(usagePageOf({ data: [running], cursor: {} }).messages).toEqual([{ created: 10, agent: "build", model }])
  })

  test("reads a step its provider refused as ended, with no totals and nothing of its error", () => {
    const { tokens: _tokens, cost: _cost, content: _content, ...rest } = assistant
    const refused = {
      ...rest,
      content: [],
      finish: "error",
      error: { type: "provider.invalid-request", message: "secret refusal" },
    }
    const page = usagePageOf({ data: [refused], cursor: {} })
    expect(page.messages).toEqual([{ created: 10, completed: 11, agent: "build", model }])
    expect(JSON.stringify(page)).not.toContain("secret refusal")
  })

  test("keeps the variant of the model", () => {
    const row = { ...assistant, model: { ...model, variant: "high" } }
    expect(usagePageOf({ data: [row], cursor: {} }).messages[0]?.model).toEqual({ ...model, variant: "high" })
  })

  test("refuses a page without a cursor or with a malformed assistant row", () => {
    const { model: _model, ...noModel } = assistant
    unreadable(() => usagePageOf({ data: [assistant] }))
    unreadable(() => usagePageOf({ data: [noModel], cursor: {} }))
    unreadable(() => usagePageOf({ data: [{ ...assistant, tokens: { ...counts, input: -1 } }], cursor: {} }))
    unreadable(() => usagePageOf({ data: [{ ...assistant, cost: -1 }], cursor: {} }))
    unreadable(() => usagePageOf({ data: [{ id: "x" }], cursor: {} }))
  })
})

describe("statisticsOf", () => {
  const statistics = {
    range: { from: 1, to: 2 },
    sessions: 3,
    subagents: 1,
    prompts: 4,
    steps: 5,
    tokens: counts,
    cost: 0.5,
    tools: { mode: "none" },
    activeDays: 1,
    streak: 1,
    activity: [{ date: "2026-03-01", steps: 5 }],
    models: [
      { model: { ...model, variant: "high" }, steps: 2, tokens: counts, cost: 0.2 },
      { model, steps: 3, tokens: { ...counts, input: 0 }, cost: 0.3 },
    ],
  }

  test("reads the counts, the sums and the sums by model, and nothing else of the reply", () => {
    expect(statisticsOf(statistics)).toEqual({
      sessions: 3,
      subagents: 1,
      steps: 5,
      tokens: flat,
      cost: 0.5,
      models: [
        { model: { ...model, variant: "high" }, steps: 2, tokens: flat, cost: 0.2 },
        { model, steps: 3, tokens: { ...flat, input: 0 }, cost: 0.3 },
      ],
    })
  })

  test("reads a range with no model", () => {
    expect(statisticsOf({ ...statistics, models: [] }).models).toEqual([])
  })

  test("refuses a reply without a field it uses, or with a count or an amount that is not usable", () => {
    const { models: _models, ...noModels } = statistics
    const { subagents: _subagents, ...noSubagents } = statistics
    const [first] = statistics.models
    const bad: unknown[] = [
      undefined,
      {},
      noModels,
      noSubagents,
      { ...statistics, sessions: -1 },
      { ...statistics, subagents: "1" },
      { ...statistics, steps: Number.NaN },
      { ...statistics, cost: -0.5 },
      { ...statistics, tokens: { ...counts, output: -2 } },
      { ...statistics, tokens: { ...counts, cache: { read: 1 } } },
      { ...statistics, models: [{ ...first, steps: -1 }] },
      { ...statistics, models: [{ ...first, cost: "0" }] },
      { ...statistics, models: [{ ...first, tokens: { ...counts, input: -1 } }] },
      { ...statistics, models: [{ ...first, model: { id: "model-1" } }] },
      { ...statistics, models: [{ ...first, model: { ...model, id: "" } }] },
    ]
    for (const reply of bad) unreadable(() => statisticsOf(reply))
  })
})
