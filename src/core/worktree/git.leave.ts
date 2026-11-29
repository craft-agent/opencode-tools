import type { Deadline } from "../deadline"
import { realOrGiven } from "../paths"
import { runGit } from "../run/git"
import { cleaned } from "../service/errors"
import { LOCAL_BRANCHES, WORKTREE_LINE, unreadable, type GitContext } from "./git"

/** What a branch's line of `git worktree list --porcelain` starts with. */
const BRANCH_LINE = "branch "
const LOCKED_LINE = "locked"
const PRUNABLE_LINE = "prunable"
/** The exit code of `git merge-base --is-ancestor` when the first commit is not an ancestor of the second. */
const NOT_ANCESTOR_EXIT_CODE = 1
const RADIX = 10
/** What precedes the path in an entry of `git status --porcelain=v1 -z`: the two status letters and a space. */
const STATUS_PREFIX_LENGTH = 3
/** The status letters that make an entry of `git status -z` carry the path it came from as one more entry. */
const WITH_ORIGIN = ["R", "C"]

/** One worktree of a repository as `git worktree list --porcelain` tells it. */
export type WorktreeEntry = {
  /** The real path of the worktree, or the path as git gives it when that cannot be resolved. */
  path: string
  /** The branch checked out; null on a detached HEAD. */
  branch: string | null
  locked: boolean
  /** Whether git takes the worktree for gone: its folder is missing, and a prune would forget it. */
  prunable: boolean
}

function entryOf(record: string): WorktreeEntry | undefined {
  const lines = record.split("\n")
  const path = lines.find((line) => line.startsWith(WORKTREE_LINE))?.slice(WORKTREE_LINE.length)
  if (path === undefined) return undefined
  const branch = lines.find((line) => line.startsWith(BRANCH_LINE))?.slice(BRANCH_LINE.length)
  const has = (name: string) => lines.some((line) => line === name || line.startsWith(`${name} `))
  return {
    path,
    branch: branch?.startsWith(LOCAL_BRANCHES) ? branch.slice(LOCAL_BRANCHES.length) : null,
    locked: has(LOCKED_LINE),
    prunable: has(PRUNABLE_LINE),
  }
}

/** The repository's worktrees, the main checkout first, from the repository or any of its worktrees. */
export async function worktreeEntries(
  directory: string,
  ctx: GitContext,
  deadline: Deadline,
): Promise<WorktreeEntry[]> {
  const list = await runGit(["worktree", "list", "--porcelain"], directory, ctx, deadline)
  if (list.code !== 0) throw unreadable(directory, "the worktrees")
  const entries: WorktreeEntry[] = []
  for (const record of list.stdout.split("\n\n")) {
    const entry = entryOf(record)
    if (entry !== undefined) entries.push({ ...entry, path: await realOrGiven(entry.path) })
  }
  return entries
}

/**
 * The files of the worktree `git status` lists: modified, staged or untracked,
 * every untracked file by name and no ignored one. A renamed or copied file is
 * listed once, by its new name.
 */
export async function changedFiles(directory: string, ctx: GitContext, deadline: Deadline): Promise<string[]> {
  const status = await runGit(["status", "--porcelain=v1", "-z", "--untracked-files=all"], directory, ctx, deadline)
  if (status.code !== 0) throw unreadable(directory, "the status")
  const entries = status.stdout.split("\0")
  const files: string[] = []
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!
    if (entry === "") continue
    files.push(entry.slice(STATUS_PREFIX_LENGTH))
    if (WITH_ORIGIN.includes(entry.charAt(0)) || WITH_ORIGIN.includes(entry.charAt(1))) index += 1
  }
  return files
}

/** How many commits HEAD has that no branch, tag or remote-tracking ref holds: the ones that would be lost with a detached worktree. */
export async function unheldCommits(directory: string, ctx: GitContext, deadline: Deadline): Promise<number> {
  const count = await runGit(
    ["rev-list", "--count", "HEAD", "--not", "--branches", "--tags", "--remotes"],
    directory,
    ctx,
    deadline,
  )
  const commits = Number.parseInt(count.stdout.trim(), RADIX)
  if (count.code !== 0 || Number.isNaN(commits)) throw unreadable(directory, "the commits")
  return commits
}

/** Whether the commit `ancestor` is `descendant` or lies in its history. */
export async function isAncestor(
  directory: string,
  ancestor: string,
  descendant: string,
  ctx: GitContext,
  deadline: Deadline,
): Promise<boolean> {
  const result = await runGit(["merge-base", "--is-ancestor", ancestor, descendant], directory, ctx, deadline)
  if (result.code === 0) return true
  if (result.code === NOT_ANCESTOR_EXIT_CODE) return false
  throw unreadable(directory, "the history")
}

/** What `removeWorktree` made of git's answer: removed, or why git did not remove it, in its own words. */
export type Removal = { removed: true } | { removed: false; reason: string }

/**
 * Removes the worktree at `path` as git does when it is not forced: a worktree
 * with a modified or untracked file, a locked one and the main checkout stay.
 * Ignored files go with it. A refusal is `removed: false` with git's text,
 * cleaned and cut; git that cannot be run, a call that ran out of time and a
 * cancellation are thrown.
 */
export async function removeWorktree(
  directory: string,
  path: string,
  ctx: GitContext,
  deadline: Deadline,
): Promise<Removal> {
  const result = await runGit(["worktree", "remove", path], directory, ctx, deadline)
  return result.code === 0 ? { removed: true } : { removed: false, reason: cleaned(result.stderr) }
}
