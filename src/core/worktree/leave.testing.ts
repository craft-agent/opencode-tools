/**
 * Test support for the tests of `opencode_worktree_leave`: a run that has
 * entered a worktree (by calling `enterWorktree`), the sessions of others in
 * it, and the tool as the entry points call it. Imported by tests only; it
 * uses no test runner's API.
 */
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { z } from "zod"
import { withBinding } from "../run/binding"
import { git } from "../run/git.testing"
import { expectedBinding, seedSession } from "../run/start.testing"
import { withService } from "../service/connect"
import type { FakeSession } from "../service/testing"
import { RUN, enter, enterSetup, heldBinding, runOf, seedCompleted, worktreeOf, type EnterSetup } from "./enter.testing"
import { carryOutLeave, leaveWorktree } from "./leave"
import { planLeave } from "./leave.plan"
import { leaveInput, leaveOutput } from "./leave.schemas"

/** The branch of the worktree the tests enter. */
export const BRANCH = "feature/one"

/** The path of the request that asks the service to read its worktrees again. */
const REFRESH = "/api/worktree/refresh"

/** A run that has entered the worktree of `BRANCH`. */
export type LeaveSetup = EnterSetup & {
  /** The real path of the worktree. */
  path: string
}

/**
 * A repository (a clone of one when `cloned`), a run that has completed a turn
 * and entered the worktree of `BRANCH` at HEAD, and, when `commit`, a commit
 * of its own on the branch.
 */
export async function enteredSetup(
  options: Parameters<typeof enterSetup>[0] & { commit?: boolean } = {},
): Promise<LeaveSetup> {
  const { commit, ...rest } = options
  const setup = await enterSetup(rest)
  await seedCompleted(setup)
  await enter(setup, { branch: BRANCH, base: "head" })
  const path = worktreeOf(setup, BRANCH)
  if (commit) {
    await writeFile(join(path, "work.txt"), "work")
    git(path, "add", ".")
    git(path, "commit", "-m", "work")
  }
  return { ...setup, path }
}

/** Puts the worktree on a detached HEAD at its commit, and the run's binding on no branch, as a session that began in such a worktree has it. */
export function detach(setup: LeaveSetup): void {
  git(setup.path, "checkout", "--detach")
  const run = runOf(setup)
  run.metadata = withBinding(run.metadata, { ...heldBinding(setup)!, branch: null })
}

/** Leaves as the tool's `execute` does, for the run's session unless another is given; the arguments are checked as the entry points check them, and the result against the tool's output. */
export async function leave(setup: EnterSetup, session = RUN): Promise<z.output<typeof leaveOutput>> {
  const input = leaveInput.strict().parse({ session })
  return leaveOutput.parse(await withService(setup.ctx, (service) => leaveWorktree(service, input, setup.ctx)))
}

/** Plans a leave, which writes nothing: the checks of the tool's `gate`. */
export async function checkLeave(setup: EnterSetup, session = RUN): Promise<void> {
  const input = leaveInput.strict().parse({ session })
  await withService(setup.ctx, async (service) => void (await planLeave(service, input, setup.ctx)))
}

/** Plans a leave, runs `between`, which changes the worktree or the service, and then carries the plan out. */
export async function leaveAfter(
  setup: EnterSetup,
  between: () => void | Promise<void>,
): Promise<z.output<typeof leaveOutput>> {
  const input = leaveInput.strict().parse({ session: RUN })
  return withService(setup.ctx, async (service) => {
    const plan = await planLeave(service, input, setup.ctx)
    await between()
    return leaveOutput.parse(await carryOutLeave(service, plan, setup.ctx))
  })
}

/** Whose a session in the worktree is: the caller's own, another caller's, or a person's (it has no binding). */
export type Owner = "caller" | "other" | "person"

/** Puts an idle session that never ran in the worktree, of `owner`, as a start or a person's own session leaves one. */
export function seedOccupant(setup: LeaveSetup, id: string, owner: Owner = "caller"): FakeSession {
  const binding = expectedBinding(setup, "plan", {
    branch: "feature/one",
    ...(owner === "other" && { caller: "someone-else" }),
  })
  return seedSession(setup.service, {
    id,
    directory: setup.path,
    ...(owner !== "person" && { metadata: withBinding(undefined, binding) }),
  })
}

/** The requests that ask the service to read its worktrees again. */
export function refreshesOf(setup: EnterSetup): { body: unknown }[] {
  return setup.service.requests.filter((request) => request.path === REFRESH).map(({ body }) => ({ body }))
}
