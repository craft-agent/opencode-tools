/** Fixtures for the tests of the worktree git operations: real repositories in temporary directories, with nothing of the developer's configuration. */
import { join } from "node:path"
import { callOf, checkout, git, isolatedRuntime, tempDir } from "../run/git.testing"

/** The context and the deadline of a call whose git finds no configuration of the developer's. */
export async function isolatedCall() {
  return callOf(await isolatedRuntime())
}

/** A clone of a checkout on `main`: `origin` is that checkout, and `origin/HEAD` is recorded. */
export async function clonedCheckout(): Promise<{ origin: string; clone: string }> {
  const origin = await checkout()
  const clone = join(await tempDir(), "clone")
  git(origin, "clone", origin, clone)
  return { origin, clone }
}

/** The full commit id of `ref` in `directory`. */
export function shaOf(directory: string, ref: string): string {
  return git(directory, "rev-parse", ref).trim()
}
