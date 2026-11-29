import { describe, expect, test } from "bun:test"
import type { TokenCounts } from "../service/reply.history"
import { MAX_LISTED } from "../service/schemas"
import {
  GROUP_FIELDS,
  addGroup,
  addMessage,
  addSession,
  addTotals,
  modelValue,
  newTally,
  shownUsage,
  usageOf,
  type CountedMessage,
  type GroupField,
  type SessionGroup,
} from "./usage"

const NO_TOKENS: TokenCounts = { input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0 }
const MARCH_FIRST_NOON = Date.UTC(2026, 2, 1, 12)
const DAY = 86_400_000
const ROOT: SessionGroup = { directory: "/work/project", kind: "root" }
const SUBAGENT: SessionGroup = { directory: "/work/other", kind: "subagent" }

function message(
  init: { tokens?: Partial<TokenCounts> } & Omit<Partial<CountedMessage>, "tokens"> = {},
): CountedMessage {
  const { tokens, ...rest } = init
  return {
    created: MARCH_FIRST_NOON,
    agent: "plan",
    model: { providerID: "acme", id: "model-1" },
    ...rest,
    tokens: { ...NO_TOKENS, ...tokens },
  }
}

function tallyOf(groupBy: GroupField[], messages: [CountedMessage, SessionGroup?][], timezone = "UTC") {
  const tally = newTally(groupBy, timezone)
  for (const [item, session] of messages) addMessage(tally, item, session ?? ROOT)
  return tally
}

describe("usage: grouping", () => {
  test("puts each message whole into the group of its model, without the variant", () => {
    const tally = tallyOf(
      ["model"],
      [
        [message({ tokens: { input: 1 }, model: { providerID: "acme", id: "model-1", variant: "high" } })],
        [message({ tokens: { input: 2 }, model: { providerID: "acme", id: "model-1" } })],
        [message({ tokens: { input: 4 }, model: { providerID: "globex", id: "model-9" } })],
      ],
    )
    const { totals, groups } = usageOf(tally, false)
    expect(groups).toEqual([
      { model: "globex/model-9", messages: 1, tokens: { ...NO_TOKENS, input: 4 } },
      { model: "acme/model-1", messages: 2, tokens: { ...NO_TOKENS, input: 3 } },
    ])
    expect(totals).toEqual({ sessions: 0, messages: 3, tokens: { ...NO_TOKENS, input: 7 } })
  })

  const APART: [GroupField, [CountedMessage, SessionGroup][], string[]][] = [
    [
      "agent",
      [
        [message({ agent: "plan" }), ROOT],
        [message({ agent: "build" }), ROOT],
      ],
      ["build", "plan"],
    ],
    [
      "directory",
      [
        [message(), ROOT],
        [message(), SUBAGENT],
      ],
      ["/work/other", "/work/project"],
    ],
    [
      "kind",
      [
        [message(), SUBAGENT],
        [message(), ROOT],
      ],
      ["root", "subagent"],
    ],
    [
      "day",
      [
        [message({ created: MARCH_FIRST_NOON + DAY }), ROOT],
        [message(), ROOT],
      ],
      ["2026-03-01", "2026-03-02"],
    ],
  ]

  test.each(APART)("groups by %s alone and carries only that field", (field, messages, values) => {
    const { groups } = usageOf(tallyOf([field], messages), false)
    expect(groups.map((group) => Object.keys(group).sort())).toEqual(
      values.map(() => [field, "messages", "tokens"].sort()),
    )
    expect(groups.map((group) => group[field])).toEqual(values)
  })

  test("groups by two fields together, one group for each pair", () => {
    const tally = tallyOf(
      ["model", "agent"],
      [
        [message({ tokens: { input: 1 } })],
        [message({ tokens: { input: 1 }, agent: "build" })],
        [message({ tokens: { input: 1 }, agent: "build" })],
        [message({ tokens: { input: 5 }, model: { providerID: "globex", id: "model-9" } })],
      ],
    )
    expect(usageOf(tally, false).groups).toEqual([
      { model: "globex/model-9", agent: "plan", messages: 1, tokens: { ...NO_TOKENS, input: 5 } },
      { model: "acme/model-1", agent: "build", messages: 2, tokens: { ...NO_TOKENS, input: 2 } },
      { model: "acme/model-1", agent: "plan", messages: 1, tokens: { ...NO_TOKENS, input: 1 } },
    ])
  })

  test("takes the directory and the kind from the session, and the day from the message in the time zone", () => {
    const late = Date.UTC(2026, 2, 1, 16)
    const tally = tallyOf(
      ["directory", "kind", "day"],
      [
        [message({ created: late }), ROOT],
        [message({ created: late }), SUBAGENT],
      ],
      "Asia/Tokyo",
    )
    expect(usageOf(tally, false).groups).toEqual([
      { directory: "/work/other", kind: "subagent", day: "2026-03-02", messages: 1, tokens: NO_TOKENS },
      { directory: "/work/project", kind: "root", day: "2026-03-02", messages: 1, tokens: NO_TOKENS },
    ])
  })

  test("cuts an agent and a model to the limits of a list, on one line", () => {
    const tally = tallyOf(
      ["agent", "model"],
      [[message({ agent: `plan\n${"x".repeat(300)}`, model: { providerID: "acme", id: "m".repeat(300) } })]],
    )
    const [group] = usageOf(tally, false).groups
    expect(group?.agent).toHaveLength(100)
    expect(group?.agent).not.toContain("\n")
    expect(group?.model).toHaveLength(200)
  })

  test("knows every field the schema lists", () => {
    expect(GROUP_FIELDS).toEqual(["model", "agent", "directory", "kind", "day"])
  })
})

