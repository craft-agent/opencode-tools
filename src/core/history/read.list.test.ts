import { describe, expect, test } from "bun:test"
import { failure } from "../service/read.testing"
import { fakeChild, type FakeService } from "../service/testing"
import { MAX_DAYS } from "./period"
import {
  CALLER,
  DIRECTORY,
  OTHER_CALLER,
  OTHER_DIRECTORY,
  contentRequests,
  held,
  historySetup,
  idsOf,
  listRequests,
  readHistory,
} from "./read.testing"

const list = (ctx: Parameters<typeof readHistory>[1], extra: Record<string, unknown> = {}) =>
  readHistory({ method: "list", ...extra }, ctx)

/** Three root sessions of different directories and makers, newest update first: mine, another caller's, a person's. */
function people(service: FakeService) {
  held(service, "ses_mine", { caller: CALLER, updated: 4 })
  held(service, "ses_theirs", { caller: OTHER_CALLER, directory: OTHER_DIRECTORY, updated: 3 })
  held(service, "ses_person", { updated: 2 })
  held(service, "ses_mine_elsewhere", { caller: CALLER, directory: OTHER_DIRECTORY, updated: 1 })
}

describe("list: whose sessions", () => {
  test("lists the sessions of every directory, of another caller and of none, newest update first, each saying whether it is the caller's", async () => {
    const { service, ctx } = historySetup()
    people(service)
    const result = await list(ctx)
    expect(result.sessions!.map((entry) => [entry.session, entry.own, entry.directory])).toEqual([
      ["ses_mine", true, DIRECTORY],
      ["ses_theirs", false, OTHER_DIRECTORY],
      ["ses_person", false, DIRECTORY],
      ["ses_mine_elsewhere", true, OTHER_DIRECTORY],
    ])
    expect(result).toMatchObject({ method: "list", service_started: false, total: 4, offset: 0, truncated: false })
    expect(result).not.toHaveProperty("next_offset")
    expect(result).not.toHaveProperty("more")
    expect(result).not.toHaveProperty("period")
  })

  test("gives each session's identity, agent, model, times and totals", async () => {
    const { service, ctx } = historySetup()
    const session = held(service, "ses_a", {
      caller: CALLER,
      agent: "plan",
      model: { providerID: "acme", id: "model-1", variant: "high" },
      created: Date.UTC(2026, 2, 1, 10, 0, 0, 900),
      updated: Date.UTC(2026, 2, 1, 11, 30),
    })
    session.tokens = { input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } }
    expect((await list(ctx)).sessions).toEqual([
      {
        session: "ses_a",
        own: true,
        directory: DIRECTORY,
        agent: "plan",
        model: "acme/model-1#high",
        created: "2026-03-01T10:00:00Z",
        updated: "2026-03-01T11:30:00Z",
        tokens: { input: 1, output: 2, reasoning: 3, cache_read: 4, cache_write: 5 },
      },
    ])
  })

  test("says nothing of a title or a cost unless asked, and gives each when asked", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_a", { title: "Review", cost: 0.25 })
    held(service, "ses_b", { updated: 0 })
    const [plain] = (await list(ctx)).sessions!
    expect(plain).not.toHaveProperty("title")
    expect(plain).not.toHaveProperty("cost")
    const asked = (await list(ctx, { titles: true, costs: true })).sessions!
    expect(asked[0]).toMatchObject({ title: "Review", cost: 0.25 })
    expect(asked[1]).not.toHaveProperty("title")
    expect(asked[1]).toMatchObject({ cost: 0 })
  })

  test("returns no message, metadata or permission of any session, titles and costs asked for", async () => {
    const { service, ctx } = historySetup()
    const session = held(service, "ses_a", { caller: OTHER_CALLER, title: "Review", permissions: [] })
    session.metadata = { ...session.metadata, note: "MARKER-METADATA" }
    session.permissions = [{ action: "bash", resource: "MARKER-RESOURCE", effect: "allow" }]
    session.messages.push({ id: "msg_1", time: { created: 1 }, type: "user", text: "MARKER-MESSAGE" })
    const result = await list(ctx, { titles: true, costs: true, kind: "all", archived: true })
    expect(result.sessions).toHaveLength(1)
    expect(JSON.stringify(result)).not.toContain("MARKER")
    expect(JSON.stringify(result)).not.toContain("opencode-tools")
    expect(contentRequests(service)).toEqual([])
  })
})

