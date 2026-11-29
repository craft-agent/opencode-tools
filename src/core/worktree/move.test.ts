import { describe, expect, test } from "bun:test"
import { RUN, writesOf } from "../run/control.testing"
import { afterSleeps, boundRun, requestsTo, runSetup, type RunSetup } from "../run/read.testing"
import { withService } from "../service/connect"
import { failure } from "../service/read.testing"
import { fakeEnd, fakeSession, fakeStep } from "../service/testing"
import { MOVE_POLL_MS, MOVE_SETTLE_MS, moveSession } from "./move"

const TO = "/work/to"

/** Moves the run's session to `directory` as a tool does, inside a connection of the call. */
function moveRun(setup: RunSetup, directory = TO) {
  return withService(setup.ctx, (service) => moveSession(service, RUN, directory, setup.ctx))
}

describe("a move of a session that is idle", () => {
  test("returns the session at the destination, idle with its turn ended, after one request to move it", async () => {
    const setup = runSetup()
    boundRun(setup.service, RUN)
    const start = setup.runtime.clock.now
    const session = await moveRun(setup)
    expect(session).toMatchObject({ id: RUN, directory: TO, outcome: "succeeded" })
    expect(session.time.idle).toBe(fakeSession(setup.service, RUN).time.idle)
    expect(requestsTo(setup.service, "/move").map((request) => request.body)).toEqual([{ directory: TO }])
    expect(setup.runtime.clock.now).toBe(start)
  })

  test("sends nothing but the move", async () => {
    const setup = runSetup()
    boundRun(setup.service, RUN)
    await moveRun(setup)
    expect(writesOf(setup.service)).toEqual([`POST /api/session/${RUN}/move`])
  })
})

describe("a move of a session that is running", () => {
  test("waits for the step that applies it and for the end of the turn, looking every MOVE_POLL_MS", async () => {
    const setup = runSetup()
    boundRun(setup.service, RUN, { busy: setup.service.clock.now, active: true })
    const start = setup.runtime.clock.now
    afterSleeps(setup.runtime, (sleeps) => {
      if (sleeps === 1) fakeStep(setup.service, RUN)
      if (sleeps === 3) fakeEnd(setup.service, RUN, "succeeded")
    })
    const session = await moveRun(setup)
    expect(session).toMatchObject({ directory: TO, outcome: "succeeded" })
    expect(setup.runtime.clock.now - start).toBe(3 * MOVE_POLL_MS)
  })

  test("is upstream_error naming the worktree when the session has not arrived after MOVE_SETTLE_MS", async () => {
    const setup = runSetup()
    boundRun(setup.service, RUN, { busy: setup.service.clock.now, active: true })
    const start = setup.runtime.clock.now
    const error = await failure(moveRun(setup))
    expect([error.code, error.message]).toEqual([
      "upstream_error",
      `Session ${RUN} did not arrive in the worktree "${TO}" within 10 seconds.`,
    ])
    expect(setup.runtime.clock.now - start).toBe(MOVE_SETTLE_MS)
  })

  test("stays within the call's time, and says that the call's time ended", async () => {
    const setup = runSetup({ waitSeconds: 4 })
    boundRun(setup.service, RUN, { busy: setup.service.clock.now, active: true })
    const start = setup.runtime.clock.now
    const error = await failure(moveRun(setup))
    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe(
      `The call's time of 4 seconds ended while it waited for session ${RUN} to arrive in the worktree "${TO}".`,
    )
    expect(setup.runtime.clock.now - start).toBe(4000)
  })
})

describe("a move the service refuses", () => {
  test("fails as the service did, with the session where it was and nothing waited for", async () => {
    const setup = runSetup({ state: { missingDirectories: [TO] } })
    boundRun(setup.service, RUN)
    const start = setup.runtime.clock.now
    const error = await failure(moveRun(setup))
    expect(error.code).toBe("invalid_argument")
    expect(fakeSession(setup.service, RUN).location.directory).not.toBe(TO)
    expect(setup.runtime.clock.now).toBe(start)
  })

  test("is the cancellation of the call when it is cancelled while it waits", async () => {
    const controller = new AbortController()
    const setup = runSetup({ signal: controller.signal })
    boundRun(setup.service, RUN, { busy: setup.service.clock.now, active: true })
    afterSleeps(setup.runtime, () => controller.abort())
    const error = await moveRun(setup).then(
      () => undefined,
      (thrown: unknown) => thrown as Error,
    )
    expect(error?.name).toBe("AbortError")
  })
})