describe("usage: order", () => {
  test("puts the days first, oldest first, then the most tokens, then the fields as text", () => {
    const next = MARCH_FIRST_NOON + DAY
    const tally = tallyOf(
      ["day", "agent"],
      [
        [message({ created: next, agent: "build", tokens: { input: 100 } })],
        [message({ created: MARCH_FIRST_NOON, agent: "build", tokens: { input: 1 } })],
        [message({ created: MARCH_FIRST_NOON, agent: "plan", tokens: { cache_write: 1, output: 2 } })],
        [message({ created: MARCH_FIRST_NOON, agent: "scout", tokens: { input: 3 } })],
      ],
    )
    expect(usageOf(tally, false).groups.map(({ day, agent }) => `${day} ${agent}`)).toEqual([
      "2026-03-01 plan",
      "2026-03-01 scout",
      "2026-03-01 build",
      "2026-03-02 build",
    ])
  })

  test("breaks a tie of tokens by the fields as text, so that the order is stable", () => {
    const names = ["scout", "build", "plan"]
    for (const order of [names, [...names].reverse()]) {
      const tally = tallyOf(
        ["agent"],
        order.map((agent) => [message({ agent, tokens: { input: 1 } })]),
      )
      expect(usageOf(tally, false).groups.map((group) => group.agent)).toEqual(["build", "plan", "scout"])
    }
  })

  test("orders by tokens without a day when day is not a field", () => {
    const tally = tallyOf(
      ["agent"],
      [
        [message({ agent: "build", tokens: { input: 1 } })],
        [message({ agent: "plan", tokens: { input: 1, output: 1 } })],
      ],
    )
    expect(usageOf(tally, false).groups.map((group) => group.agent)).toEqual(["plan", "build"])
  })
})

describe("usage: sessions and costs", () => {
  test("counts a session once it joins, only when it had a message, and joins what it held to the groups and the totals", () => {
    const into = newTally(["model"], "UTC")
    const first = tallyOf(["model"], [[message({ tokens: { input: 1 } })], [message({ tokens: { input: 2 } })]])
    const second = tallyOf(["model"], [[message({ tokens: { input: 4 } })]])
    addSession(into, first)
    addSession(into, second)
    addSession(into, newTally(["model"], "UTC"))
    expect(usageOf(into, false)).toEqual({
      totals: { sessions: 2, messages: 3, tokens: { ...NO_TOKENS, input: 7 } },
      groups: [{ model: "acme/model-1", messages: 3, tokens: { ...NO_TOKENS, input: 7 } }],
    })
  })

  test("leaves the cost out unless asked, and then sums what the service wrote, with none counted as 0", () => {
    const tally = tallyOf(["model"], [[message({ cost: 0.5 })], [message()], [message({ cost: 0.25 })]])
    const { totals, groups } = usageOf(tally, true)
    expect(totals.cost).toBe(0.75)
    expect(groups[0]?.cost).toBe(0.75)
    const plain = usageOf(tally, false)
    expect(plain.totals).not.toHaveProperty("cost")
    expect(plain.groups[0]).not.toHaveProperty("cost")
  })

  test("rounds a cost to six decimals, so that floating point error does not show", () => {
    const tally = tallyOf(
      ["model"],
      [[message({ cost: 0.1 })], [message({ cost: 0.2 })], [message({ cost: 0.0000004 })]],
    )
    expect(usageOf(tally, true).totals.cost).toBe(0.3)
  })

  test("gives zeros and no groups for a tally with nothing in it", () => {
    expect(usageOf(newTally(["model"], "UTC"), true)).toEqual({
      totals: { sessions: 0, messages: 0, tokens: NO_TOKENS, cost: 0 },
      groups: [],
    })
  })

  test("counts a message that ended without usage as a message with no tokens and no cost", () => {
    const { tokens: _tokens, ...ended } = message({ completed: MARCH_FIRST_NOON })
    const tally = tallyOf(["model"], [[message({ tokens: { input: 2 }, cost: 0.5 })], [ended]])
    expect(usageOf(tally, true).groups).toEqual([
      { model: "acme/model-1", messages: 2, tokens: { ...NO_TOKENS, input: 2 }, cost: 0.5 },
    ])
    expect(usageOf(tally, true).totals).toMatchObject({ messages: 2 })
    const alone = tallyOf(["model"], [[ended]])
    const joined = newTally(["model"], "UTC")
    addSession(joined, alone)
    expect(usageOf(joined, false).totals).toEqual({ sessions: 1, messages: 1, tokens: NO_TOKENS })
  })

  test("does not change the tokens of a message it was given", () => {
    const counted = message({ tokens: { input: 3 } })
    const tally = tallyOf(["model"], [[counted], [counted]])
    expect(counted.tokens?.input).toBe(3)
    expect(usageOf(tally, false).totals.tokens.input).toBe(6)
  })
})

