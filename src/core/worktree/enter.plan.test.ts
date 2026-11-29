import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, symlink } from "node:fs/promises"
import { dirname } from "node:path"
import { unownedSessions, unreadMessage, writesOf } from "../run/control.testing"
import { cleanup, git } from "../run/git.testing"
import { SETTLING_MS } from "../run/state"
import { SESSION_NOT_FOUND } from "../service/errors"
import { failure } from "../service/read.testing"
import { fakeChild } from "../service/testing"
import {
  RUN,
  boundBefore,
  branchesOf,
  check,
  enter,
  enterSetup,
  foldersUnder,
  heldBinding,
  runOf,
  seedCompleted,
  worktreeOf,
  worktreesOf,
  type EnterSetup,
} from "./enter.testing"

afterEach(cleanup)

const BRANCH = "feature/one"

/** The arguments of a call that enters at HEAD, so that no remote is needed. */
const at = (branch = BRANCH) => ({ branch, base: "head" })

/** What the checks of the gate and the checks of an execute refuse a call with, which must be the same. */
async function refusedBoth(setup: EnterSetup, input: Record<string, unknown> = at(), session = RUN) {
  const gated = await failure(check(setup, input, session))
  const executed = await failure(enter(setup, input, session))
  expect([executed.code, executed.message, executed.details]).toEqual([gated.code, gated.message, gated.details])
  return gated
}

/** That a refused call made no worktree, no branch and no folder, and sent the service nothing that changes it. */
async function madeNothing(setup: EnterSetup): Promise<void> {
  expect(worktreesOf(setup.directory)).toEqual([setup.directory])
  expect(branchesOf(setup.directory)).toEqual(["main"])
  expect(await foldersUnder(setup.root)).toEqual([])
  expect(writesOf(setup.service)).toEqual([])
}

describe("a run that cannot be moved", () => {
  test("is refused as running while its session is active", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    setup.service.state.active.push(RUN)
    const error = await refusedBoth(setup)
    expect([error.code, error.message, error.details]).toEqual([
      "invalid_argument",
      `Session ${RUN} is running; a move needs it idle.`,
      { reason: "running" },
    ])
    await madeNothing(setup)
  })

  test("is refused as running while only a subagent of it is active", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    fakeChild(setup.service, RUN)
    expect((await refusedBoth(setup)).details).toEqual({ reason: "running" })
    await madeNothing(setup)
  })

  test("is refused as unended when its turn stopped without its end", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    const run = runOf(setup)
    delete run.time.idle
    delete run.outcome
    run.time.busy = setup.service.clock.now
    setup.service.clock.now += SETTLING_MS + 1
    const error = await refusedBoth(setup)
    expect([error.code, error.details]).toEqual(["invalid_argument", { reason: "unended" }])
    await madeNothing(setup)
  })

  test("is refused as unread for a queued prompt", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    unreadMessage(setup.service, RUN, "msg_queued", "queue")
    const error = await refusedBoth(setup)
    expect([error.code, error.details]).toEqual(["invalid_argument", { reason: "unread" }])
    await madeNothing(setup)
  })

  test("is refused as unread for a report", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    runOf(setup).inbox.push({
      id: "msg_report",
      sessionID: RUN,
      time: { created: setup.service.clock.now },
      type: "synthetic",
      delivery: "queue",
      payload: { text: "A command ended." },
    })
    expect((await refusedBoth(setup)).details).toEqual({ reason: "unread" })
    await madeNothing(setup)
  })
})

describe("a branch that cannot be made", () => {
  test.each(["a..b", "-dash", "has space", "end/", "@{-1}"])("is refused as branch for %p", async (branch) => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    const error = await refusedBoth(setup, at(branch))
    expect([error.code, error.details]).toEqual(["invalid_argument", { reason: "branch" }])
    await madeNothing(setup)
  })

  test("is refused as branch_exists for a branch the repository has", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    git(setup.directory, "branch", "taken")
    const error = await refusedBoth(setup, at("taken"))
    expect([error.code, error.details]).toEqual(["invalid_argument", { reason: "branch_exists" }])
    expect(worktreesOf(setup.directory)).toEqual([setup.directory])
    expect(await foldersUnder(setup.root)).toEqual([])
    expect(writesOf(setup.service)).toEqual([])
  })
})

describe("a destination that is taken", () => {
  test("is refused as path_exists, naming the path, for a folder", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    const path = worktreeOf(setup, BRANCH)
    await mkdir(path, { recursive: true })
    const error = await refusedBoth(setup)
    expect([error.code, error.details]).toEqual(["invalid_argument", { reason: "path_exists" }])
    expect(error.message).toContain(`"${path}"`)
    expect(worktreesOf(setup.directory)).toEqual([setup.directory])
    expect(branchesOf(setup.directory)).toEqual(["main"])
    expect(writesOf(setup.service)).toEqual([])
  })

  test("is refused as path_exists for a dangling symlink", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    const path = worktreeOf(setup, BRANCH)
    await mkdir(dirname(path), { recursive: true })
    await symlink(`${setup.root}/nowhere`, path)
    const error = await refusedBoth(setup)
    expect([error.code, error.details]).toEqual(["invalid_argument", { reason: "path_exists" }])
    expect(writesOf(setup.service)).toEqual([])
  })

  test("is refused as path_exists for another branch whose folder is the same", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    await mkdir(worktreeOf(setup, "a/b"), { recursive: true })
    expect((await refusedBoth(setup, at("a-b"))).details).toEqual({ reason: "path_exists" })
    expect(writesOf(setup.service)).toEqual([])
  })
})

describe("a session that is not the run's own", () => {
  test("is stale once it has left its branch, and nothing is made", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    git(setup.directory, "checkout", "-b", "side")
    const error = await refusedBoth(setup)
    expect(error.code).toBe("stale")
    expect(error.message).toContain(
      `Session ${RUN} has left the worktree it was bound to (branch was "main", is "side")`,
    )
    expect(worktreesOf(setup.directory)).toEqual([setup.directory])
    expect(writesOf(setup.service)).toEqual([])
  })

  test("is not found for another caller's run, a person's own, a subagent's and a missing one", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    for (const session of unownedSessions(setup.service)) {
      const error = await refusedBoth(setup, at(), session)
      expect([error.code, error.message]).toEqual(["not_found", SESSION_NOT_FOUND])
    }
    await madeNothing(setup)
    expect(heldBinding(setup)).toEqual(boundBefore(setup))
  })
})