describe("list: the filters, each alone", () => {
  test("directory keeps the sessions of that directory and of one below it, not a sibling whose name starts the same", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_here", { directory: "/work/project", updated: 4 })
    held(service, "ses_below", { directory: "/work/project/packages/a", updated: 3 })
    held(service, "ses_sibling", { directory: "/work/project-2", updated: 2 })
    held(service, "ses_parent", { directory: "/work", updated: 1 })
    expect(idsOf(await list(ctx, { directory: "/work/project" }))).toEqual(["ses_here", "ses_below"])
    expect(idsOf(await list(ctx, { directory: "/work/project/" }))).toEqual(["ses_here", "ses_below"])
    expect(idsOf(await list(ctx, { directory: "/work/gone" }))).toEqual([])
  })

  test("directory is a filter: it is not sent to the service, and not defaulted to the working directory", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_a", { directory: "/work/elsewhere" })
    expect(idsOf(await list(ctx))).toEqual(["ses_a"])
    await list(ctx, { directory: "/work/elsewhere" })
    expect(listRequests(service).every((request) => !("directory" in request.query))).toBe(true)
  })

  test("agent keeps the sessions whose agent is exactly the one given", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_plan", { agent: "plan", updated: 3 })
    held(service, "ses_planner", { agent: "planner", updated: 2 })
    held(service, "ses_none", { updated: 1 })
    expect(idsOf(await list(ctx, { agent: "plan" }))).toEqual(["ses_plan"])
  })

  test("model keeps the sessions on it, with the provider or without, and with a variant the variant must match", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_high", { model: { providerID: "acme", id: "model-1", variant: "high" }, updated: 4 })
    held(service, "ses_low", { model: { providerID: "acme", id: "model-1", variant: "low" }, updated: 3 })
    held(service, "ses_other", { model: { providerID: "acme", id: "model-2", variant: "high" }, updated: 2 })
    held(service, "ses_none", { updated: 1 })
    const ids = async (model: string) => idsOf(await list(ctx, { model }))
    expect(await ids("acme/model-1")).toEqual(["ses_high", "ses_low"])
    expect(await ids("model-1")).toEqual(["ses_high", "ses_low"])
    expect(await ids("model-1#high")).toEqual(["ses_high"])
    expect(await ids("acme/model-1#low")).toEqual(["ses_low"])
    expect(await ids("acme/model")).toEqual([])
    expect(await ids("other/model-1")).toEqual([])
  })

  test("kind is root unless it says subagent or all", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_root", { caller: CALLER, updated: 2 })
    const child = fakeChild(service, "ses_root")
    child.time.updated = 1
    expect(idsOf(await list(ctx))).toEqual(["ses_root"])
    expect(idsOf(await list(ctx, { kind: "root" }))).toEqual(["ses_root"])
    expect(idsOf(await list(ctx, { kind: "subagent" }))).toEqual([child.id])
    expect(idsOf(await list(ctx, { kind: "all" }))).toEqual(["ses_root", child.id])
    const [entry] = (await list(ctx, { kind: "subagent" })).sessions!
    expect(entry).toMatchObject({ parent: "ses_root", own: true })
  })

  test("own keeps the caller's runs and their subagents, and no one else's", async () => {
    const { service, ctx } = historySetup()
    people(service)
    const child = fakeChild(service, "ses_mine")
    child.time.updated = 0
    expect(idsOf(await list(ctx, { own: true }))).toEqual(["ses_mine", "ses_mine_elsewhere"])
    expect(idsOf(await list(ctx, { own: true, kind: "all" }))).toEqual(["ses_mine", "ses_mine_elsewhere", child.id])
    expect(idsOf(await list(ctx, { own: false }))).toHaveLength(4)
  })

  test("archived sessions are left out unless archived is true, and then say when they were archived", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_live", { updated: 2 })
    held(service, "ses_archived", { updated: 1, archived: Date.UTC(2026, 2, 1, 8) })
    expect(idsOf(await list(ctx))).toEqual(["ses_live"])
    expect(idsOf(await list(ctx, { archived: false }))).toEqual(["ses_live"])
    const result = await list(ctx, { archived: true })
    expect(idsOf(result)).toEqual(["ses_live", "ses_archived"])
    expect(result.sessions![1]!.archived).toBe("2026-03-01T08:00:00Z")
    expect(result.sessions![0]).not.toHaveProperty("archived")
  })

  test("asks the service for root sessions that are not archived, 200 at a time, and for nothing more", async () => {
    const { service, ctx } = historySetup()
    await list(ctx)
    await list(ctx, { kind: "all", archived: true })
    const [byDefault, wide] = listRequests(service).map((request) => request.query)
    expect(byDefault).toEqual({ limit: "200", parentID: "null", archived: "false" })
    expect(wide).toEqual({ limit: "200" })
  })

  test("every filter given has to hold", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_a", { agent: "plan", caller: CALLER, directory: "/work/project/a", updated: 2 })
    held(service, "ses_b", { agent: "plan", caller: OTHER_CALLER, directory: "/work/project/b", updated: 1 })
    expect(idsOf(await list(ctx, { agent: "plan", directory: "/work/project", own: true }))).toEqual(["ses_a"])
  })
})

describe("list: the arguments", () => {
  const refused: [string, Record<string, unknown>][] = [
    ["a relative directory", { directory: "work/project" }],
    ["days with from", { days: 3, from: "2026-03-01" }],
    ["days with to", { days: 3, to: "2026-03-01" }],
    ["a from that is not a date", { from: "yesterday" }],
    ["a date that does not exist", { to: "2026-02-30" }],
    ["a period that ends before it starts", { from: "2026-03-02", to: "2026-03-01" }],
    ["a time zone that does not exist", { from: "2026-03-01", timezone: "Nowhere/Land" }],
    ["no days", { days: 0 }],
    ["a fraction of a day", { days: 1.5 }],
    ["too many days", { days: MAX_DAYS + 1 }],
    ["a negative offset", { offset: -1 }],
    ["an unknown kind", { kind: "everything" }],
  ]

  test.each(refused)("%s: invalid_argument, and no request to the service", async (_name, extra) => {
    const { service, runtime, ctx } = historySetup({ running: false })
    const error = await failure(readHistory({ method: "list", ...extra }, ctx))
    expect(error.code).toBe("invalid_argument")
    expect(service.requests).toEqual([])
    expect(runtime.started).toEqual([])
  })
})
