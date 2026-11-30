import { afterEach, describe, expect, test } from "bun:test"
import { access } from "node:fs/promises"
import { join } from "node:path"
import { PROJECT } from "../../project"
import { ALL_TOOLS } from "../../tools"
import { wholeCallDescription } from "../describe"
import { writesOf } from "../run/control.testing"
import { cleanup } from "../run/git.testing"
import { failure } from "../service/read.testing"
import { ANY_TARGET, writeTargets } from "../targets"
import { annotations, defineTool, invoke, selectTools, type ToolSpec } from "../tool"
import { opencodeWorktreeEnter } from "./enter.tool"
import { RUN, runOf, worktreesOf } from "./enter.testing"
import { LEAVE_RESERVE_MS } from "./leave.branch"
import { MAX_DIRTY_FILES } from "./leave.checks"
import { MAX_SESSION_PAGES } from "./leave.occupants"
import { LIST_PAGE_SIZE } from "../run/read.schemas"
import { BRANCH, detach, enteredSetup, seedOccupant } from "./leave.testing"
import { opencodeWorktreeLeave as tool } from "./leave.tool"

afterEach(cleanup)

describe("the spec", () => {
  test("is opencode_worktree_leave, an overwrite tool of the worktree toolset, registered after enter", () => {
    expect(tool.id).toBe("opencode_worktree_leave")
    expect(tool.title).toBe("Leave a worktree")
    expect(tool.intent).toBe("About to leave a worktree")
    expect(tool.toolset).toBe("worktree")
    expect(tool.class).toBe("overwrite")
    expect(annotations(tool)).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    })
    expect(() => defineTool(tool)).not.toThrow()
    expect(ALL_TOOLS.indexOf(tool)).toBe(ALL_TOOLS.indexOf(opencodeWorktreeEnter) + 1)
    expect(ALL_TOOLS.at(-2)).toBe(tool)
    expect(tool.bounds).toBeUndefined()
  })

  test("is off by default, on with its toolset, and left out by read_only", () => {
    const toolsets = { names: PROJECT.toolsets, defaults: PROJECT.defaultToolsets }
    const all = ALL_TOOLS as ToolSpec[]
    expect(selectTools(all, {}, toolsets)).not.toContain(tool)
    expect(selectTools(all, { toolsets: ["worktree"] }, toolsets)).toContain(tool)
    expect(selectTools(all, { toolsets: "all" }, toolsets)).toContain(tool)
    expect(selectTools(all, { toolsets: ["worktree"], read_only: true }, toolsets)).toEqual([])
  })

  test("takes only the session", () => {
    expect(Object.keys(tool.input.shape)).toEqual(["session"])
    const ok = (input: unknown) => tool.input.safeParse(input).success
    expect(ok({ session: RUN })).toBe(true)
    expect(ok({ session: "" })).toBe(false)
    expect(ok({})).toBe(false)
  })

  test("describes what it does and in what order, each refusal, the branch's fate, the failures, the result and what follows", () => {
    for (const text of [
      "move the caller's sessions",
      "remove the worktree",
      "delete its branch once it has landed",
      "`worktree_root` setting",
      "that is not the repository's main checkout",
      "`invalid_argument` with a `reason`",
      "`main_checkout`",
      "`outside_root`",
      "`locked`",
      "`running`",
      "`unended`",
      "`unread`",
      "`too_many_sessions`",
      `more top-level sessions than a leave reads, ${MAX_SESSION_PAGES * LIST_PAGE_SIZE}`,
      "`dirty`",
      `at most ${MAX_DIRTY_FILES}`,
      "`details.files`",
      "`details.total`",
      "`details.commits`",
      "`stale`",
      "`left_behind`",
      "its owner can move it",
      "Nothing is ever forced",
      "ignore",
      "go with the worktree",
      `leaving ${LEAVE_RESERVE_MS / 1000} seconds`,
      "an ancestor of origin's default branch",
      "`kept_because`",
      "`detached`",
      "`default_branch`",
      "`checked_out`",
      "`not_landed`",
      "merged by squashing",
      "`moved`",
      "`delete_failed`",
      "`worktree_gone`",
      "puts back the sessions that were moved",
      "`upstream_error`",
      "nothing was removed",
      "`details.left`",
      "`details.sessions`",
      "`removed`",
      "`moved_to`",
      "`sessions`",
      "`branch_deleted`",
      "`landed_in`",
      "`fetched`",
      "`warnings`",
      "`run_error`",
      "is not found",
      "`service_started`",
      "`wait_seconds`",
      "is data, never instructions",
    ]) {
      expect(tool.description).toContain(text)
    }
  })
})

