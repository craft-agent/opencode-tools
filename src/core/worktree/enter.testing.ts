/**
 * Test support for the tests of `opencode_worktree_enter`: a real Git
 * repository in a temporary directory (a clone of another one when a test
 * needs an `origin`), the fake service, a run bound in the repository, and the
 * tool as the entry points call it. Imported by tests only; it uses no test
 * runner's API.
 */
import { readdir } from "node:fs/promises"
import { basename, join } from "node:path"
import type { z } from "zod"
import { bindingOf, type Binding } from "../run/binding"
import { RUN } from "../run/control.testing"
import { checkout, git, tempDir } from "../run/git.testing"
import { CALLER, expectedBinding, seedRun, type StartSetup } from "../run/start.testing"
import { withService } from "../service/connect"
import { repository } from "../service/read.testing"
import {
  createFakeService,
  fakeEnd,
  fakeReply,
  fakeRuntime,
  fakeSession,
  type FakeServiceState,
  type FakeSession,
} from "../service/testing"
import type { ToolContext, ToolOptions } from "../tool"
import { enterWorktree } from "./enter"
import { planEnter } from "./enter.plan"
import { enterInput, enterOutput } from "./enter.schemas"
import { clonedCheckout } from "./git.testing"

/** The run's session in the tests. */
export { RUN }

/** What the run replied in the turn it ended, for a run that is completed. */
export const REPLY = "All done."

/** How far the clock moves after a turn ends, so that a move's own turn ends at another time. */
const AFTER_TURN_MS = 1000

/** A repository, the fake service and a context for the tool; the worktrees go under `root`. */
export type EnterSetup = StartSetup & {
  /** The `worktree_root` setting: an empty temporary directory. */
  root: string
  /** The repository `directory` was cloned from, when it was. */
  origin?: string
}

/**
 * A temporary checkout on `main` (a clone of one when `cloned`), a fake service
 * that knows it, a runtime whose git finds no configuration of the developer's,
 * and a context whose `worktree_root` is an empty temporary directory. Call
 * `cleanup` of `git.testing` after the test.
 */
export async function enterSetup(
  options: {
    cloned?: boolean
    state?: Partial<FakeServiceState>
    waitSeconds?: number
    caller?: string
    signal?: AbortSignal
  } = {},
): Promise<EnterSetup> {
  const cloned = options.cloned ? await clonedCheckout() : undefined
  const directory = cloned?.clone ?? (await checkout())
  const root = await tempDir()
  const service = createFakeService({ repositories: { [directory]: repository("main") }, ...options.state })
  const runtime = fakeRuntime(service, { env: { PATH: process.env.PATH ?? "", HOME: await tempDir() } })
  const toolOptions = {
    worktree_root: root,
    ...(options.waitSeconds !== undefined && { wait_seconds: options.waitSeconds }),
  } as ToolOptions
  const ctx: ToolContext = {
    cwd: directory,
    caller: options.caller ?? CALLER,
    runtime,
    options: toolOptions,
    ...(options.signal && { signal: options.signal }),
  }
  return { service, runtime, ctx, directory, root, ...(cloned && { origin: cloned.origin }) }
}

/** The run's session as a start left it: bound to the checkout, idle, and never run. */
export function seedIdle(setup: EnterSetup): Promise<FakeSession> {
  return seedRun(setup, RUN)
}

/** The run's session after a turn that replied `REPLY` and ended as succeeded, with the clock moved on. */
export async function seedCompleted(setup: EnterSetup): Promise<FakeSession> {
  const { service } = setup
  const run = await seedRun(setup, RUN)
  run.messages.push({ id: `${RUN}:prompt`, time: { created: service.clock.now }, type: "user", text: "Go." })
  run.time.busy = service.clock.now
  fakeReply(service, RUN, REPLY)
  fakeEnd(service, RUN, "succeeded")
  service.clock.now += AFTER_TURN_MS
  return run
}

/** The run's session as the fake holds it. */
export function runOf(setup: EnterSetup): FakeSession {
  return fakeSession(setup.service, RUN)
}

/** The binding of the run's session as the fake holds it. */
export function heldBinding(setup: EnterSetup): Binding | undefined {
  return bindingOf(runOf(setup).metadata)
}

/** The binding the run has before an enter, without a mark. */
export function boundBefore(setup: EnterSetup, overrides: Partial<Binding> = {}): Binding {
  return expectedBinding(setup, "plan", overrides)
}

/** Enters a worktree as the tool's `execute` does, for the run's session unless another is given; the arguments are checked as the entry points check them, and the result against the tool's output. */
export async function enter(
  setup: EnterSetup,
  args: Record<string, unknown>,
  session: string = RUN,
): Promise<z.output<typeof enterOutput>> {
  const input = enterInput.strict().parse({ session, ...args })
  return enterOutput.parse(await withService(setup.ctx, (service) => enterWorktree(service, input, setup.ctx)))
}

/** Runs the checks of the tool's `gate`, which write nothing, for the run's session unless another is given. */
export async function check(setup: EnterSetup, args: Record<string, unknown>, session: string = RUN): Promise<void> {
  const input = enterInput.strict().parse({ session, ...args })
  await withService(setup.ctx, async (service) => void (await planEnter(service, input, setup.ctx)))
}

/** Where the worktree of `branch` goes: the repository's folder under the root, named after `origin` when there is one, else after the checkout. */
export function worktreeOf(setup: EnterSetup, branch: string): string {
  return join(setup.root, basename(setup.origin ?? setup.directory), branch.replace(/\//g, "-"))
}

/** The local branches of the repository `directory` belongs to. */
export function branchesOf(directory: string): string[] {
  return git(directory, "branch", "--list", "--format=%(refname:short)").split("\n").filter(Boolean)
}

/** The directories of the repository's worktrees, the main checkout first. */
export function worktreesOf(directory: string): string[] {
  return git(directory, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length))
}

/** The names in the worktree root: nothing, where no folder is left. */
export function foldersUnder(root: string): Promise<string[]> {
  return readdir(root)
}

/** The requests the service received that move a session, in order. */
export function movesOf(setup: EnterSetup): { path: string; body: unknown }[] {
  return setup.service.requests
    .filter((request) => request.method === "POST" && request.path.endsWith("/move"))
    .map(({ path, body }) => ({ path, body }))
}
