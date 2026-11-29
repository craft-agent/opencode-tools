import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ToolError } from "../errors"
import { withBinding } from "../run/binding"
import { runBinding } from "../run/read.testing"
import type { HistorySession } from "../service/reply.history"
import { CALLER, DIRECTORY, OTHER_CALLER } from "./read.testing"
import { entryOf, filterDirectory, matches, type EntryOptions, type SessionFilters } from "./sessions"

const ASKED: EntryOptions = { caller: CALLER, titles: true, costs: true }
const PLAIN: EntryOptions = { caller: CALLER, titles: false, costs: false }
const NO_FILTERS: SessionFilters = { kind: "all", own: false, archived: true }
const TOKENS = { input: 1, output: 2, reasoning: 3, cache_read: 4, cache_write: 5 }

function bound(caller: string) {
  return withBinding(undefined, runBinding(caller))
}

function held(overrides: Partial<HistorySession> = {}): HistorySession {
  return {
    id: "ses_1",
    projectID: "prj_1",
    directory: DIRECTORY,
    time: { created: Date.UTC(2026, 2, 1, 10, 0, 0, 900), updated: Date.UTC(2026, 2, 1, 11, 0, 0) },
    tokens: TOKENS,
    cost: 0.5,
    ...overrides,
  }
}

const kept = (session: HistorySession, filters: Partial<SessionFilters>) =>
  matches(session, { ...NO_FILTERS, ...filters }, CALLER)

describe("entryOf", () => {
  test("gives a session's identity, directory, times as ISO 8601 in UTC, and its own totals", () => {
    const entry = entryOf(
      held({
        parentID: "ses_0",
        forkedFrom: "ses_x",
        agent: "build",
        model: { providerID: "acme", id: "model-1", variant: "high" },
        archived: Date.UTC(2026, 2, 2),
      }),
      PLAIN,
    )
    expect(entry).toEqual({
      session: "ses_1",
      parent: "ses_0",
      forked_from: "ses_x",
      own: false,
      directory: DIRECTORY,
      agent: "build",
      model: "acme/model-1#high",
      created: "2026-03-01T10:00:00Z",
      updated: "2026-03-01T11:00:00Z",
      archived: "2026-03-02T00:00:00Z",
      tokens: TOKENS,
    })
  })

  test("leaves out what the session does not have, and the variant that means none", () => {
    const entry = entryOf(held({ model: { providerID: "acme", id: "model-1", variant: "default" } }), PLAIN)
    expect(Object.keys(entry).sort()).toEqual(["created", "directory", "model", "own", "session", "tokens", "updated"])
    expect(entry.model).toBe("acme/model-1")
  })

  test("says whether the binding names the caller, and only then", () => {
    expect(entryOf(held({ metadata: bound(CALLER) }), PLAIN).own).toBe(true)
    expect(entryOf(held({ metadata: bound(OTHER_CALLER) }), PLAIN).own).toBe(false)
    expect(entryOf(held({ metadata: { other: 1 } }), PLAIN).own).toBe(false)
    expect(entryOf(held(), PLAIN).own).toBe(false)
  })

  test("adds a title and a cost only when asked, and a title only where the session has one", () => {
    const session = held({ title: "Review" })
    expect(entryOf(session, PLAIN)).not.toHaveProperty("title")
    expect(entryOf(session, PLAIN)).not.toHaveProperty("cost")
    expect(entryOf(session, ASKED)).toMatchObject({ title: "Review", cost: 0.5 })
    expect(entryOf(held(), ASKED)).not.toHaveProperty("title")
    expect(entryOf(held({ title: " \u0000 " }), ASKED)).not.toHaveProperty("title")
    expect(entryOf(held({ cost: 0 }), ASKED).cost).toBe(0)
  })

  test("cleans and cuts a title as a run's is", () => {
    const { title } = entryOf(held({ title: `a\u0000b\n${"t".repeat(300)}` }), ASKED)
    expect(title).toStartWith("a b ttt")
    expect([...title!]).toHaveLength(100)
  })

  test("passes nothing of the session's metadata, permissions or messages", () => {
    const session = held({
      metadata: { ...bound(OTHER_CALLER), note: "MARKER-METADATA" },
      permissions: [{ action: "bash", resource: "MARKER-RESOURCE", effect: "allow" }],
    })
    const text = JSON.stringify(entryOf(session, ASKED))
    expect(text).not.toContain("MARKER")
    expect(text).not.toContain("permissions")
    expect(text).not.toContain("metadata")
  })
})

