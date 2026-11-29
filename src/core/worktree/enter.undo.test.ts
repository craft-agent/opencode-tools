import { afterEach, describe, expect, test } from "bun:test"
import { readFile, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import type { SessionInfo } from "@opencode/client"
import { serviceRefusal } from "../request/reply.testing"
import { ToolError } from "../errors"
import { afterRequest, writesOf } from "../run/control.testing"
import { cleanup, git } from "../run/git.testing"
import { readRun } from "../run/read.testing"
import { failure } from "../service/read.testing"
import { fakeMove, fakeStep } from "../service/testing"
import { MOVE_SETTLE_MS } from "./move"
import {
  REPLY,
  RUN,
  boundBefore,
  branchesOf,
  enter,
  enterSetup,
  foldersUnder,
  heldBinding,
  movesOf,
  runOf,
  seedCompleted,
  worktreeOf,
  worktreesOf,
  type EnterSetup,
} from "./enter.testing"
import { enterFailedWith, type Made } from "./enter.undo"

afterEach(cleanup)

const BRANCH = "feature/one"
const ARGS = { branch: BRANCH, base: "head" }
const MOVE = /\/move$/
const SESSION = /\/api\/session\/[^/]+$/
const PLUGIN = /\/api\/plugin$/

/** What nothing left behind looks like: the repository as it was, no folder under the root. */
async function leftNothing(setup: EnterSetup): Promise<void> {
  expect(worktreesOf(setup.directory)).toEqual([setup.directory])
  expect(branchesOf(setup.directory)).toEqual(["main"])
  expect(await foldersUnder(setup.root)).toEqual([])
}

describe("an enter whose move the service refuses", () => {
  test("fails as the service did, and leaves no worktree, no branch and the session bound as before", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    setup.service.failNext(MOVE, serviceRefusal(400, "InvalidRequestError", "Directory does not exist"))
    const error = await failure(enter(setup, ARGS))
    expect(error.code).toBe("invalid_argument")
    expect(error.details).toBeUndefined()
    await leftNothing(setup)
    expect(runOf(setup).location.directory).toBe(setup.directory)
    expect(heldBinding(setup)).toEqual(boundBefore(setup))
  })

  test("moves back a session whose move landed though its request failed, and binds it as it was past the moves", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    const path = worktreeOf(setup, BRANCH)
    setup.service.failNext(MOVE, () => {
      fakeMove(setup.service, RUN, path)
      return new Response("{}", { status: 500 })
    })
    const error = await failure(enter(setup, ARGS))
    expect(error.code).toBe("upstream_error")
    expect(error.details).toBeUndefined()
    await leftNothing(setup)
    expect(movesOf(setup).map((move) => move.body)).toEqual([{ directory: path }, { directory: setup.directory }])
    expect(runOf(setup).location.directory).toBe(setup.directory)
    expect(heldBinding(setup)).toEqual({ ...boundBefore(setup), moved: runOf(setup).time.idle! })
  })
})

describe("an enter whose session does not settle", () => {
  test("is upstream_error, with the move that waits in the inbox cancelled so that it does not land later", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    afterRequest(setup.runtime, "GET", PLUGIN, (nth) => {
      if (nth === 1) setup.service.state.active.push(RUN)
    })
    const start = setup.runtime.clock.now
    const error = await failure(enter(setup, ARGS))
    expect(error.code).toBe("upstream_error")
    expect(error.message).toContain("did not arrive in the worktree")
    expect(error.details).toBeUndefined()
    expect(setup.runtime.clock.now - start).toBeGreaterThanOrEqual(MOVE_SETTLE_MS)
    await leftNothing(setup)
    expect(movesOf(setup)).toHaveLength(1)
    expect(runOf(setup).inbox).toEqual([])
    expect(fakeStep(setup.service, RUN)).toEqual([])
    expect(runOf(setup).location.directory).toBe(setup.directory)
    expect(heldBinding(setup)).toEqual(boundBefore(setup))
  })
})

/** Makes the service report the session in another directory once: at the read-back after the binding is written. */
function lyingReadBack(setup: EnterSetup): void {
  let lies = false
  setup.service.state.reportsBack = (session: SessionInfo) => {
    if (!lies) return session
    lies = false
    return { ...session, location: { directory: "/somewhere/else" } }
  }
  afterRequest(setup.runtime, "PATCH", SESSION, (nth) => {
    if (nth === 2) lies = true
  })
}

