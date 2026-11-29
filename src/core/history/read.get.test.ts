import { describe, expect, test } from "bun:test"
import { SESSION_NOT_FOUND } from "../service/errors"
import { failure } from "../service/read.testing"
import { MAX_LISTED } from "../service/schemas"
import { fakeChild } from "../service/testing"
import { HISTORY_PAGE_SIZE, MAX_TREE_SESSIONS } from "./read.schemas"
import {
  CALLER,
  DIRECTORY,
  MINUTE,
  OTHER_CALLER,
  T0,
  contentRequests,
  held,
  historySetup,
  listRequests,
  readHistory,
} from "./read.testing"

const get = (ctx: Parameters<typeof readHistory>[1], session: string, extra: Record<string, unknown> = {}) =>
  readHistory({ method: "get", session, ...extra }, ctx)

/** A session of the caller with two subagents and a grandchild, created in the order grandchild, second, first. */
function tree(service: Parameters<typeof held>[0]) {
  held(service, "ses_root", { caller: CALLER, created: T0, updated: T0 + 9 * MINUTE, title: "Root", cost: 1 })
  const first = fakeChild(service, "ses_root")
  const second = fakeChild(service, "ses_root")
  const grandchild = fakeChild(service, first.id)
  first.time.created = T0 + 3 * MINUTE
  second.time.created = T0 + MINUTE
  grandchild.time.created = T0 + 2 * MINUTE
  return { first, second, grandchild }
}

describe("get: a session and its subagents", () => {
  test("reads the session and every session below it at any depth, oldest created first, each with its parent", async () => {
    const { service, ctx } = historySetup()
    const { first, second, grandchild } = tree(service)
    const result = await get(ctx, "ses_root")
    expect(result).toMatchObject({ method: "get", service_started: false, total: 3, truncated: false })
    expect(result.session).toMatchObject({ session: "ses_root", own: true, directory: DIRECTORY })
    expect(result.session).not.toHaveProperty("parent")
    expect(result.subagents!.map((entry) => [entry.session, entry.parent, entry.own])).toEqual([
      [second.id, "ses_root", true],
      [grandchild.id, first.id, true],
      [first.id, "ses_root", true],
    ])
    expect(result).not.toHaveProperty("more")
  })

  test("asks the service for the children of each session of the tree in turn, 200 at a time, and reads no content", async () => {
    const { service, ctx } = historySetup()
    const { first, second, grandchild } = tree(service)
    await get(ctx, "ses_root")
    const asked = listRequests(service)
    expect(asked.map((request) => request.query.parentID).sort()).toEqual(
      ["ses_root", first.id, second.id, grandchild.id].sort(),
    )
    expect(asked.every((request) => request.query.limit === String(HISTORY_PAGE_SIZE))).toBe(true)
    expect(contentRequests(service)).toEqual([])
  })

  test("reads the session of another caller, and a person's own, and says they are not the caller's", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_theirs", { caller: OTHER_CALLER })
    held(service, "ses_person")
    expect((await get(ctx, "ses_theirs")).session).toMatchObject({ session: "ses_theirs", own: false })
    expect((await get(ctx, "ses_person")).session).toMatchObject({ session: "ses_person", own: false })
  })

  test("reads a subagent's session as its own tree, with its parent named", async () => {
    const { service, ctx } = historySetup()
    const { first, grandchild } = tree(service)
    const result = await get(ctx, first.id)
    expect(result.session).toMatchObject({ session: first.id, parent: "ses_root" })
    expect(result.subagents!.map((entry) => entry.session)).toEqual([grandchild.id])
  })

  test("says a session the service does not hold is not found, without looking for its subagents", async () => {
    const { service, ctx } = historySetup()
    const error = await failure(get(ctx, "ses_none"))
    expect(error.code).toBe("not_found")
    expect(error.message).toBe(SESSION_NOT_FOUND)
    expect(listRequests(service)).toEqual([])
  })

  test("gives a session with nothing below it an empty list", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_alone")
    expect(await get(ctx, "ses_alone")).toMatchObject({ subagents: [], total: 0, truncated: false })
  })

  test("follows a session only once, however the parents of the service's sessions are written", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_a", { parentID: "ses_b" })
    held(service, "ses_b", { parentID: "ses_a" })
    const result = await get(ctx, "ses_a")
    expect(result.subagents!.map((entry) => entry.session)).toEqual(["ses_b"])
    expect(listRequests(service)).toHaveLength(2)
  })
})

describe("get: titles, costs and size", () => {
  test("add a title and a cost to the session and its subagents only when asked", async () => {
    const { service, ctx } = historySetup()
    const { second } = tree(service)
    second.title = "Child"
    second.cost = 0.5
    const plain = await get(ctx, "ses_root")
    for (const entry of [plain.session!, ...plain.subagents!]) {
      expect(entry).not.toHaveProperty("title")
      expect(entry).not.toHaveProperty("cost")
    }
    const asked = await get(ctx, "ses_root", { titles: true, costs: true })
    expect(asked.session).toMatchObject({ title: "Root", cost: 1 })
    expect(asked.subagents![0]).toMatchObject({ session: second.id, title: "Child", cost: 0.5 })
    expect(asked.subagents![1]).not.toHaveProperty("title")
    expect(asked.subagents![1]).toMatchObject({ cost: 0 })
  })

  test("stops at MAX_TREE_SESSIONS sessions found, says more, and cuts what it returns to the size limit", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_root", { directory: "/w" })
    for (let index = 0; index < MAX_TREE_SESSIONS + 5; index += 1) {
      held(service, `ses_${String(index).padStart(4, "0")}`, { directory: "/w", parentID: "ses_root", updated: index })
    }
    const result = await get(ctx, "ses_root")
    expect(listRequests(service)).toHaveLength(1)
    expect(result).toMatchObject({ more: true, total: MAX_TREE_SESSIONS, truncated: true })
    expect(result.subagents!.length).toBeGreaterThan(0)
    expect(result.subagents!.length).toBeLessThanOrEqual(MAX_LISTED)
  })

  test("leaves out a subagent whose id is too long to be used again, and says so", async () => {
    const { service, ctx } = historySetup()
    held(service, "ses_root")
    held(service, "ses_fine", { parentID: "ses_root", updated: 2 })
    held(service, `ses_${"x".repeat(250)}`, { parentID: "ses_root", updated: 1 })
    const result = await get(ctx, "ses_root")
    expect(result.subagents!.map((entry) => entry.session)).toEqual(["ses_fine"])
    expect(result).toMatchObject({ total: 2, truncated: true })
  })
})
