import { afterEach, describe, expect, test } from "bun:test"
import { wholeCallDescription } from "../describe"
import { cleanup } from "../run/git.testing"
import { gitEnv, linkedWorktrees, targetUnder, widenedContext } from "../run/target.testing"
import { fakeSession } from "../service/testing"
import { writeTargets } from "../targets"
import { holdEntries, idleRun, keyOf, RUN } from "./instruction.testing"
import { opencodeInstructionRemove } from "./remove.tool"
import { opencodeInstructionSet } from "./set.tool"

afterEach(cleanup)

const KEY = keyOf("goal")

const CALLS = [
  { tool: opencodeInstructionSet, args: { session: RUN, key: KEY, value: "Use the other module." } },
  { tool: opencodeInstructionRemove, args: { session: RUN, key: KEY } },
]

/**
 * An idle run in a linked worktree under a root, holding the entry, with a
 * context that widens targets to the root and one that does not.
 */
async function setUp() {
  const { root, worktrees } = await linkedWorktrees()
  const setup = idleRun({ runtime: { env: gitEnv() } })
  fakeSession(setup.service, RUN).location.directory = worktrees[0]!
  holdEntries(setup.service, { [KEY]: "old" })
  return { ...setup, root, worktree: worktrees[0]!, widened: widenedContext(setup.ctx, root) }
}

describe("target_worktree_root", () => {
  test.each(CALLS)("$tool.id names the root as the target, and the directory with the setting off", async (call) => {
    const { ctx, widened, root, worktree } = await setUp()
    expect(await writeTargets(call.tool, call.args, widened)).toEqual([targetUnder(root)])
    expect(await writeTargets(call.tool, call.args, ctx)).toEqual([worktree])
  })

  test.each(CALLS)("$tool.id shows the worktree first and pins it, only with the setting on", async (call) => {
    const { ctx, widened, worktree } = await setUp()
    const plain = (await wholeCallDescription(call.tool, call.args, ctx))!
    expect(plain).not.toHaveProperty("pins")
    expect(plain.facts.map((fact) => fact.label)).not.toContain("Worktree")
    expect(await wholeCallDescription(call.tool, call.args, widened)).toEqual({
      ...plain,
      facts: [{ label: "Worktree", value: '"acme/side-1"' }, ...plain.facts],
      pins: { worktree },
    })
  })
})
