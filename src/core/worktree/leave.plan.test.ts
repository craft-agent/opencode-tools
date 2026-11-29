import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { unownedSessions, unreadMessage, writesOf } from "../run/control.testing"
import { cleanup, git, tempDir } from "../run/git.testing"
import { LIST_PAGE_SIZE, MAX_FILE_NAME } from "../run/read.schemas"
import { requestsTo } from "../run/start.testing"
import { SESSION_NOT_FOUND } from "../service/errors"
import { failure } from "../service/read.testing"
import { fakeChild } from "../service/testing"
import { RUN, enterSetup, heldBinding, runOf, seedCompleted, worktreesOf, type EnterSetup } from "./enter.testing"
import { MAX_DIRTY_FILES } from "./leave.checks"
import { MAX_SESSION_PAGES } from "./leave.occupants"
import { BRANCH, checkLeave, detach, enteredSetup, leave, seedOccupant, type LeaveSetup } from "./leave.testing"

afterEach(cleanup)

/** What the checks of the gate and the checks of an execute refuse a call with, which must be the same. */
async function refusedBoth(setup: EnterSetup, session = RUN) {
  const gated = await failure(checkLeave(setup, session))
  const executed = await failure(leave(setup, session))
  expect([executed.code, executed.message, executed.details]).toEqual([gated.code, gated.message, gated.details])
  return gated
}

/** That a refused call left the worktree, the branch and the session as they were, and sent the service nothing that changes it. */
async function movedNothing(setup: LeaveSetup, writes: string[]): Promise<void> {
  expect(worktreesOf(setup.directory)).toEqual([setup.directory, setup.path])
  expect(runOf(setup).location.directory).toBe(setup.path)
  expect(writesOf(setup.service)).toEqual(writes)
}

describe("a worktree that is not one to leave", () => {
  test("is refused as main_checkout when the session is in the repository's main checkout", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    const error = await refusedBoth(setup)
    expect([error.code, error.details]).toEqual(["invalid_argument", { reason: "main_checkout" }])
    expect(error.message).toContain("is in the repository's main checkout")
    expect(error.message).toContain("nothing to leave")
    expect(writesOf(setup.service)).toEqual([])
  })

  test("is refused as outside_root, naming the root, when the worktree is not under it", async () => {
    const setup = await enteredSetup()
    const root = await tempDir()
    setup.ctx = { ...setup.ctx, options: { ...setup.ctx.options, worktree_root: root } }
    const writes = writesOf(setup.service)
    const error = await refusedBoth(setup)
    expect([error.code, error.details]).toEqual(["invalid_argument", { reason: "outside_root" }])
    expect(error.message).toContain(`"${root}"`)
    expect(error.message).toContain("remove only worktrees under it")
    await movedNothing(setup, writes)
  })

  test("is refused as outside_root when the worktree is the root itself", async () => {
    const setup = await enteredSetup()
    setup.ctx = { ...setup.ctx, options: { ...setup.ctx.options, worktree_root: setup.path } }
    expect((await refusedBoth(setup)).details).toEqual({ reason: "outside_root" })
  })

  test("is refused as locked when git has locked it", async () => {
    const setup = await enteredSetup()
    git(setup.directory, "worktree", "lock", setup.path)
    const writes = writesOf(setup.service)
    expect((await refusedBoth(setup)).details).toEqual({ reason: "locked" })
    await movedNothing(setup, writes)
  })
})

describe("a session that is not the run's own", () => {
  test("is stale once it has left its branch", async () => {
    const setup = await enteredSetup()
    git(setup.path, "checkout", "-b", "side")
    const error = await refusedBoth(setup)
    expect(error.code).toBe("stale")
    expect(error.message).toContain(`Session ${RUN} has left the worktree it was bound to (branch was "${BRANCH}"`)
  })

  test("is not found for another caller's run, a person's own, a subagent's and a missing one", async () => {
    const setup = await enteredSetup()
    const writes = writesOf(setup.service)
    for (const session of unownedSessions(setup.service)) {
      const error = await refusedBoth(setup, session)
      expect([error.code, error.message]).toEqual(["not_found", SESSION_NOT_FOUND])
    }
    expect(writesOf(setup.service)).toEqual(writes)
  })
})

