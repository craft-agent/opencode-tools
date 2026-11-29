import { afterEach, describe, expect, test } from "bun:test"
import { rm, stat } from "node:fs/promises"
import { withBinding } from "../run/binding"
import { writesOf } from "../run/control.testing"
import { cleanup, git } from "../run/git.testing"
import { readRun } from "../run/read.testing"
import {
  REPLY,
  RUN,
  boundBefore,
  branchesOf,
  foldersUnder,
  heldBinding,
  movesOf,
  runOf,
  worktreesOf,
} from "./enter.testing"
import { shaOf } from "./git.testing"
import { BRANCH, detach, enteredSetup, leave, refreshesOf, seedOccupant, type LeaveSetup } from "./leave.testing"

afterEach(cleanup)

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  )

/** Brings the commits of the worktree's branch into `origin`'s default branch as they are, by a fast-forward. */
function land(setup: LeaveSetup): void {
  git(setup.origin!, "fetch", setup.directory, BRANCH)
  git(setup.origin!, "merge", "--ff-only", "FETCH_HEAD")
}

describe("a leave of a worktree whose branch has not landed", () => {
  test("removes the worktree and keeps the branch, saying it has not landed", async () => {
    const setup = await enteredSetup({ cloned: true, commit: true })
    const result = await leave(setup)
    expect(await exists(setup.path)).toBe(false)
    expect(worktreesOf(setup.directory)).toEqual([setup.directory])
    expect(branchesOf(setup.directory).sort()).toEqual([BRANCH, "main"])
    expect(result).toMatchObject({
      session: RUN,
      removed: setup.path,
      moved_to: setup.directory,
      sessions: [RUN],
      left_behind: 0,
      branch: BRANCH,
      branch_deleted: false,
      landed_in: null,
      kept_because: "not_landed",
      fetched: true,
      warnings: [],
      service_started: false,
    })
  })

  test("leaves the session in the main checkout, bound to its branch with no mark and the idle time the move left", async () => {
    const setup = await enteredSetup({ commit: true })
    await leave(setup)
    expect(runOf(setup).location.directory).toBe(setup.directory)
    expect(heldBinding(setup)).toEqual({ ...boundBefore(setup), branch: "main", moved: runOf(setup).time.idle! })
    expect(heldBinding(setup)).not.toHaveProperty("starting")
  })

  test("keeps the choices and the model its binding holds", async () => {
    const setup = await enteredSetup({ commit: true })
    const kept = { choices: { plan: "acme/model-2" }, model: "acme/model-2" }
    runOf(setup).metadata = withBinding(runOf(setup).metadata, { ...heldBinding(setup)!, ...kept })
    await leave(setup)
    expect(heldBinding(setup)).toEqual({ ...boundBefore(setup, kept), branch: "main", moved: runOf(setup).time.idle! })
  })

  test("keeps every other key of the session's metadata", async () => {
    const setup = await enteredSetup({ commit: true })
    runOf(setup).metadata = { other: { kept: [1] }, ...runOf(setup).metadata }
    await leave(setup)
    expect(runOf(setup).metadata).toMatchObject({ other: { kept: [1] } })
  })

  test("returns the run as it was before the move: a completed run keeps its result", async () => {
    const setup = await enteredSetup({ commit: true })
    const result = await leave(setup)
    expect(result.run).toMatchObject({ state: "completed", result: REPLY, directory: setup.directory, branch: "main" })
    expect(result).not.toHaveProperty("run_error")
  })

  test("is read by the run's read as it was read before the move", async () => {
    const setup = await enteredSetup({ commit: true })
    const before = await readRun({ method: "get", session: RUN }, setup.ctx)
    await leave(setup)
    expect(await readRun({ method: "get", session: RUN }, setup.ctx)).toMatchObject({
      state: before.state,
      result: REPLY,
      directory: setup.directory,
    })
  })

  test("asks the service once to refresh its worktrees, for the project of the session", async () => {
    const setup = await enteredSetup({ commit: true })
    const projectID = runOf(setup).projectID
    await leave(setup)
    expect(refreshesOf(setup)).toEqual([{ body: { projectID } }])
  })

  test("goes on with a warning when the refresh fails", async () => {
    const setup = await enteredSetup({ cloned: true, commit: true })
    setup.service.failNext(/\/api\/worktree\/refresh$/, new Response("{}", { status: 500 }))
    const result = await leave(setup)
    expect(result.warnings).toEqual([expect.stringContaining("The service's list of worktrees was not refreshed")])
    expect(await exists(setup.path)).toBe(false)
  })

  test("removes the repository's folder under the root, which is empty, and keeps one that holds another worktree", async () => {
    const setup = await enteredSetup({ commit: true })
    expect(await foldersUnder(setup.root)).toHaveLength(1)
    await leave(setup)
    expect(await foldersUnder(setup.root)).toEqual([])

    const other = await enteredSetup({ commit: true })
    git(other.directory, "worktree", "add", "-b", "second", `${other.path}-second`)
    await leave(other)
    expect(await foldersUnder(other.root)).toHaveLength(1)
  })

  test("writes to the service only the mark, the move and the binding", async () => {
    const setup = await enteredSetup({ commit: true })
    const before = writesOf(setup.service).length
    await leave(setup)
    expect(writesOf(setup.service).slice(before)).toEqual([
      `PATCH /api/session/${RUN}`,
      `POST /api/session/${RUN}/move`,
      `PATCH /api/session/${RUN}`,
      "POST /api/worktree/refresh",
    ])
    expect(movesOf(setup).at(-1)).toEqual({ path: `/api/session/${RUN}/move`, body: { directory: setup.directory } })
  })
})