describe("usage: sums given as they are", () => {
  const sums = (input: number, messages = 1) => ({ messages, tokens: { ...NO_TOKENS, input }, cost: input / 10 })

  test("adds a group's sums to the group its fields name, and to nothing else", () => {
    const tally = newTally(["day", "model"], "UTC")
    addGroup(tally, { day: "2026-03-01", model: "acme/model-1" }, sums(1))
    addGroup(tally, { day: "2026-03-01", model: "acme/model-1" }, sums(2, 2))
    addGroup(tally, { day: "2026-03-02", model: "acme/model-1" }, sums(4))
    const { totals, groups } = usageOf(tally, true)
    expect(groups).toEqual([
      { day: "2026-03-01", model: "acme/model-1", messages: 3, tokens: { ...NO_TOKENS, input: 3 }, cost: 0.3 },
      { day: "2026-03-02", model: "acme/model-1", messages: 1, tokens: { ...NO_TOKENS, input: 4 }, cost: 0.4 },
    ])
    expect(totals).toEqual({ sessions: 0, messages: 0, tokens: NO_TOKENS, cost: 0 })
  })

  test("adds the totals and the sessions as they are given, apart from the groups", () => {
    const tally = newTally(["model"], "UTC")
    addTotals(tally, sums(7, 3), 2)
    addTotals(tally, sums(1), 1)
    expect(usageOf(tally, false)).toEqual({
      totals: { sessions: 3, messages: 4, tokens: { ...NO_TOKENS, input: 8 } },
      groups: [],
    })
  })

  test("does not keep the tokens it was given, which a later sum would change", () => {
    const given = sums(5)
    const tally = newTally(["model"], "UTC")
    addGroup(tally, { model: "acme/model-1" }, given)
    addGroup(tally, { model: "acme/model-1" }, given)
    expect(given.tokens.input).toBe(5)
  })

  test("names a model as a message's group does: provider and id, no variant, on one line and within the limit", () => {
    expect(modelValue({ providerID: "acme", id: "model-1", variant: "high" })).toBe("acme/model-1")
    expect(modelValue({ providerID: "acme", id: `model\n${"x".repeat(300)}` }).length).toBeLessThanOrEqual(200)
    expect(modelValue({ providerID: "acme", id: "model\n1" })).not.toContain("\n")
  })

  test("shows the totals, the groups kept to a list's size and how many there were", () => {
    const tally = newTally(["directory"], "UTC")
    for (let index = 0; index < MAX_LISTED + 5; index += 1) addGroup(tally, { directory: `/d/${index}` }, sums(1))
    addTotals(tally, sums(MAX_LISTED + 5, MAX_LISTED + 5), 1)
    const shown = shownUsage(tally, false)
    expect(shown.groups).toHaveLength(MAX_LISTED)
    expect(shown).toMatchObject({ total: MAX_LISTED + 5, truncated: true, totals: { sessions: 1 } })
    expect(shownUsage(newTally(["model"], "UTC"), false)).toMatchObject({ groups: [], total: 0, truncated: false })
  })
})