describe("an enter whose final read-back differs", () => {
  test("is upstream_error naming the differing part, and everything is undone", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    lyingReadBack(setup)
    const error = await failure(enter(setup, ARGS))
    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe(
      "The OpenCode service did not report back the session as it was moved and bound (directory).",
    )
    await leftNothing(setup)
  })

  test("moves the session back and names the moves in its binding, so that a read says what it said before", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    const before = await readRun({ method: "get", session: RUN }, setup.ctx)
    lyingReadBack(setup)
    await failure(enter(setup, ARGS))
    expect(runOf(setup).location.directory).toBe(setup.directory)
    expect(heldBinding(setup)).toEqual({ ...boundBefore(setup), moved: runOf(setup).time.idle! })
    expect(await readRun({ method: "get", session: RUN }, setup.ctx)).toEqual(before)
    expect(before).toMatchObject({ state: "completed", result: REPLY })
  })
})

describe("an enter that fails before the move", () => {
  test("removes the worktree, the branch and the folders when the service does not load the worktree", async () => {
    const setup = await enterSetup({ state: { coldReads: Infinity } })
    await seedCompleted(setup)
    const error = await failure(enter(setup, ARGS))
    expect(error.code).toBe("upstream_error")
    await leftNothing(setup)
    expect(movesOf(setup)).toEqual([])
    expect(heldBinding(setup)).toEqual(boundBefore(setup))
  })

  test("removes what it made when the call is cancelled, and fails as a cancellation", async () => {
    const controller = new AbortController()
    const setup = await enterSetup({ signal: controller.signal })
    await seedCompleted(setup)
    afterRequest(setup.runtime, "GET", PLUGIN, (nth) => {
      if (nth === 1) controller.abort()
    })
    const error = await enter(setup, ARGS).then(
      () => undefined,
      (thrown: unknown) => thrown as Error,
    )
    expect(error?.name).toBe("AbortError")
    await leftNothing(setup)
    expect(heldBinding(setup)).toEqual(boundBefore(setup))
  })

  test("removes what it made when the call's own time has ended", async () => {
    const setup = await enterSetup({ state: { coldReads: Infinity }, waitSeconds: 30 })
    await seedCompleted(setup)
    afterRequest(setup.runtime, "GET", PLUGIN, (nth) => {
      if (nth === 1) setup.runtime.clock.now += 60_000
    })
    const error = await failure(enter(setup, ARGS))
    expect(error.code).toBe("upstream_error")
    await leftNothing(setup)
    expect(heldBinding(setup)).toEqual(boundBefore(setup))
  })
})

describe("an enter whose worktree cannot be made", () => {
  test("fails, takes only its mark back, and leaves the file in the way, the branches and the session as they were", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    const blocker = dirname(worktreeOf(setup, BRANCH))
    await writeFile(blocker, "not a folder")
    const error = await failure(enter(setup, ARGS))
    expect(error.code).toBe("upstream_error")
    expect(error.details).toBeUndefined()
    expect(await readFile(blocker, "utf8")).toBe("not a folder")
    expect(branchesOf(setup.directory)).toEqual(["main"])
    expect(worktreesOf(setup.directory)).toEqual([setup.directory])
    expect(heldBinding(setup)).toEqual(boundBefore(setup))
    expect(runOf(setup).location.directory).toBe(setup.directory)
    expect(movesOf(setup)).toEqual([])
    expect(writesOf(setup.service)).toEqual([`PATCH /api/session/${RUN}`, `PATCH /api/session/${RUN}`])
  })
})

