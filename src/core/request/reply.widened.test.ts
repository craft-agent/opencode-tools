import { afterEach, describe, expect, test } from "bun:test"
import { wholeCallDescription } from "../describe"
import { cleanup } from "../run/git.testing"
import { boundRun } from "../run/read.testing"
import { gitEnv, linkedWorktrees, targetUnder, widenedContext } from "../run/target.testing"
import { failure } from "../service/read.testing"
import { writeTargets } from "../targets"
import { approve, askShell, reject, replySetup, writesOf } from "./reply.testing"
import { opencodeRequestReply } from "./reply.tool"
import { RUN } from "./request.testing"

afterEach(cleanup)

const tool = opencodeRequestReply

/**
 * A paused run in the first of `count` linked worktrees of one root, with a
 * context that widens targets to that root and one that does not.
 */
async function setUp(count = 1) {
  const { root, worktrees } = await linkedWorktrees(count)
  const setup = replySetup({ runtime: { env: gitEnv() } })
  setup.run.location.directory = worktrees[0]!
  return { ...setup, root, worktrees, widened: widenedContext(setup.ctx, root) }
}

describe("target_worktree_root", () => {
  test("names the root as the target, and the directory with the setting off", async () => {
    const { service, ctx, widened, root, worktrees } = await setUp()
    const args = { session: RUN, replies: [reject(askShell(service, "echo hi").id)] }
    expect(await writeTargets(tool, args, widened)).toEqual([targetUnder(root)])
    expect(await writeTargets(tool, args, ctx)).toEqual([worktrees[0]!])
  })

  test("gives the runs of two worktrees of one root the same target", async () => {
    const { service, widened, root, worktrees } = await setUp(2)
    boundRun(service, "ses_second", { directory: worktrees[1]! })
    for (const session of [RUN, "ses_second"]) {
      expect(await writeTargets(tool, { session, replies: [reject("req_1")] }, widened)).toEqual([targetUnder(root)])
    }
  })

  test("shows the worktree first and pins it, and changes nothing with the setting off", async () => {
    const { service, ctx, widened, worktrees } = await setUp()
    const args = { session: RUN, replies: [approve(askShell(service, "echo hi").id, "echo hi")] }
    const plain = (await wholeCallDescription(tool, args, ctx))!
    expect(plain).not.toHaveProperty("pins")
    expect(plain.facts.map((fact) => fact.label)).toEqual(["Role", "Approves"])
    expect(await wholeCallDescription(tool, args, widened)).toEqual({
      ...plain,
      facts: [{ label: "Worktree", value: '"acme/side-1"' }, ...plain.facts],
      pins: { worktree: worktrees[0]! },
    })
  })

  test("still refuses an approval of a `never_approve` action at the gate", async () => {
    const { service, widened } = await setUp()
    const asked = askShell(service, "echo hi")
    const ctx = { ...widened, options: { ...widened.options, never_approve: ["shell"] } }
    const args = { session: RUN, replies: [approve(asked.id, "echo hi")] }
    const error = await failure(tool.gate!(args as never, ctx) as Promise<unknown>)
    expect([error.code, error.details]).toEqual(["forbidden", { reason: "reject_only" }])
    expect(writesOf(service)).toEqual([])
  })
})
