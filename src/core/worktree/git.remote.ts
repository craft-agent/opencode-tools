import type { Deadline } from "../deadline"
import { isToolError } from "../errors"
import type { ExecResult } from "../exec"
import { runGit } from "../run/git"
import { ORIGIN, commitOf, type GitContext } from "./git"

/** How long a command that reaches `origin` may take; the call's own time still bounds it. */
export const FETCH_TIMEOUT_MS = 30_000
/** The least time worth a fetch: with less than this left for it the fetch is skipped. */
export const MIN_FETCH_MS = 3_000

/** `origin`'s default branch as a remote-tracking ref (`origin/main`) and the commit it points at. */
export type OriginDefault = { ref: string; sha: string }

const REMOTE_REFS = "refs/remotes/"
/** The line `git ls-remote --symref` prints for the branch a remote's `HEAD` names. */
const REMOTE_HEAD_LINE = /^ref: refs\/heads\/(.+)\tHEAD$/m

/**
 * Runs a command that reaches `origin` within `limitMs`. A command that ran
 * out of that is undefined, and so is one whose program is missing; a call
 * that ran out of its own time, and a cancellation, are thrown.
 */
async function runNetwork(
  args: readonly string[],
  directory: string,
  ctx: GitContext,
  deadline: Deadline,
  limitMs: number,
): Promise<ExecResult | undefined> {
  const callEnds = deadline.within(limitMs) < limitMs
  try {
    return await runGit(args, directory, ctx, deadline, { network: true, timeoutMs: limitMs })
  } catch (error) {
    if (callEnds || !isToolError(error) || error.code !== "upstream_error") throw error
    return undefined
  }
}

/**
 * Fetches from `origin`, within `limitMs` (`FETCH_TIMEOUT_MS`). True when it
 * succeeded; false when git failed or ran out of the limit, which is a warning
 * for the caller and never an error. A cancellation, and a call that has no
 * time left, still reject.
 */
export async function fetchOrigin(
  directory: string,
  ctx: GitContext,
  deadline: Deadline,
  limitMs: number = FETCH_TIMEOUT_MS,
): Promise<boolean> {
  const result = await runNetwork(["fetch", "--quiet", ORIGIN], directory, ctx, deadline, limitMs)
  return result?.code === 0
}

/**
 * Fetches `origin` within what the call's time allows: at most
 * `FETCH_TIMEOUT_MS`, and leaving `reserveMs` of the call's time for what
 * follows. True when it succeeded; false when it failed, ran out of time or
 * was skipped because less than `MIN_FETCH_MS` would remain for it.
 */
export async function fetchWithinTime(
  directory: string,
  ctx: GitContext,
  deadline: Deadline,
  reserveMs: number,
): Promise<boolean> {
  const limitMs = Math.min(FETCH_TIMEOUT_MS, deadline.remaining() - reserveMs)
  return limitMs >= MIN_FETCH_MS && (await fetchOrigin(directory, ctx, deadline, limitMs))
}

async function recordedDefault(directory: string, ctx: GitContext, deadline: Deadline): Promise<string | undefined> {
  const head = await runGit(
    ["symbolic-ref", "--quiet", "--short", `${REMOTE_REFS}${ORIGIN}/HEAD`],
    directory,
    ctx,
    deadline,
  )
  return head.code === 0 && head.stdout.trim() !== "" ? head.stdout.trim() : undefined
}

async function advertisedDefault(directory: string, ctx: GitContext, deadline: Deadline): Promise<string | undefined> {
  const listing = await runNetwork(
    ["ls-remote", "--symref", ORIGIN, "HEAD"],
    directory,
    ctx,
    deadline,
    FETCH_TIMEOUT_MS,
  )
  const name = listing?.code === 0 ? REMOTE_HEAD_LINE.exec(listing.stdout)?.[1] : undefined
  return name === undefined ? undefined : `${ORIGIN}/${name}`
}

/**
 * `origin`'s default branch and the commit it points at here: the recorded
 * `refs/remotes/origin/HEAD`, else what the remote says its `HEAD` is. Undefined
 * when neither tells, or the branch is not one of the repository's refs.
 */
export async function originDefault(
  directory: string,
  ctx: GitContext,
  deadline: Deadline,
): Promise<OriginDefault | undefined> {
  const ref = (await recordedDefault(directory, ctx, deadline)) ?? (await advertisedDefault(directory, ctx, deadline))
  if (ref === undefined) return undefined
  const sha = await commitOf(directory, `${REMOTE_REFS}${ref}`, ctx, deadline)
  return sha === undefined ? undefined : { ref, sha }
}