describe("an undo of a session that cannot be moved back", () => {
  /** The move lands, the final read-back fails, and the move back is refused. */
  async function strandedSetup() {
    const setup = await enterSetup()
    await seedCompleted(setup)
    lyingReadBack(setup)
    afterRequest(setup.runtime, "POST", MOVE, (nth) => {
      if (nth === 1) setup.service.failNext(MOVE, serviceRefusal(409, "InvalidRequestError", "busy"))
    })
    return setup
  }

  test("leaves the worktree and the branch, with the first error's code and every part left", async () => {
    const setup = await strandedSetup()
    const path = worktreeOf(setup, BRANCH)
    const error = await failure(enter(setup, ARGS))
    expect(error.code).toBe("upstream_error")
    expect(error.details).toEqual({ left: ["session", "worktree", "branch"] })
    expect(error.message).toContain(
      `It could not be undone completely: session ${RUN} is still in the worktree at "${path}" on branch "${BRANCH}", and neither was removed; opencode_worktree_leave removes them once the session can be moved.`,
    )
    expect(worktreesOf(setup.directory)).toEqual([setup.directory, path])
    expect(branchesOf(setup.directory).sort()).toEqual([BRANCH, "main"])
  })

  test("leaves the session in the worktree, bound to the new branch with no mark, so that it is not stale", async () => {
    const setup = await strandedSetup()
    const path = worktreeOf(setup, BRANCH)
    await failure(enter(setup, ARGS))
    expect(runOf(setup).location.directory).toBe(path)
    expect(heldBinding(setup)).toEqual({ ...boundBefore(setup), branch: BRANCH, moved: runOf(setup).time.idle! })
    expect(movesOf(setup).map((move) => move.body)).toEqual([{ directory: path }, { directory: setup.directory }])
  })

  test("is the same when the session cannot even be read, and its binding is not written", async () => {
    const setup = await strandedSetup()
    afterRequest(setup.runtime, "POST", MOVE, (nth) => {
      if (nth === 2) setup.service.failNext(SESSION, new Response("{}", { status: 500 }))
    })
    const error = await failure(enter(setup, ARGS))
    expect(error.details).toEqual({ left: ["session", "worktree", "branch"] })
    expect(worktreesOf(setup.directory)).toHaveLength(2)
    expect(branchesOf(setup.directory)).toHaveLength(2)
    expect(heldBinding(setup)).toEqual({ ...boundBefore(setup), branch: BRANCH, moved: runOf(setup).time.idle! })
  })
})

describe("an undo that cannot put everything back", () => {
  test("says the worktree is left when git cannot remove it, and keeps the first error's code", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    const path = worktreeOf(setup, BRANCH)
    afterRequest(setup.runtime, "GET", PLUGIN, (nth) => {
      if (nth === 1) git(setup.directory, "worktree", "lock", path)
    })
    setup.service.failNext(MOVE, serviceRefusal(400, "InvalidRequestError", "Directory does not exist"))
    const error = await failure(enter(setup, ARGS))
    expect(error.code).toBe("invalid_argument")
    expect(error.details).toEqual({ left: ["worktree"] })
    expect(error.message).toContain(`the worktree "${path}" was not removed`)
    expect(writesOf(setup.service).filter((write) => write.endsWith("/move"))).toHaveLength(1)
    expect(heldBinding(setup)).toEqual(boundBefore(setup))
  })
})

describe("the error of a failed call", () => {
  const made = { sessionID: RUN, path: "/root/repo/feature-one", branch: BRANCH } as Made

  test("is the first error itself when nothing is left", () => {
    const first = new ToolError("stale", "first")
    expect(enterFailedWith(first, made, { left: [], stillInside: false })).toBe(first)
  })

  test("keeps the code, the message and the other details, and names every part that is left", () => {
    const first = new ToolError("invalid_argument", "first.", { details: { reason: "r" } })
    const error = enterFailedWith(first, made, {
      left: ["session", "worktree", "branch"],
      stillInside: false,
    }) as ToolError
    expect([error.code, error.details]).toEqual([
      "invalid_argument",
      { reason: "r", left: ["session", "worktree", "branch"] },
    ])
    expect(error.message).toBe(
      'first. It could not be undone completely: the binding of session ses_run was not put back; the worktree "/root/repo/feature-one" was not removed; the branch "feature/one" was not deleted.',
    )
    expect(error.cause).toBe(first)
  })

  test("says a session that is still inside is, where, and which tool removes the worktree and the branch", () => {
    const first = new ToolError("upstream_error", "first.")
    const error = enterFailedWith(first, made, {
      left: ["session", "worktree", "branch"],
      stillInside: true,
    }) as ToolError
    expect(error.message).toBe(
      'first. It could not be undone completely: session ses_run is still in the worktree at "/root/repo/feature-one" on branch "feature/one", and neither was removed; opencode_worktree_leave removes them once the session can be moved.',
    )
  })

  test("is a cancellation, or any error that is not a ToolError, as it is", () => {
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" })
    expect(enterFailedWith(abort, made, { left: ["worktree"], stillInside: false })).toBe(abort)
  })
})