describe("matches", () => {
  test("keeps every session when no filter is given", () => {
    expect(kept(held(), {})).toBe(true)
    expect(kept(held({ parentID: "ses_0", archived: 5 }), {})).toBe(true)
  })

  test("keeps the sessions of the directory and of any below it, never one whose name only starts the same", () => {
    const session = (directory: string) => held({ directory })
    const filters = { directory: "/work/project" }
    expect(kept(session("/work/project"), filters)).toBe(true)
    expect(kept(session("/work/project/packages/a"), filters)).toBe(true)
    expect(kept(session("/work/project-2"), filters)).toBe(false)
    expect(kept(session("/work"), filters)).toBe(false)
    expect(kept(session("/other/work/project"), filters)).toBe(false)
    expect(kept(session("/work/project"), { directory: "/" })).toBe(true)
  })

  test("keeps the sessions whose agent is exactly the one given", () => {
    expect(kept(held({ agent: "build" }), { agent: "build" })).toBe(true)
    expect(kept(held({ agent: "builder" }), { agent: "build" })).toBe(false)
    expect(kept(held(), { agent: "build" })).toBe(false)
  })

  test("keeps the sessions on a model written with its provider or without, exactly", () => {
    const on = (id: string, variant?: string) =>
      held({ model: { providerID: "acme", id, ...(variant !== undefined && { variant }) } })
    expect(kept(on("model-1"), { model: "acme/model-1" })).toBe(true)
    expect(kept(on("model-1"), { model: "model-1" })).toBe(true)
    expect(kept(on("model-10"), { model: "model-1" })).toBe(false)
    expect(kept(on("model-1"), { model: "other/model-1" })).toBe(false)
    expect(kept(on("model-1"), { model: "odel-1" })).toBe(false)
    expect(kept(held(), { model: "model-1" })).toBe(false)
  })

  test("requires the variant to match when the model is written with one, `default` standing for none", () => {
    const high = held({ model: { providerID: "acme", id: "model-1", variant: "high" } })
    const none = held({ model: { providerID: "acme", id: "model-1" } })
    expect(kept(high, { model: "acme/model-1#high" })).toBe(true)
    expect(kept(high, { model: "model-1#high" })).toBe(true)
    expect(kept(high, { model: "acme/model-1#low" })).toBe(false)
    expect(kept(high, { model: "acme/model-1" })).toBe(true)
    expect(kept(none, { model: "acme/model-1#high" })).toBe(false)
    expect(kept(none, { model: "acme/model-1#default" })).toBe(true)
  })

  test("keeps the root sessions, the subagents' or both", () => {
    const root = held()
    const child = held({ parentID: "ses_0" })
    expect([root, child].map((session) => kept(session, { kind: "root" }))).toEqual([true, false])
    expect([root, child].map((session) => kept(session, { kind: "subagent" }))).toEqual([false, true])
    expect([root, child].map((session) => kept(session, { kind: "all" }))).toEqual([true, true])
  })

  test("keeps the caller's own runs and their subagents, which carry the run's binding", () => {
    expect(kept(held({ metadata: bound(CALLER) }), { own: true })).toBe(true)
    expect(kept(held({ parentID: "ses_0", metadata: bound(CALLER) }), { own: true })).toBe(true)
    expect(kept(held({ metadata: bound(OTHER_CALLER) }), { own: true })).toBe(false)
    expect(kept(held(), { own: true })).toBe(false)
  })

  test("leaves out an archived session unless archived ones are asked for", () => {
    expect(kept(held({ archived: 5 }), { archived: false })).toBe(false)
    expect(kept(held({ archived: 5 }), { archived: true })).toBe(true)
    expect(kept(held(), { archived: false })).toBe(true)
  })

  test("needs every filter given to hold", () => {
    const session = held({ agent: "build", directory: "/work/project/a" })
    expect(kept(session, { agent: "build", directory: "/work/project" })).toBe(true)
    expect(kept(session, { agent: "build", directory: "/elsewhere" })).toBe(false)
  })
})

describe("filterDirectory", () => {
  const ctx = { cwd: "/work/elsewhere" }

  test("normalizes an absolute path, trailing separator included, without looking for it", async () => {
    expect(await filterDirectory("/no/such/dir/../place/", ctx)).toBe("/no/such/place")
    expect(await filterDirectory("/", ctx)).toBe("/")
  })

  test("is the real path of a directory that exists", async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "history-directory-")))
    try {
      mkdirSync(join(base, "real"))
      symlinkSync(join(base, "real"), join(base, "link"))
      expect(await filterDirectory(join(base, "link"), ctx)).toBe(join(base, "real"))
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  test("is refused as invalid_argument when relative or holding a NUL character, and is not defaulted", async () => {
    for (const directory of ["work/project", ".", "/work/\0project"]) {
      const error = await filterDirectory(directory, ctx).catch((thrown: unknown) => thrown)
      expect(error).toBeInstanceOf(ToolError)
      expect((error as ToolError).code).toBe("invalid_argument")
    }
  })
})
