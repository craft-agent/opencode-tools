import { mkdir, realpath, rmdir, stat } from "node:fs/promises"
import { dirname } from "node:path"
import type { Deadline } from "../deadline"
import { ToolError } from "../errors"
import { runGit } from "../run/git"
import { MAX_SHOWN_DIRECTORY } from "../service/directory"
import { cleaned } from "../service/errors"
import { shown } from "../text"
import type { ToolContext } from "../tool"
import { refused } from "./refusal"

/** What the worktree git operations need of a call: its signal and its runtime. */
export type GitContext = Pick<ToolContext, "signal" | "runtime">

/** A branch to make, the folder to make it in and the commit it starts at. */
export type NewWorktree = { branch: string; path: string; commit: string }

/** The name of the remote the operations read and fetch from. */
export const ORIGIN = "origin"

/** What a local branch's name follows in a ref. */
export const LOCAL_BRANCHES = "refs/heads/"
/** The exit code of `git show-ref --verify --quiet` for a ref that is not there. */
const MISSING_REF_EXIT_CODE = 1
/** What starts each worktree's entry in `git worktree list --porcelain`, the main checkout's first. */
export const WORKTREE_LINE = "worktree "
const NO_SUCH_FILE = "ENOENT"

/** The error of a git command that failed where its answer was needed: `upstream_error` naming what could not be read. */
export function unreadable(directory: string, what: string): ToolError {
  return new ToolError("upstream_error", `git could not read ${what} of ${shown(directory, MAX_SHOWN_DIRECTORY)}.`)
}

/** The real path of the repository's main checkout, from the repository or any of its worktrees. */
export async function mainCheckout(directory: string, ctx: GitContext, deadline: Deadline): Promise<string> {
  const list = await runGit(["worktree", "list", "--porcelain"], directory, ctx, deadline)
  const first = list.stdout.split("\n")[0]
  if (list.code !== 0 || !first?.startsWith(WORKTREE_LINE)) throw unreadable(directory, "the worktrees")
  return realpath(first.slice(WORKTREE_LINE.length))
}

/** The URL of the remote `origin`; undefined when there is none. */
export async function originUrl(directory: string, ctx: GitContext, deadline: Deadline): Promise<string | undefined> {
  const result = await runGit(["remote", "get-url", ORIGIN], directory, ctx, deadline)
  const url = result.stdout.trim()
  return result.code === 0 && url !== "" ? url : undefined
}

/**
 * Refuses a name git does not take as a branch name: one that starts with `-`,
 * one `git check-ref-format --branch` rejects, and one it prints as something
 * else, as it does for `@{-1}`. It is `invalid_argument` with `reason` `branch`.
 */
export async function checkBranchName(
  directory: string,
  branch: string,
  ctx: GitContext,
  deadline: Deadline,
): Promise<void> {
  const notAName = () => refused("branch", `${shown(branch)} is not a branch name git accepts.`)
  if (branch.startsWith("-")) throw notAName()
  const result = await runGit(["check-ref-format", "--branch", branch], directory, ctx, deadline)
  if (result.code !== 0 || result.stdout.trim() !== branch) throw notAName()
}

/** Whether the local branch exists. */
export async function branchExists(
  directory: string,
  branch: string,
  ctx: GitContext,
  deadline: Deadline,
): Promise<boolean> {
  const result = await runGit(
    ["show-ref", "--verify", "--quiet", `${LOCAL_BRANCHES}${branch}`],
    directory,
    ctx,
    deadline,
  )
  if (result.code === 0) return true
  if (result.code === MISSING_REF_EXIT_CODE) return false
  throw unreadable(directory, "the branches")
}

/** The full commit id `ref` resolves to; undefined when it resolves to no commit. */
export async function commitOf(
  directory: string,
  ref: string,
  ctx: GitContext,
  deadline: Deadline,
): Promise<string | undefined> {
  if (ref.startsWith("-")) return undefined
  const result = await runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], directory, ctx, deadline)
  const sha = result.stdout.trim()
  return result.code === 0 && sha !== "" ? sha : undefined
}

/** The folders from the first one `mkdir` made down to `folder`, outermost first. */
function foldersFrom(first: string, folder: string): string[] {
  const folders = [folder]
  for (let current = folder; current !== first && dirname(current) !== current;) {
    current = dirname(current)
    folders.unshift(current)
  }
  return folders
}

/** Removes each folder that is empty, the innermost first, and ignores every failure: a folder that holds anything stays. */
export async function removeEmptyFolders(folders: readonly string[]): Promise<void> {
  for (const folder of [...folders].sort((a, b) => b.length - a.length)) {
    await rmdir(folder).catch(() => undefined)
  }
}

/**
 * Makes the folder of `input.path` and a worktree in it, on the new branch
 * `input.branch` at `input.commit`, with no upstream. Returns the folders this
 * call made, outermost first, so that a rollback can remove them once they are
 * empty. A failure throws `upstream_error` with git's own words, after the
 * empty folders this call made are removed.
 */
export async function addWorktree(
  directory: string,
  input: NewWorktree,
  ctx: GitContext,
  deadline: Deadline,
): Promise<{ created: string[] }> {
  const parent = dirname(input.path)
  const first = await mkdir(parent, { recursive: true }).catch((cause: unknown) => {
    throw new ToolError("upstream_error", `The folder ${shown(parent, MAX_SHOWN_DIRECTORY)} could not be made.`, {
      cause,
    })
  })
  const created = first === undefined ? [] : foldersFrom(first, parent)
  try {
    const result = await runGit(
      ["worktree", "add", "--no-track", "-b", input.branch, input.path, input.commit],
      directory,
      ctx,
      deadline,
    )
    if (result.code !== 0) {
      const reason = cleaned(result.stderr)
      throw new ToolError("upstream_error", `git could not make the worktree${reason === "" ? "." : `: ${reason}`}`)
    }
  } catch (error) {
    await removeEmptyFolders(created)
    throw error
  }
  return { created }
}

/** Whether nothing is at `path`; false for any other failure to look, since the folder may still be there. */
export function isGone(path: string): Promise<boolean> {
  return stat(path).then(
    () => false,
    (error: NodeJS.ErrnoException) => error.code === NO_SUCH_FILE,
  )
}

/**
 * Removes the worktree at `path` whatever it holds, and says whether it is gone
 * afterwards, which is also true when it was never there. For a rollback of a
 * worktree this call made and nothing else is in: a worktree a person works in
 * is never removed this way.
 */
export async function removeWorktreeByForce(
  directory: string,
  path: string,
  ctx: GitContext,
  deadline: Deadline,
): Promise<boolean> {
  await runGit(["worktree", "remove", "--force", path], directory, ctx, deadline)
  return isGone(path)
}

/** Deletes the local branch only while it still points at `commit`, and says whether it did. */
export async function deleteBranchAt(
  directory: string,
  branch: string,
  commit: string,
  ctx: GitContext,
  deadline: Deadline,
): Promise<boolean> {
  const result = await runGit(["update-ref", "-d", `${LOCAL_BRANCHES}${branch}`, commit], directory, ctx, deadline)
  return result.code === 0
}
