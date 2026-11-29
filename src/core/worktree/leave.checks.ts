import type { Deadline } from "../deadline"
import { isWithin, realOrGiven } from "../paths"
import { MAX_FILE_NAME } from "../run/read.schemas"
import { lineOf } from "../run/read.text"
import type { Worktree } from "../run/worktree"
import { MAX_SHOWN_DIRECTORY } from "../service/directory"
import { cleaned } from "../service/errors"
import { shown } from "../text"
import type { GitContext } from "./git"
import { changedFiles, unheldCommits, worktreeEntries } from "./git.leave"
import { refused } from "./refusal"

/** The most files a refusal of a dirty worktree lists. */
export const MAX_DIRTY_FILES = 50

/** Refuses the repository's main checkout, which is not a worktree to leave: reason `main_checkout`. */
export function refuseMainCheckout(sessionID: string, worktree: Worktree, main: string): void {
  if (worktree.directory !== main) return
  throw refused(
    "main_checkout",
    `Session ${cleaned(sessionID)} is in the repository's main checkout ${shown(main, MAX_SHOWN_DIRECTORY)}; there is nothing to leave.`,
  )
}

/** Refuses a worktree that is not strictly under the root the tools make worktrees in: reason `outside_root`. Real paths are compared. */
export async function refuseOutsideRoot(worktree: Worktree, root: string): Promise<void> {
  if ((await isWithin(worktree.directory, root)) && worktree.directory !== (await realOrGiven(root))) return
  throw refused(
    "outside_root",
    `${shown(worktree.directory, MAX_SHOWN_DIRECTORY)} is not under ${shown(root, MAX_SHOWN_DIRECTORY)}, the root of the worktrees; the tools remove only worktrees under it.`,
  )
}

/** Refuses a worktree that git has locked: reason `locked`. */
export async function refuseLocked(worktree: Worktree, ctx: GitContext, deadline: Deadline): Promise<void> {
  const entries = await worktreeEntries(worktree.directory, ctx, deadline)
  if (!entries.some((entry) => entry.locked && entry.path === worktree.directory)) return
  throw refused(
    "locked",
    `The worktree ${shown(worktree.directory, MAX_SHOWN_DIRECTORY)} is locked with git, and the tools never unlock a worktree; unlock it first.`,
  )
}

/**
 * Refuses a worktree whose removal would lose work, reason `dirty`: one with a
 * modified, staged or untracked file (`details.files`, at most
 * `MAX_DIRTY_FILES` and each cut as file names are cut elsewhere, and
 * `details.total`), and a detached one whose HEAD holds commits that no
 * branch, tag or remote-tracking ref does (`details.commits`).
 */
export async function refuseDirty(worktree: Worktree, ctx: GitContext, deadline: Deadline): Promise<void> {
  const { directory } = worktree
  const named = shown(directory, MAX_SHOWN_DIRECTORY)
  const files = await changedFiles(directory, ctx, deadline)
  if (files.length > 0) {
    const total = files.length
    throw refused(
      "dirty",
      `The worktree ${named} holds ${total} ${total === 1 ? "file" : "files"} that ${total === 1 ? "is" : "are"} modified, staged or untracked; commit or discard ${total === 1 ? "it" : "them"} first.`,
      { files: files.slice(0, MAX_DIRTY_FILES).map((file) => lineOf(file, MAX_FILE_NAME)), total },
    )
  }
  if (worktree.branch !== null) return
  const commits = await unheldCommits(directory, ctx, deadline)
  if (commits > 0) {
    throw refused(
      "dirty",
      `The worktree ${named} is on a detached HEAD with ${commits} ${commits === 1 ? "commit" : "commits"} that no branch, tag or remote-tracking branch holds; ${commits === 1 ? "it" : "they"} would be lost with the worktree. Put a branch on ${commits === 1 ? "it" : "them"} first.`,
      { commits },
    )
  }
}