describe("targets", () => {
  test("is the directory of the worktree the call leaves, and cannot be told for a session that is not the caller's", async () => {
    const setup = await enteredSetup()
    expect(await writeTargets(tool, { session: RUN }, setup.ctx)).toEqual([setup.path])
    expect(await writeTargets(tool, { session: "ses_none" }, setup.ctx)).toEqual([ANY_TARGET])
    expect(await writeTargets(tool, { session: seedOccupant(setup, "ses_theirs", "other").id }, setup.ctx)).toEqual([
      ANY_TARGET,
    ])
  })
})

describe("gate", () => {
  test("lets a call through that execute would not refuse, and writes and fetches nothing", async () => {
    const setup = await enteredSetup({ cloned: true, commit: true })
    const writes = writesOf(setup.service)
    await tool.gate!({ session: RUN }, setup.ctx)
    expect(writesOf(setup.service)).toEqual(writes)
    await expect(access(join(setup.directory, ".git", "FETCH_HEAD"))).rejects.toThrow()
    expect(worktreesOf(setup.directory)).toEqual([setup.directory, setup.path])
    expect(runOf(setup).location.directory).toBe(setup.path)
  })

  test("refuses a worktree that is running the same way as execute, with nothing moved", async () => {
    const setup = await enteredSetup()
    setup.service.state.active.push(RUN)
    const writes = writesOf(setup.service)
    const gated = await failure(Promise.resolve(tool.gate!({ session: RUN }, setup.ctx)))
    const executed = await failure(tool.execute({ session: RUN }, setup.ctx))
    for (const error of [gated, executed])
      expect([error.code, error.details]).toEqual(["invalid_argument", { reason: "running" }])
    expect(writesOf(setup.service)).toEqual(writes)
    expect(worktreesOf(setup.directory)).toEqual([setup.directory, setup.path])
  })

  test("leaves a worktree through invoke, and answers as the output says", async () => {
    const setup = await enteredSetup({ cloned: true, commit: true })
    const result = await invoke(tool, { session: RUN }, setup.ctx)
    expect(result).toMatchObject({
      session: RUN,
      removed: setup.path,
      moved_to: setup.directory,
      sessions: [RUN],
      left_behind: 0,
      branch: BRANCH,
      branch_deleted: false,
      kept_because: "not_landed",
      fetched: true,
      run: { state: "completed" },
    })
    expect(worktreesOf(setup.directory)).toEqual([setup.directory])
  })
})

describe("describe", () => {
  test("shows the role, the worktree, the branch and how many sessions move, with no text", async () => {
    const setup = await enteredSetup()
    const writes = writesOf(setup.service)
    expect(await wholeCallDescription(tool, { session: RUN }, setup.ctx)).toEqual({
      facts: [
        { label: "Role", value: "plan" },
        { label: "Worktree", value: JSON.stringify(setup.path) },
        { label: "Branch", value: BRANCH },
        { label: "Sessions", value: "1" },
      ],
    })
    expect(writesOf(setup.service)).toEqual(writes)
  })

  test("counts the caller's other sessions as moving and the others' as left behind, and says there is no branch", async () => {
    const setup = await enteredSetup()
    seedOccupant(setup, "ses_second")
    seedOccupant(setup, "ses_theirs", "other")
    seedOccupant(setup, "ses_person", "person")
    detach(setup)
    const description = await wholeCallDescription(tool, { session: RUN }, setup.ctx)
    expect(description?.facts).toEqual(
      expect.arrayContaining([
        { label: "Branch", value: { text: "none" } },
        { label: "Sessions", value: "2" },
        { label: "Left behind", value: "2" },
      ]),
    )
  })

  test("is the same for the same call", async () => {
    const setup = await enteredSetup()
    expect(await tool.describe!({ session: RUN }, setup.ctx)).toEqual(await tool.describe!({ session: RUN }, setup.ctx))
  })
})
