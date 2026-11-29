import type { Deadline } from "../deadline"
import type { ToolContext } from "../tool"
import type { EnterBase } from "./enter.schemas"
import { commitOf } from "./git"
import { FETCH_TIMEOUT_MS, fetchOrigin, originDefault, type OriginDefault } from "./git.remote"
import { refused } from "./refusal"

/** What a call leaves of its time for what follows the fetch: making the worktree, loading it, the move and the reads. */
export const ENTER_RESERVE_MS = 20_000
/** The least time worth a fetch: with less than this left for it the fetch is skipped. */
export const MIN_FETCH_MS = 3_000

/** The ref a branch that starts at the session's own commit names as its base. */
const HEAD = "HEAD"

/** Where a new branch starts, and what was done to find out. */
export type StartPoint = OriginDefault & {
  /** Whether `origin` was fetched; null when nothing was fetched because the branch starts at `HEAD`. */
  fetched: boolean | null
  /** What the caller should know of how the start was found. */
  warnings: string[]
}

/**
 * Where the branch starts. `head` is the commit the checkout is on, and there
 * is none on an unborn branch (`no_commit`). `default` is `origin`'s default
 * branch after a fetch, which gets at most `FETCH_TIMEOUT_MS` and leaves
 * `ENTER_RESERVE_MS` of the call's time for the rest, and is skipped when less
 * than `MIN_FETCH_MS` would remain for it; a fetch that did not happen is a
 * warning, since the branch then starts where the last fetch left the default
 * branch. A default branch that cannot be told is `no_default`.
 */
export async function startPoint(
  source: string,
  base: EnterBase,
  ctx: ToolContext,
  deadline: Deadline,
): Promise<StartPoint> {
  if (base === "head") {
    const sha = await commitOf(source, HEAD, ctx, deadline)
    if (sha === undefined) {
      throw refused(
        "no_commit",
        "The session's checkout has no commit yet, so there is nothing for the branch to start at.",
      )
    }
    return { ref: HEAD, sha, fetched: null, warnings: [] }
  }

  const limitMs = Math.min(FETCH_TIMEOUT_MS, deadline.remaining() - ENTER_RESERVE_MS)
  const fetched = limitMs >= MIN_FETCH_MS && (await fetchOrigin(source, ctx, deadline, limitMs))
  const found = await originDefault(source, ctx, deadline)
  if (found === undefined) {
    throw refused(
      "no_default",
      'The default branch of origin cannot be told; pass base "head" to start the branch at the commit the session\'s checkout is on.',
    )
  }
  return {
    ...found,
    fetched,
    warnings: fetched
      ? []
      : [`Origin was not fetched, so the branch starts where the last fetch left its default branch, ${found.ref}.`],
  }
}
