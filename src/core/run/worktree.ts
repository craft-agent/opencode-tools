import { readFile, realpath, stat } from "node:fs/promises"
import { join, resolve } from "node:path"
import type { Deadline } from "../deadline"
import { ToolError } from "../errors"
import { isWithin } from "../paths"
import { MAX_SHOWN_DIRECTORY } from "../service/directory"
import { shown } from "../text"
import type { ToolContext } from "../tool"
import { runGit } from "./git"

/** A run's worktree as git reads it. */
export type Worktree = {
  /** The real path of the worktree's top level. */
  directory: string
  /** The real path of the common directory a checkout and its linked worktrees share. */
  repository: string
  /** The branch checked out; null on a detached HEAD. */
  branch: string | null
}

type GitContext = Pick<ToolContext, "signal" | "runtime">

const NOT_A_REPOSITORY = /not a git repository|must be run in a work tree/i
/** The exit code of `git symbolic-ref --quiet` on a HEAD that is not a branch. */
const DETACHED_EXIT_CODE = 1

async function checkDirectory(directory: string, named: string): Promise<void> {
  const info = await stat(directory).catch(() => undefined)
  if (info === undefined) throw new ToolError("not_found", `${named} does not exist.`)
  if (!info.isDirectory()) throw new ToolError("not_found", `${named} is not a directory.`)
}

/** Reads the worktree a directory is the top level of, with git; anything else is refused. */
export async function readWorktree(directory: string, ctx: GitContext, deadline: Deadline): Promise<Worktree> {
  const named = shown(directory, MAX_SHOWN_DIRECTORY)
  const unreadable = () => new ToolError("upstream_error", `git could not read ${named}.`)
  await checkDirectory(directory, named)

  const paths = await runGit(
    ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"],
    directory,
    ctx,
    deadline,
  )
  if (paths.code !== 0) {
    throw NOT_A_REPOSITORY.test(paths.stderr)
      ? new ToolError("invalid_argument", `${named} is not in a Git worktree.`)
      : unreadable()
  }
  const [top, common] = paths.stdout.split("\n")
  if (!top || !common) throw unreadable()

  const [realDirectory, realTop, repository] = await Promise.all([realpath(directory), realpath(top), realpath(common)])
  if (realDirectory !== realTop) {
    throw new ToolError(
      "invalid_argument",
      `${named} is not the top level of its worktree; the top level is ${shown(realTop, MAX_SHOWN_DIRECTORY)}.`,
    )
  }

  const head = await runGit(["symbolic-ref", "--quiet", "--short", "HEAD"], directory, ctx, deadline)
  if (head.code === DETACHED_EXIT_CODE) return { directory: realTop, repository, branch: null }
  if (head.code !== 0) throw unreadable()
  return { directory: realTop, repository, branch: head.stdout.trim() }
}

/** The paths that tell the kind of a worktree, as `git rev-parse` prints them, one a line. */
const WORKTREE_KIND_PATHS = ["--show-toplevel", "--git-dir", "--git-common-dir"]

/** The file of a linked worktree's git directory that names the `.git` file of the worktree it belongs to. */
const WORKTREE_REGISTRATION = "gitdir"

/**
 * Whether `gitDir` is registered for the worktree at the real path
 * `directory`, and not for another or for none that is there.
 */
async function isRegisteredFor(gitDir: string, directory: string): Promise<boolean> {
  try {
    const registered = (await readFile(join(gitDir, WORKTREE_REGISTRATION), "utf8")).replace(/\n$/, "")
    return (await realpath(resolve(gitDir, registered))) === join(directory, ".git")
  } catch {
    return false
  }
}

/**
 * How a worktree holds its git directory: `linked` is one `git worktree add`
 * made, `own` is one whose `.git` folder is its git directory.
 */
export type WorktreeKind = "linked" | "own"

/**
 * The kind of the worktree `directory` is the top level of, or undefined when
 * it is neither or git cannot tell. A main checkout and a clone both read as
 * `own`, since git cannot tell them apart; a submodule and a checkout whose git
 * directory lies elsewhere are neither. Only in a linked worktree does git's
 * directory differ from the common one. A copy of such a worktree's folder
 * reads as one too, so git's directory must be registered for this very folder.
 */
export async function worktreeKind(
  directory: string,
  ctx: GitContext,
  deadline: Deadline,
): Promise<WorktreeKind | undefined> {
  const paths = await runGit(["rev-parse", "--path-format=absolute", ...WORKTREE_KIND_PATHS], directory, ctx, deadline)
  if (paths.code !== 0) return undefined
  const lines = paths.stdout.replace(/\n$/, "").split("\n")
  if (lines.length !== WORKTREE_KIND_PATHS.length) return undefined
  const resolved = await Promise.all([directory, ...lines].map((path) => realpath(path))).catch(() => undefined)
  if (resolved === undefined) return undefined
  const [realDirectory, realTop, gitDir, commonDir] = resolved
  if (realDirectory === undefined || gitDir === undefined || realDirectory !== realTop) return undefined
  if (gitDir !== commonDir) return (await isRegisteredFor(gitDir, realDirectory)) ? "linked" : undefined
  return gitDir === join(realDirectory, ".git") ? "own" : undefined
}

/** Refuses a write run in a directory under one of `protectedDirs`. Async, since `isWithin` compares real paths. */
export async function refuseProtected(worktree: Worktree, protectedDirs: readonly string[]): Promise<void> {
  for (const protectedDir of protectedDirs) {
    if (await isWithin(worktree.directory, protectedDir)) {
      throw new ToolError(
        "forbidden",
        `${shown(worktree.directory, MAX_SHOWN_DIRECTORY)} is under a protected directory; no write run starts there.`,
      )
    }
  }
}
