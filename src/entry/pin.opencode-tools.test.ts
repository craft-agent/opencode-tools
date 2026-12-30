import { afterEach, describe, expect, test } from "bun:test"
import type { ToolContext, ToolSpec } from "../core"
import { approve, askShell, replySetup, serviceRefusal, writesOf } from "../core/request/reply.testing"
import { opencodeRequestReply } from "../core/request/reply.tool"
import { RUN, pendingIn } from "../core/request/request.testing"
import { cleanup } from "../core/run/git.testing"
import type { FakeService } from "../core/service/testing"
import { runOf, worktreesOf } from "../core/worktree/enter.testing"
import { enteredSetup } from "../core/worktree/leave.testing"
import { opencodeWorktreeLeave } from "../core/worktree/leave.tool"
import { ALL_TOOLS } from "../tools"
import { approvalOf } from "./pin"

afterEach(cleanup)

/** A call that would pass, and how to tell that it has not run. */
type Call = {
  ctx: ToolContext
  service: FakeService
  args: object
  /** The route of a read the description makes and the targets do not. */
  route: string
  expectUntouched(): void | Promise<void>
}

/** One call of each tool that needs its description. */
const CALLS: [string, ToolSpec, () => Promise<Call>][] = [
  [
    "an approval",
    opencodeRequestReply,
    async () => {
      const { service, ctx } = replySetup()
      const asked = askShell(service, "echo hi")
      return {
        ctx,
        service,
        args: { session: RUN, replies: [approve(asked.id, "echo hi")] },
        route: `/api/session/${RUN}/permission`,
        async expectUntouched() {
          expect(writesOf(service)).toEqual([])
          expect((await pendingIn(ctx)).map(({ id }) => id)).toEqual([asked.id])
        },
      }
    },
  ],
  [
    "a leave",
    opencodeWorktreeLeave,
    async () => {
      const setup = await enteredSetup()
      const writes = writesOf(setup.service)
      return {
        ctx: setup.ctx,
        service: setup.service,
        args: { session: RUN },
        route: "/api/session",
        expectUntouched() {
          expect(writesOf(setup.service)).toEqual(writes)
          expect(worktreesOf(setup.directory)).toEqual([setup.directory, setup.path])
          expect(runOf(setup).location.directory).toBe(setup.path)
        },
      }
    },
  ],
]

/** The tool with a service that fails once its gate, which makes the same reads as its describer, has passed. */
function failingWhileDescribing(spec: ToolSpec, { service, route }: Call): ToolSpec {
  return {
    ...spec,
    async gate(args, ctx) {
      await spec.gate!(args, ctx)
      service.failNext(route, serviceRefusal(500, "UnknownError", "Down."))
    },
  }
}

describe("a tool whose arguments do not say what the call will do", () => {
  test("is one of these", () => {
    const needing = ALL_TOOLS.filter((spec) => spec.needsDescription).map(({ id }) => id)
    expect(CALLS.map(([, { id }]) => id).sort()).toEqual(needing.sort())
  })

  test.each(CALLS)("is described while the service answers: %s", async (_what, spec, setUp) => {
    const { ctx, args } = await setUp()
    const approval = await approvalOf(spec, args, ctx)
    expect(approval.description).toBeDefined()
    expect(approval.pin).toBeString()
  })

  test.each(CALLS)(
    "is refused when its description cannot be read, and no one is asked: %s",
    async (_, spec, setUp) => {
      const call = await setUp()
      const approval = await approvalOf(failingWhileDescribing(spec, call), call.args, call.ctx)
      expect(approval.refused?.code).toBe("upstream_error")
      expect(approval.resources).toBeUndefined()
      await call.expectUntouched()
    },
  )
})