describe("a session that runs in the worktree", () => {
  test("is refused as running for the run's own session", async () => {
    const setup = await enteredSetup()
    setup.service.state.active.push(RUN)
    const writes = writesOf(setup.service)
    expect((await refusedBoth(setup)).details).toEqual({ reason: "running" })
    await movedNothing(setup, writes)
  })

  test.each(["other", "person"] as const)("is refused as running for a session of %p", async (owner) => {
    const setup = await enteredSetup()
    seedOccupant(setup, "ses_busy", owner)
    setup.service.state.active.push("ses_busy")
    const writes = writesOf(setup.service)
    expect((await refusedBoth(setup)).details).toEqual({ reason: "running" })
    await movedNothing(setup, writes)
  })

  test("is refused as running for a subagent of a session there that works in another directory", async () => {
    const setup = await enteredSetup()
    fakeChild(setup.service, RUN).location.directory = setup.directory
    const error = await refusedBoth(setup)
    expect(error.details).toEqual({ reason: "running" })
    expect(error.message).toContain("or in the run of a session there")
  })

  test("is not one that runs in the main checkout", async () => {
    const setup = await enteredSetup()
    seedOccupant(setup, "ses_elsewhere", "person").location.directory = setup.directory
    setup.service.state.active.push("ses_elsewhere")
    await checkLeave(setup)
  })
})

describe("a session of the caller's that cannot be moved", () => {
  test("is refused as unread, whichever of the caller's sessions it is, and nothing moves", async () => {
    const setup = await enteredSetup()
    seedOccupant(setup, "ses_second")
    unreadMessage(setup.service, "ses_second", "msg_queued", "queue")
    const writes = writesOf(setup.service)
    const error = await refusedBoth(setup)
    expect([error.code, error.details]).toEqual(["invalid_argument", { reason: "unread" }])
    expect(error.message).toContain("ses_second")
    await movedNothing(setup, writes)
  })

  test("is refused as unread for the named session, and nothing moves", async () => {
    const setup = await enteredSetup()
    unreadMessage(setup.service, RUN, "msg_queued", "queue")
    const writes = writesOf(setup.service)
    expect((await refusedBoth(setup)).details).toEqual({ reason: "unread" })
    await movedNothing(setup, writes)
  })

  test("is not one of another caller's, or a person's own, whose inbox is not the caller's to look at", async () => {
    const setup = await enteredSetup()
    unreadMessage(setup.service, seedOccupant(setup, "ses_theirs", "other").id, "msg_queued", "queue")
    unreadMessage(setup.service, seedOccupant(setup, "ses_person", "person").id, "msg_queued", "queue")
    await checkLeave(setup)
  })
})

describe("a worktree with more sessions than a leave reads", () => {
  const READ = MAX_SESSION_PAGES * LIST_PAGE_SIZE

  /** Puts `count` sessions of another caller in the worktree, which already holds the run's own. */
  function crowd(setup: LeaveSetup, count: number): void {
    for (let index = 0; index < count; index += 1) seedOccupant(setup, `ses_other${index}`, "other")
  }

  test("is refused as too_many_sessions, naming how many a leave reads, and nothing moves", async () => {
    const setup = await enteredSetup()
    crowd(setup, READ)
    const writes = writesOf(setup.service)
    const error = await refusedBoth(setup)
    expect([error.code, error.details]).toEqual(["invalid_argument", { reason: "too_many_sessions" }])
    expect(error.message).toContain(`holds more sessions than a leave reads (${READ}), so none was moved`)
    expect(error.message).toContain("remove the sessions that are no longer needed, or move them by other means, first")
    await movedNothing(setup, writes)
  })

  /** The requests for the worktree's top-level sessions. */
  const pagesOf = (setup: LeaveSetup) =>
    requestsTo(setup.service, "/api/session").filter(
      (request) => request.query.parentID === "null" && request.query.directory === setup.path,
    )

  test("reads MAX_SESSION_PAGES pages of the worktree's sessions and no more", async () => {
    const setup = await enteredSetup()
    crowd(setup, READ)
    await failure(checkLeave(setup))
    expect(pagesOf(setup)).toHaveLength(MAX_SESSION_PAGES)
  })

  test("is not refused when the last page it reads is not full, and counts them all", async () => {
    const setup = await enteredSetup()
    crowd(setup, READ - 2)
    await checkLeave(setup)
    expect((await leave(setup)).left_behind).toBe(READ - 2)
  })

  test("is refused when the worktree holds exactly what a leave reads, since the last page it reads is full and has a cursor", async () => {
    const setup = await enteredSetup()
    crowd(setup, READ - 1)
    expect((await failure(checkLeave(setup))).details).toEqual({ reason: "too_many_sessions" })
    expect(pagesOf(setup)).toHaveLength(MAX_SESSION_PAGES)
  })

  test("reads one page when the worktree's sessions fit in it", async () => {
    const setup = await enteredSetup()
    crowd(setup, 2)
    await checkLeave(setup)
    expect(pagesOf(setup)).toHaveLength(1)
  })

  test("reads a second page, which comes back empty, when the worktree holds exactly one full page", async () => {
    const setup = await enteredSetup()
    crowd(setup, LIST_PAGE_SIZE - 1)
    await checkLeave(setup)
    expect(pagesOf(setup)).toHaveLength(2)
    expect((await leave(setup)).left_behind).toBe(LIST_PAGE_SIZE - 1)
  })
})

