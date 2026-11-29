import { afterEach, describe, expect, test } from "bun:test"
import { rm } from "node:fs/promises"
import { withBinding } from "../run/binding"
import { writesOf } from "../run/control.testing"
import { cleanup, git } from "../run/git.testing"
import { readRun } from "../run/read.testing"
import { failure } from "../service/read.testing"
import { ENTER_RESERVE_MS } from "./enter.base"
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
  seedIdle,
  worktreeOf,
  worktreesOf,
} from "./enter.testing"
import { MIN_FETCH_MS } from "./git.remote"
import { shaOf } from "./git.testing"

afterEach(cleanup)

const BRANCH = "feature/one"
const PLUGIN = "/api/plugin"
const LOCATION = "location[directory]"

describe("an enter at HEAD", () => {
  test("makes the worktree on the new branch at the commit of HEAD, in the repository's folder under the root", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    const head = shaOf(setup.directory, "HEAD")
    const path = worktreeOf(setup, BRANCH)
    await enter(setup, { branch: BRANCH, base: "head" })
    expect(worktreesOf(setup.directory)).toEqual([setup.directory, path])
    expect(git(path, "branch", "--show-current").trim()).toBe(BRANCH)
    expect(shaOf(path, "HEAD")).toBe(head)
    expect(branchesOf(setup.directory).sort()).toEqual([BRANCH, "main"])
  })

  test("sends the move with the destination's real path after the service has loaded it", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    const path = worktreeOf(setup, BRANCH)
    await enter(setup, { branch: BRANCH, base: "head" })
    expect(movesOf(setup)).toEqual([{ path: `/api/session/${RUN}/move`, body: { directory: path } }])
    const requests = setup.service.requests
    const loads = requests.flatMap((request, index) =>
      request.path === PLUGIN && request.query[LOCATION] === path ? [index] : [],
    )
    const lastLoad = loads.at(-1) ?? -1
    const move = requests.findIndex((request) => request.path.endsWith("/move"))
    expect(lastLoad).toBeGreaterThan(-1)
    expect(move).toBeGreaterThan(lastLoad)
  })

  test("leaves the session in the worktree, bound to the new branch with no mark and the idle time the move left", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    const idleBefore = runOf(setup).time.idle
    const path = worktreeOf(setup, BRANCH)
    await enter(setup, { branch: BRANCH, base: "head" })
    expect(runOf(setup).location.directory).toBe(path)
    expect(runOf(setup).time.idle).not.toBe(idleBefore)
    expect(heldBinding(setup)).toEqual({ ...boundBefore(setup), branch: BRANCH, moved: runOf(setup).time.idle! })
    expect(heldBinding(setup)).not.toHaveProperty("starting")
  })

  test("keeps the choices and the model its binding holds", async () => {
    const setup = await enterSetup()
    const run = await seedCompleted(setup)
    const kept = { choices: { plan: "acme/model-2" }, model: "acme/model-2" }
    run.metadata = withBinding(run.metadata, boundBefore(setup, kept))
    await enter(setup, { branch: BRANCH, base: "head" })
    expect(heldBinding(setup)).toEqual({ ...boundBefore(setup, kept), branch: BRANCH, moved: runOf(setup).time.idle! })
  })

  test("keeps every other key of the session's metadata", async () => {
    const setup = await enterSetup()
    const run = await seedCompleted(setup)
    run.metadata = { other: { kept: [1] }, ...run.metadata }
    await enter(setup, { branch: BRANCH, base: "head" })
    expect(runOf(setup).metadata).toMatchObject({ other: { kept: [1] } })
  })

  test("returns where the branch starts, where the session was, nothing fetched and no warning", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    const head = shaOf(setup.directory, "HEAD")
    const result = await enter(setup, { branch: BRANCH, base: "head" })
    expect(result).toMatchObject({
      service_started: false,
      session: RUN,
      directory: worktreeOf(setup, BRANCH),
      branch: BRANCH,
      base: { ref: "HEAD", sha: head },
      moved_from: setup.directory,
      fetched: null,
      warnings: [],
    })
  })

  test("returns the run as it was before the move: a completed run keeps its result", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    const path = worktreeOf(setup, BRANCH)
    const result = await enter(setup, { branch: BRANCH, base: "head" })
    expect(result.run).toMatchObject({ state: "completed", result: REPLY, directory: path, branch: BRANCH })
    expect(result).not.toHaveProperty("run_error")
  })

  test("is read by the run's read as it was read before the move", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    const before = await readRun({ method: "get", session: RUN }, setup.ctx)
    await enter(setup, { branch: BRANCH, base: "head" })
    const after = await readRun({ method: "get", session: RUN }, setup.ctx)
    expect(after).toMatchObject({ state: before.state, result: REPLY })
    expect(after).toMatchObject({ directory: worktreeOf(setup, BRANCH), branch: BRANCH })
  })

  test("enters a run that never ran", async () => {
    const setup = await enterSetup()
    await seedIdle(setup)
    const result = await enter(setup, { branch: BRANCH, base: "head" })
    expect(result.directory).toBe(worktreeOf(setup, BRANCH))
    expect(runOf(setup).location.directory).toBe(worktreeOf(setup, BRANCH))
  })

  test("makes the folder of a branch with a slash with the slash as a hyphen", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    await enter(setup, { branch: "a/b/c", base: "head" })
    expect(worktreeOf(setup, "a/b/c")).toEndWith("/a-b-c")
    expect(worktreesOf(setup.directory)).toContain(worktreeOf(setup, "a/b/c"))
  })

  test("writes to the service only the mark, the move and the binding", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    await enter(setup, { branch: BRANCH, base: "head" })
    expect(writesOf(setup.service)).toEqual([
      `PATCH /api/session/${RUN}`,
      `POST /api/session/${RUN}/move`,
      `PATCH /api/session/${RUN}`,
    ])
  })
})

