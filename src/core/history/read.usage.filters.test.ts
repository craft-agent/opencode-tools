import { describe, expect, test } from "bun:test"
import type { FakeService } from "../service/testing"
import {
  ACME,
  CALLER,
  DAY,
  DIRECTORY,
  GLOBEX,
  HOUR,
  OTHER_CALLER,
  OTHER_DIRECTORY,
  T0,
  held,
  historySetup,
  listRequests,
  usageRead,
  usedAt,
} from "./read.testing"

const PERIOD = { from: "2026-03-01", to: "2026-03-02" }

/** Groups the usage by directory, which tests give one session each. */
const byDirectory = { ...PERIOD, group_by: ["directory"] }

describe("usage: filters by session", () => {
  test("keeps the sessions of a directory and of any directory below it, and no other", async () => {
    const { service, ctx } = historySetup()
    for (const directory of [DIRECTORY, `${DIRECTORY}/sub`, `${DIRECTORY}-2`, OTHER_DIRECTORY]) {
      held(service, `ses_${directory}`, { created: T0, directory })
      usedAt(service, `ses_${directory}`, T0 + HOUR, { input: 1 })
    }
    const result = await usageRead(ctx, { ...byDirectory, directory: DIRECTORY })
    expect(result.groups?.map((group) => group.directory)).toEqual([DIRECTORY, `${DIRECTORY}/sub`])
  })

  test("counts the sessions of every kind when kind is left out, and reads the list with no parent filter", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_root", { created: T0 })
    held(service, "ses_sub", { created: T0, parentID: "ses_root" })
    usedAt(service, "ses_root", T0 + HOUR, { input: 1 })
    usedAt(service, "ses_sub", T0 + 2 * HOUR, { input: 2 })
    const result = await usageRead(ctx, { ...PERIOD, group_by: ["kind"] })
    expect(result.groups?.map((group) => group.kind)).toEqual(["subagent", "root"])
    expect(listRequests(service)[0]!.query).not.toHaveProperty("parentID")
  })

  test.each([
    ["root", ["root"]],
    ["subagent", ["subagent"]],
    ["all", ["subagent", "root"]],
  ])("keeps the %s sessions when asked", async (kind, expected) => {
    const { service, ctx } = historySetup()
    held(service, "ses_root", { created: T0 })
    held(service, "ses_sub", { created: T0, parentID: "ses_root" })
    usedAt(service, "ses_root", T0 + HOUR, { input: 1 })
    usedAt(service, "ses_sub", T0 + 2 * HOUR, { input: 2 })
    const result = await usageRead(ctx, { ...PERIOD, kind, group_by: ["kind"] })
    expect(result.groups?.map((group) => group.kind as string)).toEqual(expected)
  })

  test("asks the service for root sessions only when kind is root, and never filters by archived", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_root", { created: T0 })
    usedAt(service, "ses_root", T0 + HOUR, { input: 1 })
    await usageRead(ctx, { ...PERIOD, kind: "root" })
    await usageRead(ctx, { ...PERIOD, kind: "subagent" })
    const [root, subagent] = listRequests(service)
    expect(root!.query).toHaveProperty("parentID")
    expect(subagent!.query).not.toHaveProperty("parentID")
    expect([root, subagent].every((request) => !("archived" in request!.query))).toBe(true)
  })

  test("keeps only the caller's own runs and their subagents with own", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_mine", { created: T0, caller: CALLER, directory: DIRECTORY })
    held(service, "ses_mine_sub", { created: T0, caller: CALLER, parentID: "ses_mine", directory: "/work/sub" })
    held(service, "ses_theirs", { created: T0, caller: OTHER_CALLER, directory: OTHER_DIRECTORY })
    held(service, "ses_person", { created: T0, directory: "/work/person" })
    for (const id of ["ses_mine", "ses_mine_sub", "ses_theirs", "ses_person"])
      usedAt(service, id, T0 + HOUR, { input: 1 })
    const own = await usageRead(ctx, { ...byDirectory, own: true })
    expect(own.groups?.map((group) => group.directory)).toEqual([DIRECTORY, "/work/sub"])
    expect((await usageRead(ctx, byDirectory)).groups).toHaveLength(4)
  })

  test("counts an archived session: archiving hides a session, it does not undo its work", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_archived", { created: T0, archived: T0 + 2 * HOUR })
    usedAt(service, "ses_archived", T0 + HOUR, { input: 7 })
    const result = await usageRead(ctx, PERIOD)
    expect(result.totals).toMatchObject({ sessions: 1, messages: 1 })
  })
})

describe("usage: filters by message", () => {
  function messages(service: FakeService) {
    held(service, "ses_a", { created: T0, agent: "plan" })
    usedAt(service, "ses_a", T0 + HOUR, { input: 1, agent: "plan", model: ACME })
    usedAt(service, "ses_a", T0 + 2 * HOUR, { input: 2, agent: "build", model: { ...ACME, variant: "high" } })
    usedAt(service, "ses_a", T0 + 3 * HOUR, { input: 4, agent: "build", model: GLOBEX })
  }

  test("keeps the messages an agent wrote, whatever agent the session started with, and only those", async () => {
    const { service, ctx } = historySetup()
    messages(service)
    const result = await usageRead(ctx, { ...PERIOD, agent: "build", group_by: ["agent"] })
    expect(result.groups).toMatchObject([{ agent: "build", messages: 2 }])
    expect(await usageRead(ctx, { ...PERIOD, agent: "bui" })).toMatchObject({ totals: { messages: 0 }, groups: [] })
  })

  test.each([
    ["model-1", 2],
    ["acme/model-1", 2],
    ["acme/model-1#high", 1],
    ["acme/model-1#default", 1],
    ["model-9", 1],
    ["globex/model-1", 0],
    ["model-1#low", 0],
  ])("keeps the messages written on %s: %d of them", async (model, count) => {
    const { service, ctx } = historySetup()
    messages(service)
    expect((await usageRead(ctx, { ...PERIOD, model })).totals).toMatchObject({ messages: count })
  })

  test("applies the agent and the model together, and a session with no message left is not counted", async () => {
    const { service, ctx } = historySetup()
    messages(service)
    held(service, "ses_b", { created: T0 })
    usedAt(service, "ses_b", T0 + 4 * HOUR, { input: 8, agent: "plan", model: GLOBEX })
    const result = await usageRead(ctx, { ...PERIOD, agent: "build", model: "acme/model-1" })
    expect(result.totals).toMatchObject({ sessions: 1, messages: 1, tokens: { input: 2 } })
  })

  test("counts a message of another day only when it is in the period", async () => {
    const { service, ctx } = historySetup()
    messages(service)
    usedAt(service, "ses_a", T0 + DAY + HOUR, { input: 100, agent: "build", model: ACME })
    expect((await usageRead(ctx, { ...PERIOD, agent: "build" })).totals).toMatchObject({ messages: 2 })
  })
})
