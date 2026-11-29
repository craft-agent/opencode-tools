import { describe, expect, test } from "bun:test"
import type { SessionEntry } from "../service/reply"
import type { MessageEntry } from "../service/reply.run"
import { BINDING_KEY, withBinding, withMoved, type Binding } from "./binding"
import { beforeMoves, restsOnMove, turnDirectory } from "./moved"

const binding: Binding = { v: 1, caller: "c1", role: "plan", repository: "/repo/.git", branch: "main" }
const IDLE_AT = 5000

const time = (extra: Partial<SessionEntry["time"]> = {}): SessionEntry["time"] => ({
  created: 1,
  updated: 9000,
  ...extra,
})

const idle = (created: number, outcome: MessageEntry["outcome"] = "succeeded"): MessageEntry => ({
  type: "idle",
  created,
  outcome,
})
const switched = (created: number, directory = "/to", previousDirectory?: string): MessageEntry => ({
  type: "location-switched",
  created,
  directory,
  ...(previousDirectory !== undefined && { previousDirectory }),
})
const reply = (created: number): MessageEntry => ({ type: "assistant", created, completed: created, text: "done" })
const prompt = (created: number): MessageEntry => ({ type: "user", created, text: "go" })

/** A move at `created`, newest first: its empty turn's idle message, then the switch. */
const move = (created: number): MessageEntry[] => [idle(created), switched(created)]

describe("restsOnMove", () => {
  const session = (metadata: SessionEntry["metadata"], idleTime = IDLE_AT) => ({
    time: time({ idle: idleTime }),
    metadata,
  })

  test("is false for a session with no binding, or a binding with no `moved`", () => {
    expect(restsOnMove(session(undefined))).toBe(false)
    expect(restsOnMove(session({ [BINDING_KEY]: "x" }))).toBe(false)
    expect(restsOnMove(session(withBinding(undefined, binding)))).toBe(false)
  })

  test("is false when the idle time is another than `moved`, or there is none", () => {
    expect(restsOnMove(session(withBinding(undefined, withMoved(binding, IDLE_AT - 1))))).toBe(false)
    expect(restsOnMove({ time: time(), metadata: withBinding(undefined, withMoved(binding, IDLE_AT)) })).toBe(false)
  })

  test("is true when the idle time is the one `moved` names", () => {
    expect(restsOnMove(session(withBinding(undefined, withMoved(binding, IDLE_AT))))).toBe(true)
  })
})

describe("beforeMoves", () => {
  const session = { time: time({ busy: 5000, idle: 5000 }), outcome: "succeeded" } as const

  test("describes the session as it was when the turn before the move ended", () => {
    const page = [...move(5000), idle(3000, "failed"), reply(2000), prompt(1000)]
    expect(beforeMoves(session, page)).toEqual({
      view: { time: { created: 1, updated: 9000, busy: 3000, idle: 3000 }, outcome: "failed" },
      rest: page.slice(2),
    })
  })

  test("describes a turn that had no end by when its newest message was made", () => {
    const page = [...move(5000), reply(2000), prompt(1000)]
    expect(beforeMoves(session, page)).toEqual({
      view: { time: { created: 1, updated: 9000, busy: 2000 } },
      rest: page.slice(2),
    })
  })

  test("describes a session that was never busy when nothing remains", () => {
    const view = beforeMoves(session, move(5000)).view
    expect(view).toEqual({ time: { created: 1, updated: 9000 } })
    expect(view.time).not.toHaveProperty("busy")
    expect(view.time).not.toHaveProperty("idle")
    expect(view).not.toHaveProperty("outcome")
  })

  test("drops every move in a row", () => {
    const page = [...move(7000), ...move(6000), idle(3000), reply(2000)]
    expect(beforeMoves(session, page)).toEqual({
      view: { time: { created: 1, updated: 9000, busy: 3000, idle: 3000 }, outcome: "succeeded" },
      rest: page.slice(4),
    })
  })

  test("leaves a page that does not start with a move as it is, and the session's own time and outcome", () => {
    const page = [reply(8000), ...move(5000), idle(3000)]
    expect(beforeMoves(session, page)).toEqual({ view: { time: session.time, outcome: "succeeded" }, rest: page })
    expect(beforeMoves({ time: session.time }, []).view).not.toHaveProperty("outcome")
  })

  test("does not drop a switch of location in the middle of a real turn", () => {
    const page = [idle(6000), reply(5500), switched(5200), prompt(5000), idle(3000)]
    expect(beforeMoves(session, page)).toEqual({ view: { time: session.time, outcome: "succeeded" }, rest: page })
  })

  test("does not drop an idle message that no switch precedes, nor a switch no idle message follows", () => {
    expect(beforeMoves(session, [idle(6000), reply(5000)]).rest).toHaveLength(2)
    expect(beforeMoves(session, [switched(6000), idle(5000)]).rest).toHaveLength(2)
  })
})

describe("turnDirectory", () => {
  const session = { directory: "/now" }

  test("is the directory of the newest switch before the newest prompt", () => {
    const page = [
      ...move(8000),
      reply(6000),
      prompt(5000),
      switched(4000, "/second", "/first"),
      switched(1000, "/first"),
    ]
    expect(turnDirectory(session, page)).toBe("/second")
  })

  test("is the directory before the oldest switch after the newest prompt when none is before it", () => {
    const page = [switched(7000, "/last", "/mid"), reply(6000), switched(5500, "/mid", "/start"), prompt(5000)]
    expect(turnDirectory(session, page)).toBe("/start")
  })

  test("is the session's directory with no switch around the prompt, or with no prompt", () => {
    expect(turnDirectory(session, [reply(6000), prompt(5000)])).toBe("/now")
    expect(turnDirectory(session, [...move(8000), idle(3000)])).toBe("/now")
    expect(turnDirectory(session, [])).toBe("/now")
  })

  test("is the session's directory when the oldest switch after the prompt has no previous directory", () => {
    expect(turnDirectory(session, [switched(7000, "/to"), prompt(5000)])).toBe("/now")
  })
})
