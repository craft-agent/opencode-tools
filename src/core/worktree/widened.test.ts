import { afterEach, describe, expect, test } from "bun:test"
import { relative } from "node:path"
import { wholeCallDescription } from "../describe"
import { cleanup } from "../run/git.testing"
import { targetUnder, widenedContext } from "../run/target.testing"
import type { ToolContext } from "../tool"
import { writeTargets } from "../targets"
import { RUN, enterSetup, seedCompleted, type EnterSetup } from "./enter.testing"
import { opencodeWorktreeEnter } from "./enter.tool"
import { enteredSetup } from "./leave.testing"
import { opencodeWorktreeLeave } from "./leave.tool"

afterEach(cleanup)

const ENTER_ARGS = { session: RUN, branch: "feature/two", base: "head" }
const LEAVE_ARGS = { session: RUN }

/** The set-up's context, with targets widened to its worktree root. */
function widenedOf(setup: EnterSetup): ToolContext {
  return widenedContext(setup.ctx, setup.root)
}

describe("target_worktree_root on an enter", () => {
  test("names the root the session leaves, and the directory with the setting off", async () => {
    const setup = await enteredSetup()
    expect(await writeTargets(opencodeWorktreeEnter, ENTER_ARGS, widenedOf(setup))).toEqual([targetUnder(setup.root)])
    expect(await writeTargets(opencodeWorktreeEnter, ENTER_ARGS, setup.ctx)).toEqual([setup.path])
  })

  test("shows where the session moves from and pins it, only with the setting on", async () => {
    const setup = await enteredSetup()
    const plain = (await wholeCallDescription(opencodeWorktreeEnter, ENTER_ARGS, setup.ctx))!
    expect(plain).not.toHaveProperty("pins")
    expect(plain.facts.map((fact) => fact.label)).toEqual(["Role", "Branch", "Base", "Worktree"])
    expect(await wholeCallDescription(opencodeWorktreeEnter, ENTER_ARGS, widenedOf(setup))).toEqual({
      ...plain,
      facts: [{ label: "From", value: `"${relative(setup.root, setup.path)}"` }, ...plain.facts],
      pins: { worktree: setup.path },
    })
  })

  test("leaves a session in a main checkout outside the root as it is", async () => {
    const setup = await enterSetup()
    await seedCompleted(setup)
    const widened = widenedOf(setup)
    expect(await writeTargets(opencodeWorktreeEnter, ENTER_ARGS, widened)).toEqual([setup.directory])
    const described = await wholeCallDescription(opencodeWorktreeEnter, ENTER_ARGS, widened)
    expect(described).toEqual((await wholeCallDescription(opencodeWorktreeEnter, ENTER_ARGS, setup.ctx))!)
    expect(described).not.toHaveProperty("pins")
  })
})

describe("target_worktree_root on a leave", () => {
  test("names the root as the target, and the directory with the setting off", async () => {
    const setup = await enteredSetup()
    expect(await writeTargets(opencodeWorktreeLeave, LEAVE_ARGS, widenedOf(setup))).toEqual([targetUnder(setup.root)])
    expect(await writeTargets(opencodeWorktreeLeave, LEAVE_ARGS, setup.ctx)).toEqual([setup.path])
  })

  test("shows its worktree first by its path under the root, in place of the whole path, and pins it", async () => {
    const setup = await enteredSetup()
    const plain = (await wholeCallDescription(opencodeWorktreeLeave, LEAVE_ARGS, setup.ctx))!
    expect(plain).not.toHaveProperty("pins")
    expect(plain.facts.map((fact) => fact.label)).toEqual(["Role", "Worktree", "Branch", "Sessions"])
    expect(await wholeCallDescription(opencodeWorktreeLeave, LEAVE_ARGS, widenedOf(setup))).toEqual({
      ...plain,
      facts: [
        { label: "Worktree", value: `"${relative(setup.root, setup.path)}"` },
        ...plain.facts.filter((fact) => fact.label !== "Worktree"),
      ],
      pins: { worktree: setup.path },
    })
  })
})
