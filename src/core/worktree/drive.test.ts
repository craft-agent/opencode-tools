import { afterEach, describe, expect, test } from "bun:test"
import { rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { unreadMessage } from "../run/control.testing"
import { cleanup, git } from "../run/git.testing"
import { readRun } from "../run/read.testing"
import { startReadOnly, startWrite } from "../run/start.testing"
import { failure } from "../service/read.testing"
import { fakeEnd, fakeReply, fakeSession } from "../service/testing"
import { branchesOf, enter, enterSetup, worktreeOf, worktreesOf, type EnterSetup } from "./enter.testing"
import { leave } from "./leave.testing"

afterEach(cleanup)

const BRANCH = "feature/drive"
const AFTER_TURN_MS = 1000

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  )

/** Ends a turn of `session` as `outcome`, with `reply` when there is one, and moves the clock on. */
function endTurn(setup: EnterSetup, session: string, outcome: "succeeded" | "interrupted", reply?: string): void {
  if (reply) fakeReply(setup.service, session, reply)
  fakeEnd(setup.service, session, outcome)
  setup.service.clock.now += AFTER_TURN_MS
}

/** Starts a read-only run in the checkout whose turn has ended. */
async function plannedRun(setup: EnterSetup, reply: string): Promise<string> {
  const { session } = await startReadOnly({ role: "plan", brief: "Plan the fix." }, setup.ctx)
  endTurn(setup, session, "succeeded", reply)
  return session
}

describe("a run that moves between the checkout and a worktree", () => {
  test("a session that planned enters a worktree, builds there and leaves it once the branch has landed", async () => {
    const setup = await enterSetup({ cloned: true })
    const session = await plannedRun(setup, "The plan.")

    const entered = await enter(setup, { branch: BRANCH, base: "default" }, session)
    const path = worktreeOf(setup, BRANCH)
    expect(entered).toMatchObject({ session, branch: BRANCH })
    expect(worktreesOf(setup.directory)).toContain(path)
    expect(await readRun({ method: "get", session }, setup.ctx)).toMatchObject({
      result: "The plan.",
      directory: path,
      branch: BRANCH,
    })

    const sessions = setup.service.state.sessions.length
    const built = await startWrite({ role: "build", session, brief: "Build it." }, setup.ctx)
    expect(built).toMatchObject({ session, new: false, policy: "write" })
    expect(setup.service.state.sessions).toHaveLength(sessions)
    expect(fakeSession(setup.service, session).location.directory).toBe(path)
    expect(fakeSession(setup.service, session).prompts).toHaveLength(2)

    await writeFile(join(path, "built.txt"), "built")
    git(path, "add", ".")
    git(path, "commit", "-m", "build")
    endTurn(setup, session, "succeeded", "Built.")
    git(setup.origin!, "fetch", setup.directory, BRANCH)
    git(setup.origin!, "merge", "--ff-only", "FETCH_HEAD")

    const left = await leave(setup, session)
    expect(left).toMatchObject({ removed: path, moved_to: setup.directory, branch_deleted: true })
    expect(await exists(path)).toBe(false)
    expect(branchesOf(setup.directory)).toEqual(["main"])
    expect(fakeSession(setup.service, session).location.directory).toBe(setup.directory)
    expect(await readRun({ method: "get", session }, setup.ctx)).toMatchObject({
      result: "Built.",
      directory: setup.directory,
    })
  })

  test("a run that was interrupted in a worktree reads as interrupted after it left, and its changes cannot be read once the worktree is gone", async () => {
    const setup = await enterSetup()
    const session = await plannedRun(setup, "The plan.")

    await enter(setup, { branch: BRANCH, base: "head" }, session)
    const path = worktreeOf(setup, BRANCH)
    await startWrite({ role: "build", session, brief: "Build it." }, setup.ctx)
    endTurn(setup, session, "interrupted")
    expect(await readRun({ method: "get", session }, setup.ctx)).toMatchObject({ state: "interrupted" })

    fakeSession(setup.service, session).diff.push({
      file: "src/a.ts",
      patch: "@@ -1 +1 @@\n-old\n+new",
      additions: 1,
      deletions: 1,
      status: "modified",
    })
    expect(await readRun({ method: "changes", session }, setup.ctx)).toMatchObject({
      files: [{ file: "src/a.ts" }],
    })

    expect(await leave(setup, session)).toMatchObject({ branch_deleted: false, kept_because: "not_landed" })
    expect(branchesOf(setup.directory)).toContain(BRANCH)
    expect(await readRun({ method: "get", session }, setup.ctx)).toMatchObject({ state: "interrupted" })
    setup.service.state.missingDirectories.push(path)
    const gone = await readRun({ method: "changes", session }, setup.ctx)
    expect(gone).toMatchObject({ worktree_gone: true, files: [] })
  })

  test("a run is not moved while something waits for it, and a dirty worktree is not left", async () => {
    const setup = await enterSetup()
    const session = await plannedRun(setup, "The plan.")
    const path = worktreeOf(setup, BRANCH)

    unreadMessage(setup.service, session, "msg_waiting", "queue")
    const unread = await failure(enter(setup, { branch: BRANCH, base: "head" }, session))
    expect([unread.code, unread.details]).toEqual(["invalid_argument", { reason: "unread" }])
    expect(await exists(path)).toBe(false)

    fakeSession(setup.service, session).inbox.length = 0
    await enter(setup, { branch: BRANCH, base: "head" }, session)
    expect(await exists(path)).toBe(true)

    await writeFile(join(path, "scratch.txt"), "unsaved")
    const dirty = await failure(leave(setup, session))
    expect(dirty.details).toEqual({ reason: "dirty", files: ["scratch.txt"], total: 1 })
    expect(fakeSession(setup.service, session).location.directory).toBe(path)

    await rm(join(path, "scratch.txt"))
    expect(await leave(setup, session)).toMatchObject({ removed: path, moved_to: setup.directory })
    expect(await exists(path)).toBe(false)
  })
})
