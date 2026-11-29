import { afterEach, describe, expect, test } from "bun:test"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { withBinding } from "../run/binding"
import { serviceRefusal } from "../request/reply.testing"
import { afterRequest } from "../run/control.testing"
import { cleanup, git } from "../run/git.testing"
import { failure } from "../service/read.testing"
import { RUN, boundBefore, branchesOf, heldBinding, movesOf, runOf, worktreesOf } from "./enter.testing"
import { BRANCH, enteredSetup, leave, leaveAfter, refreshesOf, seedOccupant, type LeaveSetup } from "./leave.testing"

afterEach(cleanup)

const MOVE = /\/move$/
const SESSION = /\/api\/session\/[^/]+$/
const SECOND = "ses_second"

/** The binding a session has in the worktree after an enter and, once it is put back, the idle time it has then. */
function putBackBinding(setup: LeaveSetup, session: { time: { idle?: number } }) {
  return { ...boundBefore(setup), branch: BRANCH, moved: session.time.idle! }
}

/** That nothing was removed: the worktree and the branch are there, and the service was not asked to refresh. */
function removedNothing(setup: LeaveSetup): void {
  expect(worktreesOf(setup.directory)).toEqual([setup.directory, setup.path])
  expect(branchesOf(setup.directory).sort()).toEqual([BRANCH, "main"])
  expect(refreshesOf(setup)).toEqual([])
}

describe("a leave whose removal git refuses", () => {
  /** The worktree gets an untracked file after the checks, so that git will not remove it. */
  const dirtied = (setup: LeaveSetup) => leaveAfter(setup, () => writeFile(join(setup.path, "late.txt"), "x"))

  test("fails as upstream_error with git's words and that nothing was removed", async () => {
    const setup = await enteredSetup()
    const error = await failure(dirtied(setup))
    expect(error.code).toBe("upstream_error")
    expect(error.details).toBeUndefined()
    expect(error.message).toContain(`git refused to remove the worktree "${setup.path}"`)
    expect(error.message).toContain("untracked files")
    expect(error.message).toContain("Nothing was removed.")
    removedNothing(setup)
  })

  test("puts the sessions back in the worktree, bound to its branch with the idle time the move back left", async () => {
    const setup = await enteredSetup()
    const second = seedOccupant(setup, SECOND)
    await failure(dirtied(setup))
    expect(runOf(setup).location.directory).toBe(setup.path)
    expect(second.location.directory).toBe(setup.path)
    expect(heldBinding(setup)).toEqual(putBackBinding(setup, runOf(setup)))
    expect(second.metadata?.["opencode-tools"]).toEqual(putBackBinding(setup, second))
    expect(movesOf(setup).slice(-4)).toEqual([
      { path: `/api/session/${SECOND}/move`, body: { directory: setup.directory } },
      { path: `/api/session/${RUN}/move`, body: { directory: setup.directory } },
      { path: `/api/session/${RUN}/move`, body: { directory: setup.path } },
      { path: `/api/session/${SECOND}/move`, body: { directory: setup.path } },
    ])
  })

  test("leaves the session so that a second leave, once the worktree is clean, removes it", async () => {
    const setup = await enteredSetup()
    await failure(dirtied(setup))
    git(setup.path, "add", ".")
    git(setup.path, "commit", "-m", "late")
    const result = await leave(setup)
    expect(result).toMatchObject({ sessions: [RUN], branch: BRANCH })
    expect(worktreesOf(setup.directory)).toEqual([setup.directory])
  })
})

describe("a leave whose move fails for the second of two sessions", () => {
  /** The service refuses the second move, which is the named session's, the first having gone through. */
  async function refusedSecond() {
    const setup = await enteredSetup()
    const second = seedOccupant(setup, SECOND)
    afterRequest(setup.runtime, "POST", MOVE, (nth) => {
      if (nth === 1)
        setup.service.failNext(MOVE, serviceRefusal(400, "InvalidRequestError", "Directory does not exist"))
    })
    return { setup, second }
  }

  test("fails as the service did, with nothing removed", async () => {
    const { setup } = await refusedSecond()
    const error = await failure(leave(setup))
    expect(error.code).toBe("invalid_argument")
    expect(error.details).toBeUndefined()
    removedNothing(setup)
  })

  test("puts the first session back, bound as it was with the idle time the move back left, and takes the other's mark back", async () => {
    const { setup, second } = await refusedSecond()
    const before = heldBinding(setup)
    await failure(leave(setup))
    expect(second.location.directory).toBe(setup.path)
    expect(second.metadata?.["opencode-tools"]).toEqual(putBackBinding(setup, second))
    expect(runOf(setup).location.directory).toBe(setup.path)
    expect(heldBinding(setup)).toEqual(before)
    expect(
      movesOf(setup)
        .slice(-3)
        .map((move) => move.body),
    ).toEqual([{ directory: setup.directory }, { directory: setup.directory }, { directory: setup.path }])
  })

  test("says which session it could not put back, in details and in the message, when the move back is refused too", async () => {
    const { setup, second } = await refusedSecond()
    afterRequest(setup.runtime, "POST", MOVE, (nth) => {
      if (nth === 2) setup.service.failNext(MOVE, serviceRefusal(409, "InvalidRequestError", "busy"))
    })
    const error = await failure(leave(setup))
    expect(error.code).toBe("invalid_argument")
    expect(error.details).toEqual({ left: ["sessions"], sessions: [SECOND] })
    expect(error.message).toContain(`session ${SECOND} could not be moved back into the worktree "${setup.path}"`)
    expect(error.message).toContain(`sits in the main checkout "${setup.directory}", bound to it`)
    expect(second.location.directory).toBe(setup.directory)
    expect(second.metadata?.["opencode-tools"]).toEqual({
      ...boundBefore(setup),
      branch: "main",
      moved: second.time.idle!,
    })
    expect(heldBinding(setup)).toMatchObject({ branch: BRANCH })
    removedNothing(setup)
  })
})

describe("a leave cancelled while it moves", () => {
  test("puts the session back within the time of the putting back, and fails as the cancellation", async () => {
    const controller = new AbortController()
    const setup = await enteredSetup({ signal: controller.signal })
    afterRequest(setup.runtime, "POST", MOVE, (nth) => {
      if (nth === 1) controller.abort()
    })
    const error = await leave(setup).then(
      () => undefined,
      (thrown: unknown) => thrown as Error,
    )
    expect(error?.name).toBe("AbortError")
    expect(runOf(setup).location.directory).toBe(setup.path)
    expect(heldBinding(setup)).toEqual(putBackBinding(setup, runOf(setup)))
    removedNothing(setup)
  })
})

describe("a leave that finds another call's mark", () => {
  test("is stale with nothing moved, and takes back the marks it placed", async () => {
    const setup = await enteredSetup()
    const second = seedOccupant(setup, SECOND)
    const unmarked = second.metadata
    afterRequest(setup.runtime, "PATCH", SESSION, (nth) => {
      if (nth !== 2) return
      const run = runOf(setup)
      const mark = { at: setup.service.clock.now, token: "another-call" }
      run.metadata = withBinding(run.metadata, { ...heldBinding(setup)!, starting: mark })
    })
    const error = await failure(leave(setup))
    expect(error.code).toBe("stale")
    expect(error.message).toContain(`Another call is continuing session ${RUN}`)
    expect(movesOf(setup)).toHaveLength(1)
    expect(second.metadata).toEqual(unmarked)
    expect(heldBinding(setup)?.starting?.token).toBe("another-call")
    expect(runOf(setup).location.directory).toBe(setup.path)
    removedNothing(setup)
  })
})
