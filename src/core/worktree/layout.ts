import { homedir } from "node:os"
import { basename, isAbsolute, join } from "node:path"
import { ToolError } from "../errors"
import { BINDING_KEY } from "../run/binding"
import { shown } from "../text"
import type { ToolOptions } from "../tool"

/** The setting that names where worktrees are made. */
export const WORKTREE_ROOT_OPTION = "worktree_root"

/** Where a data directory is when `XDG_DATA_HOME` does not say, under the home directory. */
const DEFAULT_DATA_PARTS = [".local", "share"] as const
/** The folder of the worktrees under the package's folder in a data directory. */
const WORKTREES_FOLDER = "worktrees"
/** What a branch's `/` becomes in a folder's name. */
const BRANCH_SEPARATOR = "-"

const TRAILING_SLASHES = /\/+$/
const TRAILING_GIT = /\.git$/
const URL_SEPARATORS = /[/\\:]/
const UNUSABLE_NAME = /^\.{0,2}$|[/\\\p{Cc}]/u

type Environment = Readonly<Record<string, string | undefined>>

function absoluteOrUndefined(value: string | undefined): string | undefined {
  return value !== undefined && isAbsolute(value) ? value : undefined
}

/**
 * Where worktrees are made: the `worktree_root` setting, which must be an
 * absolute path (the entry points make it one), else `worktrees` in the
 * package's folder of the data directory. That is `XDG_DATA_HOME` when it is
 * an absolute path, else `<HOME>/.local/share`, with `HOME` from `env` when
 * it is absolute, else the account's home directory.
 */
export function worktreeRootOf(options: ToolOptions | undefined, env: Environment): string {
  const setting: unknown = options?.[WORKTREE_ROOT_OPTION]
  if (setting !== undefined) {
    if (typeof setting !== "string") {
      throw new ToolError("invalid_argument", `Setting "${WORKTREE_ROOT_OPTION}" must be a path.`)
    }
    if (!isAbsolute(setting)) {
      throw new ToolError("invalid_argument", `Setting "${WORKTREE_ROOT_OPTION}" must be an absolute path.`)
    }
    return setting
  }
  const dataHome =
    absoluteOrUndefined(env.XDG_DATA_HOME) ?? join(absoluteOrUndefined(env.HOME) ?? homedir(), ...DEFAULT_DATA_PARTS)
  return join(dataHome, BINDING_KEY, WORKTREES_FOLDER)
}

/** The name itself when a folder can have it; undefined when it is empty, `.` or `..`, or holds a separator or a control character. */
function usableName(name: string): string | undefined {
  return UNUSABLE_NAME.test(name) ? undefined : name
}

function nameOfUrl(url: string): string | undefined {
  const trimmed = url.trim().replace(TRAILING_SLASHES, "").replace(TRAILING_GIT, "").replace(TRAILING_SLASHES, "")
  return usableName(trimmed.split(URL_SEPARATORS).at(-1) ?? "")
}

/**
 * The name worktrees of a repository are filed under: the last part of
 * `origin`'s URL (`https://host/a/b.git`, `git@host:a/b.git` and a local path
 * all give `b`), else the main checkout's folder name. A name that is empty,
 * `.` or `..`, or holds a separator or a control character is not used; with
 * no usable name at all it is `invalid_argument`.
 */
export function repositoryName(originUrl: string | undefined, mainCheckout: string): string {
  const name = (originUrl === undefined ? undefined : nameOfUrl(originUrl)) ?? usableName(basename(mainCheckout))
  if (name === undefined) {
    throw new ToolError(
      "invalid_argument",
      `No folder name can be made from the repository's origin or from ${shown(mainCheckout)}.`,
    )
  }
  return name
}

/** The worktree of `branch` in `repository`'s folder under `root`: the branch with every `/` as `-`. */
export function worktreePath(root: string, repository: string, branch: string): string {
  return join(root, repository, branch.replace(/\//g, BRANCH_SEPARATOR))
}
