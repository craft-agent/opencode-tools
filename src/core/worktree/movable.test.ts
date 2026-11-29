import { describe, expect, test } from "bun:test"
import { RUN, unreadMessage, writesOf } from "../run/control.testing"
import { boundRun, runSetup, type RunSetup } from "../run/read.testing"
import { SETTLING_MS } from "../run/state"
import { withService } from "../service/connect"
import { failure } from "../service/read.testing"
import { fakeChild, fakeEnd } from "../service/testing"
import { requireMovable } from "./movable"
import { ownedSession } from "../run/owned"

/** Asks whether the run's session may be moved, as a tool does. */
function movable(setup: RunSetup): Promise<void> {
  return withService(setup.ctx, async (service) => {
    const { session } = await ownedSession(service, RUN, setup.ctx.caller)
    await requireMovable(service, session, setup.ctx)
  })
}

describe("a run that may be moved", () => {
  test("is one that never ran, with nothing sent", async () => {
    const setup = runSetup()
    boundRun(setup.service, RUN)
    await movable(setup)
    expect(writesOf(setup.service)).toEqual([])
  })

  test("is one whose turn ended", async () => {
    const setup = runSetup()
    boundRun(setup.service, RUN, { busy: setup.service.clock.now, active: true })
    fakeEnd(setup.service, RUN, "succeeded")
    await movable(setup)
  })

  test("is one whose turn an interrupt ended", async () => {
    const setup = runSetup()
    boundRun(setup.service, RUN, { busy: setup.service.clock.now, active: true })
    fakeEnd(setup.service, RUN, "interrupted")
    await movable(setup)
  })
})

describe("a run that is running", () => {
  test("is refused as running, naming the move", async () => {
    const setup = runSetup()
    boundRun(setup.service, RUN, { busy: setup.service.clock.now, active: true })
    const error = await failure(movable(setup))
    expect([error.code, error.message, error.details]).toEqual([
      "invalid_argument",
      `Session ${RUN} is running; a move needs it idle.`,
      { reason: "running" },
    ])
  })

  test("is refused while only a subagent of it is active", async () => {
    const setup = runSetup()
    boundRun(setup.service, RUN)
    fakeChild(setup.service, RUN)
    expect((await failure(movable(setup))).details).toEqual({ reason: "running" })
  })
})

describe("a run whose turn stopped without its end", () => {
  test("is refused as unended, and says what to do", async () => {
    const setup = runSetup()
    boundRun(setup.service, RUN, { busy: setup.service.clock.now })
    setup.service.clock.now += SETTLING_MS + 1
    const error = await failure(movable(setup))
    expect([error.code, error.details]).toEqual(["invalid_argument", { reason: "unended" }])
    expect(error.message).toContain("could take it up again in the new worktree")
    expect(error.message).toContain("Wait for the run, or continue it, first.")
  })

  test("is refused as unended while the turn only just stopped too, though it still reads as running", async () => {
    const setup = runSetup()
    boundRun(setup.service, RUN, { busy: setup.service.clock.now })
    const error = await failure(movable(setup))
    expect([error.code, error.details]).toEqual(["invalid_argument", { reason: "unended" }])
    expect(writesOf(setup.service)).toEqual([])
  })
})

describe("a run with something in its inbox", () => {
  test("is refused as unread for a queued prompt, counting one item", async () => {
    const setup = runSetup()
    boundRun(setup.service, RUN)
    unreadMessage(setup.service, RUN, "msg_one", "queue")
    const error = await failure(movable(setup))
    expect([error.code, error.details]).toEqual(["invalid_argument", { reason: "unread" }])
    expect(error.message).toBe(
      `Session ${RUN} has 1 item waiting in its inbox; a move would start a turn on it in the new worktree. Continue the run first.`,
    )
  })

  test("is refused as unread for a report, counting every item", async () => {
    const setup = runSetup()
    const run = boundRun(setup.service, RUN)
    run.inbox.push({
      id: "msg_report",
      sessionID: RUN,
      time: { created: setup.service.clock.now },
      type: "synthetic",
      delivery: "queue",
      payload: { text: "A command ended." },
    })
    unreadMessage(setup.service, RUN, "msg_two")
    const error = await failure(movable(setup))
    expect(error.details).toEqual({ reason: "unread" })
    expect(error.message).toContain("has 2 items waiting in its inbox")
    expect(error.message).toContain("a move would start a turn on them")
  })
})
