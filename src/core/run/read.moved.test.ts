import { describe, expect, test } from "bun:test"
import { fakeChild, fakeEnd, fakeMove, fakeReply, type FakeService } from "../service/testing"
import { movedRun } from "./moved.testing"
import { DIRECTORY, beginTurn, boundRun, readRun, requestsTo, runSetup } from "./read.testing"
import { NO_TURN_MESSAGE } from "./state"

const ID = "ses_run"
const SECOND = 1000
const MOVED_TO = "/work/acme-feature"
const REPLY = "Done."
const ERROR = { type: "provider.error", message: "no quota" }

const get = (ctx: Parameters<typeof readRun>[1]) => readRun({ method: "get", session: ID }, ctx)
const messagesOf = (service: FakeService, id = ID) => requestsTo(service, `/session/${id}/message`)

/** A run whose turn has ended: it replied, and the service wrote its end `SECOND` later and the clock moved on. */
function ended(service: FakeService, outcome: Parameters<typeof fakeEnd>[2], id = ID) {
  boundRun(service, id, { busy: service.clock.now, active: true })
  service.clock.now += SECOND
  fakeReply(service, id, REPLY)
  fakeEnd(service, id, outcome, outcome === "failed" ? ERROR : undefined)
  service.clock.now += SECOND
}

describe("a session the tools moved reads as it did before the move", () => {
  test("is completed with the result of the turn before", async () => {
    const { service, ctx } = runSetup()
    ended(service, "succeeded")
    movedRun(service, ID, MOVED_TO)
    const result = await get(ctx)
    expect(result).toMatchObject({ state: "completed", result: REPLY, directory: MOVED_TO, branch: "main" })
    expect(result).not.toHaveProperty("message")
  })

  test("is interrupted for a turn an interrupt stopped, with its result", async () => {
    const { service, ctx } = runSetup()
    ended(service, "interrupted")
    movedRun(service, ID, MOVED_TO)
    const result = await get(ctx)
    expect(result).toMatchObject({ state: "interrupted", result: REPLY })
    expect(result).not.toHaveProperty("resumes")
  })

  test("is failed with the error of the turn before", async () => {
    const { service, ctx } = runSetup()
    ended(service, "failed")
    movedRun(service, ID, MOVED_TO)
    expect(await get(ctx)).toMatchObject({ state: "failed", error: ERROR, result: REPLY })
  })

  test("is unknown, with the message of a session that holds no turn, when it never ran", async () => {
    const { service, ctx } = runSetup()
    boundRun(service, ID)
    movedRun(service, ID, MOVED_TO)
    const result = await get(ctx)
    expect(result).toMatchObject({ state: "unknown", message: NO_TURN_MESSAGE, directory: MOVED_TO })
    expect(result).not.toHaveProperty("result")
  })

  test("is the same after two moves in a row", async () => {
    const { service, ctx } = runSetup()
    ended(service, "failed")
    movedRun(service, ID, MOVED_TO)
    service.clock.now += SECOND
    movedRun(service, ID, DIRECTORY)
    expect(await get(ctx)).toMatchObject({ state: "failed", error: ERROR, result: REPLY, directory: DIRECTORY })
  })
})

describe("a session moved without the binding naming it", () => {
  test("reads as the service shows it: completed, with no result", async () => {
    const { service, ctx } = runSetup()
    ended(service, "failed")
    fakeMove(service, ID, MOVED_TO)
    const result = await get(ctx)
    expect(result.state).toBe("completed")
    expect(result).not.toHaveProperty("result")
    expect(result).not.toHaveProperty("error")
    expect(messagesOf(service)).toHaveLength(1)
  })
})

describe("a session that ran after the move", () => {
  test("reads its new turn, and asks for the messages once", async () => {
    const { service, ctx } = runSetup()
    ended(service, "failed")
    movedRun(service, ID, MOVED_TO)
    service.clock.now += SECOND
    beginTurn(service, ID)
    service.clock.now += SECOND
    fakeReply(service, ID, "Second.")
    fakeEnd(service, ID, "succeeded")
    const result = await get(ctx)
    expect(result).toMatchObject({ state: "completed", result: "Second." })
    expect(result).not.toHaveProperty("error")
    expect(messagesOf(service)).toHaveLength(1)
  })

  test("is running with no more requests than a run that was never moved while its turn is under way", async () => {
    const plain = runSetup()
    boundRun(plain.service, ID, { busy: plain.service.clock.now, active: true })
    fakeReply(plain.service, ID, "Halfway.")
    await get(plain.ctx)

    const { service, ctx } = runSetup()
    ended(service, "failed")
    movedRun(service, ID, MOVED_TO)
    service.clock.now += SECOND
    beginTurn(service, ID)
    fakeReply(service, ID, "Halfway.")
    expect(await get(ctx)).toMatchObject({ state: "running", result: "Halfway." })
    expect(messagesOf(service)).toHaveLength(messagesOf(plain.service).length)
  })
})

describe("a moved session with a subagent running", () => {
  test("is running, and observing it reads no messages that a run never moved would not", async () => {
    const plain = runSetup()
    ended(plain.service, "failed")
    fakeChild(plain.service, ID)
    await get(plain.ctx)

    const { service, ctx } = runSetup()
    ended(service, "failed")
    movedRun(service, ID, MOVED_TO)
    fakeChild(service, ID)
    expect(await get(ctx)).toMatchObject({ state: "running", result: REPLY })
    expect(messagesOf(service)).toHaveLength(messagesOf(plain.service).length)
  })
})

describe("a run that does not rest on a move", () => {
  test("costs no more than the one read of the messages", async () => {
    const { service, ctx } = runSetup()
    ended(service, "succeeded")
    expect((await get(ctx)).state).toBe("completed")
    expect(messagesOf(service)).toHaveLength(1)
  })
})

describe("list and wait of a session the tools moved", () => {
  test("list gives the state from before the move, and reads messages only for the session that rests on one", async () => {
    const { service, ctx } = runSetup()
    ended(service, "failed", "ses_moved")
    movedRun(service, "ses_moved", MOVED_TO)
    ended(service, "succeeded", "ses_plain")
    const { runs } = await readRun({ method: "list" }, ctx)
    expect(Object.fromEntries(runs!.map((run) => [run.session, run.state]))).toEqual({
      ses_moved: "failed",
      ses_plain: "completed",
    })
    expect(messagesOf(service, "ses_moved")).toHaveLength(1)
    expect(messagesOf(service, "ses_plain")).toHaveLength(0)
  })

  test("wait returns at once with the state from before the move", async () => {
    const { service, ctx } = runSetup()
    ended(service, "failed")
    movedRun(service, ID, MOVED_TO)
    const before = service.clock.now
    expect(await readRun({ method: "wait", session: ID }, ctx)).toMatchObject({
      state: "failed",
      error: ERROR,
      result: REPLY,
      timed_out: false,
    })
    expect(service.clock.now).toBe(before)
  })
})
