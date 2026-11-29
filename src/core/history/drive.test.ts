import { afterEach, describe, expect, test } from "bun:test"
import { cleanup } from "../run/git.testing"
import { readRun } from "../run/read.testing"
import { startReadOnly, startSetup } from "../run/start.testing"
import { failure } from "../service/read.testing"
import { fakeArchive, fakeChild, fakeEnd, fakeReply, type FakeService } from "../service/testing"
import {
  CALLER,
  DAY,
  HOUR,
  MINUTE,
  ACME,
  GLOBEX,
  OTHER_CALLER,
  T0,
  contentRequests,
  forkedFrom,
  held,
  historySetup,
  idsOf,
  intercept,
  readHistory,
  tokens,
  usageRead,
  usedAt,
} from "./read.testing"

afterEach(cleanup)

const PERIOD = { from: "2026-03-01", to: "2026-03-03" }
const SECOND = 1000
const MESSAGE_PATH = /\/message$/

/** Eight sessions, `ses_0` to `ses_3` made and used on the first day and `ses_4` to `ses_7` on the second, each with one message of `index + 1` tokens by the agent `build`. */
function eightSessions(service: FakeService): void {
  for (let index = 0; index < 8; index += 1) {
    const day = T0 + (index < 4 ? 0 : DAY)
    held(service, `ses_${index}`, { created: day })
    usedAt(service, `ses_${index}`, day + HOUR + index * MINUTE, { input: index + 1 })
  }
}