describe("a leave of a worktree whose branch has landed", () => {
  test("deletes the branch, saying where it landed, after a fetch that brought the landing", async () => {
    const setup = await enteredSetup({ cloned: true, commit: true })
    land(setup)
    const result = await leave(setup)
    expect(branchesOf(setup.directory)).toEqual(["main"])
    expect(result).toMatchObject({
      branch_deleted: true,
      landed_in: "origin/main",
      kept_because: null,
      fetched: true,
      warnings: [],
    })
  })

  test("keeps the branch as not landed when the same changes were merged as another commit", async () => {
    const setup = await enteredSetup({ cloned: true, commit: true })
    git(setup.origin!, "fetch", setup.directory, BRANCH)
    git(setup.origin!, "merge", "--squash", "FETCH_HEAD")
    git(setup.origin!, "commit", "-m", "squashed")
    const result = await leave(setup)
    expect(result).toMatchObject({ branch_deleted: false, kept_because: "not_landed", fetched: true })
    expect(branchesOf(setup.directory)).toContain(BRANCH)
  })

  test("proves it with the last fetch, and says origin was not fetched, when origin cannot be reached", async () => {
    const setup = await enteredSetup({ cloned: true, commit: true })
    land(setup)
    git(setup.directory, "fetch", "origin")
    await rm(setup.origin!, { recursive: true })
    const result = await leave(setup)
    expect(result).toMatchObject({ branch_deleted: true, landed_in: "origin/main", fetched: false })
    expect(result.warnings).toEqual([
      "Origin was not fetched, so the proof that the branch landed uses the last fetch.",
    ])
  })

  test("deletes a branch with no commit of its own, since its tip is in origin's default branch", async () => {
    const setup = await enteredSetup({ cloned: true })
    const result = await leave(setup)
    expect(result).toMatchObject({ branch_deleted: true, landed_in: "origin/main" })
    expect(branchesOf(setup.directory)).toEqual(["main"])
  })

  test("keeps the branch with a warning, and fetches nothing, when the repository has no origin", async () => {
    const setup = await enteredSetup({ commit: true })
    const result = await leave(setup)
    expect(result).toMatchObject({ branch_deleted: false, kept_because: "not_landed", fetched: null })
    expect(result.warnings).toHaveLength(1)
    expect(shaOf(setup.directory, BRANCH)).toBeTruthy()
  })
})

describe("a leave of a worktree on a detached HEAD", () => {
  test("removes a clean one and says there was no branch to settle", async () => {
    const setup = await enteredSetup({ commit: true })
    detach(setup)
    const result = await leave(setup)
    expect(result).toMatchObject({ branch: null, branch_deleted: false, kept_because: "detached", fetched: null })
    expect(await exists(setup.path)).toBe(false)
    expect(branchesOf(setup.directory).sort()).toEqual([BRANCH, "main"])
    expect(heldBinding(setup)).toMatchObject({ branch: "main" })
  })
})

describe("a leave with other sessions in the worktree", () => {
  test("moves the caller's other sessions too, and names every session it moved, the named one last", async () => {
    const setup = await enteredSetup({ commit: true })
    seedOccupant(setup, "ses_second")
    const result = await leave(setup)
    expect(result.sessions).toEqual(["ses_second", RUN])
    expect(
      movesOf(setup)
        .slice(-2)
        .map((move) => move.path),
    ).toEqual(["/api/session/ses_second/move", `/api/session/${RUN}/move`])
    const second = setup.service.state.sessions.find((session) => session.id === "ses_second")!
    expect(second.location.directory).toBe(setup.directory)
  })

  test("binds the other session to the main checkout's branch, as the named one", async () => {
    const setup = await enteredSetup({ commit: true })
    const second = seedOccupant(setup, "ses_second")
    await leave(setup)
    expect(second.metadata?.["opencode-tools"]).toMatchObject({
      caller: setup.ctx.caller,
      branch: "main",
      moved: second.time.idle,
    })
    expect(second.metadata?.["opencode-tools"]).not.toHaveProperty("starting")
  })

  test("leaves another caller's session and a person's own where they are, and counts them", async () => {
    const setup = await enteredSetup({ commit: true })
    const theirs = seedOccupant(setup, "ses_theirs", "other")
    const person = seedOccupant(setup, "ses_person", "person")
    const result = await leave(setup)
    expect(result).toMatchObject({ sessions: [RUN], left_behind: 2 })
    expect([theirs, person].map((session) => session.location.directory)).toEqual([setup.path, setup.path])
    expect(movesOf(setup).filter((move) => /ses_(theirs|person)/.test(move.path))).toEqual([])
  })
})