describe("a worktree that holds work", () => {
  test("is refused as dirty for a modified file, naming it", async () => {
    const setup = await enteredSetup()
    await writeFile(join(setup.path, "file.txt"), "changed")
    const writes = writesOf(setup.service)
    const error = await refusedBoth(setup)
    expect([error.code, error.details]).toEqual([
      "invalid_argument",
      { reason: "dirty", files: ["file.txt"], total: 1 },
    ])
    expect(error.message).toContain("1 file that is modified, staged or untracked; commit or discard it first")
    await movedNothing(setup, writes)
  })

  test("is refused as dirty for a staged file", async () => {
    const setup = await enteredSetup()
    await writeFile(join(setup.path, "staged.txt"), "x")
    git(setup.path, "add", "staged.txt")
    expect((await refusedBoth(setup)).details).toEqual({ reason: "dirty", files: ["staged.txt"], total: 1 })
  })

  test("is refused as dirty for an untracked file, and says how many files there are", async () => {
    const setup = await enteredSetup()
    await mkdir(join(setup.path, "folder"))
    await writeFile(join(setup.path, "folder", "a.txt"), "x")
    await writeFile(join(setup.path, "b.txt"), "x")
    const error = await refusedBoth(setup)
    expect(error.details).toEqual({ reason: "dirty", files: ["b.txt", "folder/a.txt"], total: 2 })
    expect(error.message).toContain("2 files that are modified, staged or untracked; commit or discard them first")
  })

  test("lists at most MAX_DIRTY_FILES files and counts them all, each name cut to one line", async () => {
    const setup = await enteredSetup()
    const total = MAX_DIRTY_FILES + 5
    for (let index = 0; index < total; index += 1) await writeFile(join(setup.path, `f${index}.txt`), "x")
    await writeFile(join(setup.path, `${"n".repeat(MAX_FILE_NAME + 20)}.txt`), "x")
    const error = await refusedBoth(setup)
    const details = error.details as { files: string[]; total: number }
    expect(details.total).toBe(total + 1)
    expect(details.files).toHaveLength(MAX_DIRTY_FILES)
    expect(details.files.every((file) => [...file].length <= MAX_FILE_NAME)).toBe(true)
  })

  test("is not made dirty by an ignored file", async () => {
    const setup = await enteredSetup()
    await writeFile(join(setup.path, ".gitignore"), "ignored.txt\n")
    git(setup.path, "add", ".gitignore")
    git(setup.path, "commit", "-m", "ignore")
    await writeFile(join(setup.path, "ignored.txt"), "x")
    await checkLeave(setup)
  })

  test("is refused as dirty, with the count of commits no ref holds, on a detached HEAD", async () => {
    const setup = await enteredSetup()
    detach(setup)
    git(setup.path, "commit", "--allow-empty", "-m", "one")
    git(setup.path, "commit", "--allow-empty", "-m", "two")
    const writes = writesOf(setup.service)
    const error = await refusedBoth(setup)
    expect([error.code, error.details]).toEqual(["invalid_argument", { reason: "dirty", commits: 2 }])
    expect(error.message).toContain("2 commits that no branch, tag or remote-tracking branch holds")
    expect(error.message).toContain("Put a branch on them first")
    expect(heldBinding(setup)).toMatchObject({ branch: null })
    await movedNothing(setup, writes)
  })

  test("is not made dirty by a detached HEAD at a commit a branch holds", async () => {
    const setup = await enteredSetup({ commit: true })
    detach(setup)
    await checkLeave(setup)
  })
})
