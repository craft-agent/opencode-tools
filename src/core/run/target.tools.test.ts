import { afterEach, describe, expect, test } from "bun:test"
import { wholeCallDescription } from "../describe"
import { writeTargets } from "../targets"
import type { ToolSpec } from "../tool"
import { opencodeRunFork } from "./fork.tool"
import { cleanup } from "./git.testing"
import { opencodeRunInterrupt } from "./interrupt.tool"
import { seedRun, startSetup } from "./start.testing"
import { opencodeRunStart, opencodeRunStartWrite } from "./start.tool"
import { opencodeRunSteer } from "./steer.tool"
import { linkedWorktrees, targetUnder, widenedContext } from "./target.testing"

afterEach(cleanup)

const BRIEF = "Review the diff."

type Call = {
  name: string
  spec: ToolSpec
  role: "plan" | "build"
  /** The arguments of a call that writes in `directory`, where `session` is a run. */
  args: (session: string, directory: string) => Record<string, unknown>
}

const CALLS: Call[] = [
  {
    name: "a start in a directory",
    spec: opencodeRunStart,
    role: "plan",
    args: (_, directory) => ({ role: "plan", brief: BRIEF, directory }),
  },
  {
    name: "a start of a continued session",
    spec: opencodeRunStart,
    role: "plan",
    args: (session) => ({ role: "plan", brief: BRIEF, session }),
  },
  {
    name: "a write start in a directory",
    spec: opencodeRunStartWrite,
    role: "build",
    args: (_, directory) => ({ role: "build", brief: BRIEF, directory }),
  },
  {
    name: "a write start of a continued session",
    spec: opencodeRunStartWrite,
    role: "build",
    args: (session) => ({ role: "build", brief: BRIEF, session }),
  },
  { name: "a steer", spec: opencodeRunSteer, role: "plan", args: (session) => ({ session, message: "Go on." }) },
  { name: "an interrupt", spec: opencodeRunInterrupt, role: "plan", args: (session) => ({ session }) },
  { name: "a fork", spec: opencodeRunFork, role: "plan", args: (session) => ({ session }) },
]

/**
 * A run of the call's role in `directory`, the call's arguments for it, and the
 * context with the setting off and on.
 */
async function prepared(call: Call, directory: string, root: string) {
  const setup = await startSetup()
  await seedRun(setup, "ses_run", call.role, { directory })
  const widened = widenedContext(setup.ctx, root)
  return { setup, args: call.args("ses_run", directory), widened }
}

describe("the write tools with target_worktree_root", () => {
  test.each(CALLS)("$name names the root for every worktree under it only with the setting on", async (call) => {
    const { root, worktrees } = await linkedWorktrees(2)
    for (const worktree of worktrees) {
      const { setup, args, widened } = await prepared(call, worktree, root)
      expect(await writeTargets(call.spec, args, widened)).toEqual([targetUnder(root)])
      expect(await writeTargets(call.spec, args, setup.ctx)).toEqual([worktree])
    }
  })

  test.each(CALLS)("$name shows the worktree first and pins it only with the setting on", async (call) => {
    const { root, worktrees } = await linkedWorktrees()
    const { setup, args, widened } = await prepared(call, worktrees[0]!, root)
    const on = (await wholeCallDescription(call.spec, args, widened))!
    expect(on.facts[0]).toEqual({ label: "Worktree", value: '"acme/side-1"' })
    expect(on.pins).toEqual({ worktree: worktrees[0]! })
    const { pins: _, ...unpinned } = on
    expect(await wholeCallDescription(call.spec, args, setup.ctx)).toStrictEqual({
      ...unpinned,
      facts: on.facts.slice(1),
    })
  })

  test.each(CALLS)("$name keeps a main checkout outside the root as it is", async (call) => {
    const { main, root } = await linkedWorktrees()
    const { args, widened } = await prepared(call, main, root)
    expect(await writeTargets(call.spec, args, widened)).toEqual([main])
    const { facts, pins } = (await wholeCallDescription(call.spec, args, widened))!
    expect(facts.map((fact) => fact.label)).not.toContain("Worktree")
    expect(pins).toBeUndefined()
  })

  test("a start of a continued session asks the service nothing to describe it with the setting off", async () => {
    const setup = await startSetup()
    const args = { role: "plan", brief: BRIEF, session: "ses_none" }
    expect(await wholeCallDescription(opencodeRunStart, args, setup.ctx)).toBeDefined()
    expect(setup.service.requests).toEqual([])
  })

  test("a start refuses to describe a session that is not the caller's with the setting on", async () => {
    const { root } = await linkedWorktrees()
    const setup = await startSetup()
    const args = { role: "plan", brief: BRIEF, session: "ses_none" }
    const ctx = widenedContext(setup.ctx, root)
    await expect(Promise.resolve(opencodeRunStart.describe!(args, ctx))).rejects.toMatchObject({ code: "not_found" })
  })
})