describe("the history, from a run that was started to what a period used", () => {
  test("a run the caller started is in the history as its own, beside a person's session and another caller's, and only the history reads those two", async () => {
    const setup = await startSetup({ caller: CALLER })
    const { service, ctx } = setup
    service.clock.now = T0
    held(service, "ses_person", { created: T0, title: "A person's work", cost: 0.5 })
    usedAt(service, "ses_person", T0 + HOUR, { input: 10 })
    held(service, "ses_other", { created: T0, caller: OTHER_CALLER, title: "Another run" })
    usedAt(service, "ses_other", T0 + 2 * HOUR, { input: 20 })

    service.clock.now = T0 + 3 * HOUR
    const { session } = await startReadOnly({ role: "plan", brief: "Plan the fix." }, ctx)
    usedAt(service, session, T0 + 4 * HOUR, { input: 7 })
    fakeReply(service, session, "The plan.")
    fakeEnd(service, session, "succeeded")

    expect(await readRun({ method: "get", session }, ctx)).toMatchObject({ state: "completed", result: "The plan." })
    for (const other of ["ses_person", "ses_other"]) {
      expect((await failure(readRun({ method: "get", session: other }, ctx))).code).toBe("not_found")
    }

    const before = contentRequests(service).length
    const listed = await readHistory({ method: "list", ...PERIOD, timezone: "UTC" }, ctx)
    expect(idsOf(listed)).toEqual([session, "ses_other", "ses_person"])
    expect(listed.sessions!.map((entry) => entry.own)).toEqual([true, false, false])
    expect(listed.sessions![0]!.tokens).toEqual(tokens(7))
    for (const entry of listed.sessions!) {
      expect(entry).not.toHaveProperty("title")
      expect(entry).not.toHaveProperty("cost")
    }

    const own = await readHistory({ method: "list", own: true }, ctx)
    expect(idsOf(own)).toEqual([session])
    const titled = await readHistory({ method: "list", titles: true }, ctx)
    const titles = Object.fromEntries(titled.sessions!.map((entry) => [entry.session, entry.title]))
    expect(titles).toMatchObject({ ses_person: "A person's work", ses_other: "Another run" })
    expect(contentRequests(service)).toHaveLength(before)
  })

  test("a period's usage is the same read from the statistics and from the messages, and a filter says which", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_a", { created: T0 - DAY, model: ACME })
    usedAt(service, "ses_a", T0 - DAY + HOUR, { input: 100, model: ACME })
    usedAt(service, "ses_a", T0 + HOUR, { input: 10, model: ACME })
    usedAt(service, "ses_a", T0 + DAY + HOUR, { input: 1, model: ACME })
    service.clock.now = T0 + HOUR
    const child = fakeChild(service, "ses_a")
    usedAt(service, child.id, T0 + 2 * HOUR, { input: 5, model: ACME })
    held(service, "ses_b", { created: T0, model: GLOBEX })
    usedAt(service, "ses_b", T0 + 3 * HOUR, { input: 20, model: GLOBEX })
    usedAt(service, "ses_b", T0 + 4 * HOUR, { input: 2, model: GLOBEX, agent: "review" })

    const byModel = await usageRead(ctx, PERIOD)
    const byKind = await usageRead(ctx, { ...PERIOD, group_by: ["model", "kind"] })
    expect([byModel.source, byKind.source]).toEqual(["statistics", "messages"])
    expect(byModel.totals).toEqual({ sessions: 3, messages: 5, tokens: tokens(38) })
    expect(byKind.totals).toEqual(byModel.totals)
    for (const group of byModel.groups!) {
      const kinds = byKind.groups!.filter((entry) => entry.model === group.model)
      expect(kinds.reduce((sum, entry) => sum + entry.messages, 0)).toBe(group.messages)
      expect(kinds.reduce((sum, entry) => sum + entry.tokens.input, 0)).toBe(group.tokens.input)
    }
    expect(byKind.groups).toContainEqual({ model: "acme/model-1", kind: "subagent", messages: 1, tokens: tokens(5) })

    const byDay = await usageRead(ctx, { ...PERIOD, timezone: "Asia/Tokyo", group_by: ["day"] })
    expect(byDay.source).toBe("statistics")
    expect(byDay.groups).toEqual([
      { day: "2026-03-01", messages: 4, tokens: tokens(37) },
      { day: "2026-03-02", messages: 1, tokens: tokens(1) },
    ])

    const got = await readHistory({ method: "get", session: "ses_a" }, ctx)
    expect(got.session).toMatchObject({ session: "ses_a", tokens: tokens(111) })
    expect(got.subagents).toMatchObject([{ session: child.id, parent: "ses_a", tokens: tokens(5) }])
    const everything = await readHistory({ method: "list", ...PERIOD, timezone: "UTC", kind: "all" }, ctx)
    const lived = everything.sessions!.reduce((sum, entry) => sum + entry.tokens.input, 0)
    expect(lived - byModel.totals!.tokens.input).toBe(100)
  })

  test("a usage read that runs out of time says what it did not read, and a narrower period reads it whole", async () => {
    const { service, runtime, ctx } = historySetup({ waitSeconds: 10 })
    eightSessions(service)
    const byAgent = { ...PERIOD, group_by: ["agent"] }
    const whole = await usageRead(ctx, byAgent)
    expect(whole).toMatchObject({ source: "messages", totals: { sessions: 8, messages: 8, tokens: tokens(36) } })
    expect(whole).not.toHaveProperty("partial")

    intercept(runtime, (url, send) => {
      if (MESSAGE_PATH.test(url.pathname)) service.clock.now += 2 * SECOND
      return send()
    })
    const hurried = await usageRead(ctx, byAgent)
    expect(hurried).toMatchObject({ partial: true, unread: { sessions: 4 }, totals: { sessions: 4, messages: 4 } })
    expect(hurried.totals!.tokens.input).toBeLessThan(36)

    // Each day's sessions were made on that day, so a day's read looks at four of them, which the same time allows.
    const newer = await usageRead(ctx, { ...byAgent, from: "2026-03-02", to: PERIOD.to })
    const older = await usageRead(ctx, { ...byAgent, from: PERIOD.from, to: "2026-03-02" })
    for (const half of [newer, older]) {
      expect(half).not.toHaveProperty("partial")
      expect(half.totals).toMatchObject({ sessions: 4, messages: 4 })
    }
    expect(newer.totals!.tokens.input + older.totals!.tokens.input).toBe(36)
  })

  test("an archived session and a fork are counted once", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_a", { created: T0 })
    usedAt(service, "ses_a", T0 + HOUR, { input: 10 })
    service.clock.now = T0 + 2 * HOUR
    fakeArchive(service, "ses_a")
    held(service, "ses_b", { created: T0 })
    usedAt(service, "ses_b", T0 + 3 * HOUR, { input: 20 })
    service.clock.now = T0 + 4 * HOUR
    const fork = await forkedFrom(service, "ses_b")
    usedAt(service, fork, T0 + 5 * HOUR, { input: 5 })

    const live = await readHistory({ method: "list", ...PERIOD, timezone: "UTC" }, ctx)
    expect(idsOf(live)).toEqual([fork, "ses_b"])
    expect(live.sessions![0]).toMatchObject({ forked_from: "ses_b" })
    const all = await readHistory({ method: "list", ...PERIOD, timezone: "UTC", archived: true }, ctx)
    expect(idsOf(all)).toEqual([fork, "ses_b", "ses_a"])
    expect(all.sessions![2]).toHaveProperty("archived")

    const statistics = await usageRead(ctx, PERIOD)
    const messages = await usageRead(ctx, { ...PERIOD, group_by: ["model", "kind"] })
    expect([statistics.source, messages.source]).toEqual(["statistics", "messages"])
    expect(statistics.totals).toEqual({ sessions: 3, messages: 3, tokens: tokens(35) })
    expect(messages.totals).toEqual(statistics.totals)
  })
})
