import type { Deadline } from "../deadline"
import { LOCAL_BRANCHES, ORIGIN, commitOf, deleteBranchAt, originUrl, type GitContext } from "./git"
import { isAncestor, worktreeEntries } from "./git.leave"
import { fetchWithinTime, originDefault } from "./git.remote"
import { reasonOf } from "./leave.reason"
import type { KeptBecause } from "./leave.schemas"

/** What a leave keeps of the call's time for what follows the fetch of `origin`: the proof, the deletion and the reading of the run. */
export const LEAVE_RESERVE_MS = 10_000

/** What became of the worktree's branch, and what was done to find out. */
export type BranchSettled = {
  deleted: boolean
  /** `origin`'s default branch, such as `origin/main`, when the branch was deleted; else null. */
  landed_in: string | null
  /** Why the branch is still there; null when it was deleted. */
  kept_because: KeptBecause | null
  /** Whether `origin` was fetched; null when no fetch was tried. */
  fetched: boolean | null
  warnings: string[]
}

/** What the steps of a settling have found out so far, which a failure still reports. */
type Progress = { fetched: boolean | null; warnings: string[] }

function kept(because: KeptBecause, progress: Progress): BranchSettled {
  return { deleted: false, landed_in: null, kept_because: because, ...progress }
}

/** Whether a worktree that git still lists and has not given up for gone has `branch` checked out. */
async function isCheckedOut(main: string, branch: string, ctx: GitContext, deadline: Deadline): Promise<boolean> {
  const entries = await worktreeEntries(main, ctx, deadline)
  return entries.some((entry) => entry.branch === branch && !entry.prunable)
}

/** The steps of `settleBranch`, which a failure of git or of the call's time interrupts. */
async function settle(
  main: string,
  branch: string | null,
  tip: string | undefined,
  ctx: GitContext,
  deadline: Deadline,
  progress: Progress,
): Promise<BranchSettled> {
  if (branch === null) return kept("detached", progress)
  if (await isCheckedOut(main, branch, ctx, deadline)) return kept("checked_out", progress)
  if ((await originUrl(main, ctx, deadline)) === undefined) {
    progress.warnings.push(`The repository has no remote named ${ORIGIN} to prove that the branch landed against.`)
    return kept("not_landed", progress)
  }

  progress.fetched = await fetchWithinTime(main, ctx, deadline, LEAVE_RESERVE_MS)
  if (!progress.fetched) {
    progress.warnings.push("Origin was not fetched, so the proof that the branch landed uses the last fetch.")
  }
  const target = await originDefault(main, ctx, deadline)
  if (target === undefined) {
    progress.warnings.push(
      `The default branch of ${ORIGIN} cannot be told, so the branch cannot be proven to have landed.`,
    )
    return kept("not_landed", progress)
  }
  if (target.ref === `${ORIGIN}/${branch}`) return kept("default_branch", progress)
  if (tip === undefined) {
    progress.warnings.push("The branch points at no commit, so there is nothing to prove landed.")
    return kept("not_landed", progress)
  }
  if (!(await isAncestor(main, tip, target.sha, ctx, deadline))) return kept("not_landed", progress)

  if (await deleteBranchAt(main, branch, tip, ctx, deadline)) {
    return { deleted: true, landed_in: target.ref, kept_because: null, ...progress }
  }
  const now = await commitOf(main, `${LOCAL_BRANCHES}${branch}`, ctx, deadline)
  return kept(now !== undefined && now !== tip ? "moved" : "delete_failed", progress)
}

/**
 * Deletes the worktree's branch once it has landed, and says what became of it.
 * `main` is the main checkout, where git runs, and `tip` the commit the branch
 * pointed at before the worktree was removed: the branch is deleted only while
 * it still points there. It is kept when the worktree had no branch
 * (`detached`), another worktree has it checked out (`checked_out`), `origin`
 * is missing, its default branch cannot be told or does not hold the tip
 * (`not_landed`: ancestry is what git can prove, so a branch merged by
 * squashing is not), it is the default branch itself (`default_branch`), it
 * moved while being deleted (`moved`) or git did not delete it
 * (`delete_failed`). `origin` is fetched within the call's time first, and a
 * fetch that did not succeed is a warning, since the proof then uses the last
 * fetch. The worktree is gone by now, so a failure here (git cannot be run, the
 * call's time ends) keeps the branch as `delete_failed` and says what failed.
 */
export async function settleBranch(
  main: string,
  branch: string | null,
  tip: string | undefined,
  ctx: GitContext,
  deadline: Deadline,
): Promise<BranchSettled> {
  const progress: Progress = { fetched: null, warnings: [] }
  try {
    return await settle(main, branch, tip, ctx, deadline, progress)
  } catch (error) {
    progress.warnings.push(`The branch could not be settled, and is kept: ${reasonOf(error)}`)
    return kept("delete_failed", progress)
  }
}
