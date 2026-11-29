import { afterEach, describe, expect, test } from "bun:test"
import { withBinding } from "../run/binding"
import { afterRequest, writesOf } from "../run/control.testing"
import { cleanup } from "../run/git.testing"
import { failure } from "../service/read.testing"
import {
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
  worktreesOf,
  type EnterSetup,
} from "./enter.testing"

afterEach(cleanup)

const BRANCH = "feature/one"
const ARGS = { branch: BRANCH, base: "head" }
const SESSION = /\/api\/session\/[^/]+$/
const PLUGIN = /\/api\/plugin$/
const OTHER_CALL = "other-call"
const TAKEN = `Another call is continuing session ${RUN}; try again in a moment.`

/** Makes the run's binding carry the mark of another call, as if that call had marked the session meanwhile. */
function takeOver(setup: EnterSetup): void {
  const run = runOf(setup)
  run.metadata = withBinding(
    run.metadata,
    boundBefore(setup, { starting: { at: setup.service.clock.now, token: OTHER_CALL } }),
  )
}

describe("the mark of an enter", () => {
  test("is written before anything is made, and is gone from the binding when the call has moved the session", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    let marked: string | undefined
    afterRequest(setup.runtime, "PATCH", SESSION, (nth) => {
      if (nth === 1) marked = heldBinding(setup)?.starting?.token
    })
    await enter(setup, ARGS)
    expect(marked).toBeString()
    expect(heldBinding(setup)).not.toHaveProperty("starting")
  })

  test("gives way as stale, with nothing made, when another call's mark is found at the read-back", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    afterRequest(setup.runtime, "PATCH", SESSION, () => takeOver(setup))
    const error = await failure(enter(setup, ARGS))
    expect([error.code, error.message]).toEqual(["stale", TAKEN])
    expect(worktreesOf(setup.directory)).toEqual([setup.directory])
    expect(branchesOf(setup.directory)).toEqual(["main"])
    expect(await foldersUnder(setup.root)).toEqual([])
    expect(writesOf(setup.service)).toEqual([`PATCH /api/session/${RUN}`])
    expect(heldBinding(setup)?.starting?.token).toBe(OTHER_CALL)
  })

  test("is taken back at the read-back's failure while it is still this call's", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    afterRequest(setup.runtime, "PATCH", SESSION, () =>
      setup.service.failNext(SESSION, new Response("{}", { status: 500 })),
    )
    const error = await failure(enter(setup, ARGS))
    expect(error.code).toBe("upstream_error")
    expect(heldBinding(setup)).toEqual(boundBefore(setup))
    expect(await foldersUnder(setup.root)).toEqual([])
  })

  test("gives way as stale at the second look, with the worktree, the branch and the folders gone again and the session where it was", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    afterRequest(setup.runtime, "GET", PLUGIN, (nth) => {
      if (nth === 1) takeOver(setup)
    })
    const error = await failure(enter(setup, ARGS))
    expect([error.code, error.message]).toEqual(["stale", TAKEN])
    expect(error.details).toBeUndefined()
    expect(worktreesOf(setup.directory)).toEqual([setup.directory])
    expect(branchesOf(setup.directory)).toEqual(["main"])
    expect(await foldersUnder(setup.root)).toEqual([])
    expect(runOf(setup).location.directory).toBe(setup.directory)
    expect(movesOf(setup)).toEqual([])
  })

  test("leaves the other call's mark on the binding when it gives way at the second look", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    afterRequest(setup.runtime, "GET", PLUGIN, (nth) => {
      if (nth === 1) takeOver(setup)
    })
    await failure(enter(setup, ARGS))
    expect(heldBinding(setup)?.starting?.token).toBe(OTHER_CALL)
    expect(writesOf(setup.service)).toEqual([`PATCH /api/session/${RUN}`])
  })
})