describe("an enter at the default branch of origin", () => {
  test("starts at origin's default branch after a fetch, which brought a commit made since the clone", async () => {
    const setup = await enterSetup({ cloned: true })
    await seedCompleted(setup)
    git(setup.origin!, "commit", "--allow-empty", "-m", "second")
    const advanced = shaOf(setup.origin!, "HEAD")
    expect(shaOf(setup.directory, "origin/main")).not.toBe(advanced)
    const result = await enter(setup, { branch: BRANCH, base: "default" })
    expect(result).toMatchObject({ base: { ref: "origin/main", sha: advanced }, fetched: true, warnings: [] })
    expect(shaOf(worktreeOf(setup, BRANCH), "HEAD")).toBe(advanced)
  })

  test("is the default when base is left out", async () => {
    const setup = await enterSetup({ cloned: true })
    await seedCompleted(setup)
    git(setup.origin!, "commit", "--allow-empty", "-m", "second")
    const result = await enter(setup, { branch: BRANCH })
    expect(result).toMatchObject({ base: { ref: "origin/main", sha: shaOf(setup.origin!, "HEAD") }, fetched: true })
  })

  test("starts at the last fetched commit with a warning when the fetch fails", async () => {
    const setup = await enterSetup({ cloned: true })
    await seedCompleted(setup)
    const fetchedBefore = shaOf(setup.directory, "origin/main")
    git(setup.origin!, "commit", "--allow-empty", "-m", "second")
    await rm(setup.origin!, { recursive: true, force: true })
    const result = await enter(setup, { branch: BRANCH })
    expect(result).toMatchObject({ base: { ref: "origin/main", sha: fetchedBefore }, fetched: false })
    expect(result.warnings).toEqual([
      "Origin was not fetched, so the branch starts where the last fetch left its default branch, origin/main.",
    ])
    expect(shaOf(worktreeOf(setup, BRANCH), "HEAD")).toBe(fetchedBefore)
  })

  test("skips the fetch with a warning when the call's time leaves less than the reserve and the least a fetch is worth", async () => {
    const waitSeconds = (ENTER_RESERVE_MS + MIN_FETCH_MS - 1000) / 1000
    const setup = await enterSetup({ cloned: true, waitSeconds })
    await seedCompleted(setup)
    git(setup.origin!, "commit", "--allow-empty", "-m", "second")
    const fetchedBefore = shaOf(setup.directory, "origin/main")
    const result = await enter(setup, { branch: BRANCH })
    expect(result).toMatchObject({ base: { sha: fetchedBefore }, fetched: false })
    expect(result.warnings).toHaveLength(1)
  })

  test("fetches when the call's time leaves the reserve and the least a fetch is worth", async () => {
    const waitSeconds = (ENTER_RESERVE_MS + MIN_FETCH_MS) / 1000
    const setup = await enterSetup({ cloned: true, waitSeconds })
    await seedCompleted(setup)
    expect((await enter(setup, { branch: BRANCH })).fetched).toBe(true)
  })

  test("is refused as no_remote with no origin, naming base head, and nothing is made", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    const error = await failure(enter(setup, { branch: BRANCH }))
    expect([error.code, error.details]).toEqual(["invalid_argument", { reason: "no_remote" }])
    expect(error.message).toContain('base "head"')
    expect(branchesOf(setup.directory)).toEqual(["main"])
    expect(await foldersUnder(setup.root)).toEqual([])
    expect(writesOf(setup.service)).toEqual([])
  })

  test("is refused as no_default, naming base head, when origin's default branch cannot be told", async () => {
    const setup = await enterSetup({ cloned: true })
    await seedCompleted(setup)
    git(setup.directory, "remote", "set-url", "origin", "/nonexistent/remote")
    git(setup.directory, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD")
    const error = await failure(enter(setup, { branch: BRANCH }))
    expect([error.code, error.details]).toEqual(["invalid_argument", { reason: "no_default" }])
    expect(error.message).toContain('base "head"')
    expect(branchesOf(setup.directory)).toEqual(["main"])
    expect(await foldersUnder(setup.root)).toEqual([])
    expect(writesOf(setup.service)).toEqual([])
  })
})

describe("an enter in a checkout with no commit", () => {
  test("is refused as no_commit at HEAD, and nothing is made", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    git(setup.directory, "update-ref", "-d", "refs/heads/main")
    const error = await failure(enter(setup, { branch: BRANCH, base: "head" }))
    expect([error.code, error.details]).toEqual(["invalid_argument", { reason: "no_commit" }])
    expect(await foldersUnder(setup.root)).toEqual([])
    expect(writesOf(setup.service)).toEqual([])
  })
})
