import { z } from "zod"
import { runSummaryFields } from "../run/summary"
import { MAX_ID } from "../service/schemas"

/** Where a new branch can start: `origin`'s default branch after a fetch, or the commit the session's checkout is on. */
export const ENTER_BASES = ["default", "head"] as const

/** Where a new branch starts. */
export type EnterBase = (typeof ENTER_BASES)[number]

/** Where a branch starts when the call says nothing. */
export const DEFAULT_BASE: EnterBase = "default"

/** The most characters of a branch's name. */
export const MAX_BRANCH = 100

/** The arguments of `opencode_worktree_enter`. */
export const enterInput = z.object({
  session: z.string().min(1).max(MAX_ID).describe("The id of an idle session a start returned."),
  branch: z
    .string()
    .min(1)
    .max(MAX_BRANCH)
    .describe(`The new branch: 1 to ${MAX_BRANCH} characters, a name git accepts and no branch has yet.`),
  base: z
    .enum(ENTER_BASES)
    .optional()
    .describe(
      "Where the branch starts: `default` (when left out) is origin's default branch after a fetch, `head` the commit the session's checkout is on.",
    ),
})

/** The result of `opencode_worktree_enter`. */
export const enterOutput = z.object({
  service_started: z.boolean().describe("True when this call found no service running and started one."),
  session: z.string().describe("The run's session, now in the worktree."),
  directory: z.string().describe("The worktree's directory: the top level of the new worktree the session is in."),
  branch: z.string().describe("The new branch the worktree is on, which the session is now bound to."),
  base: z
    .object({
      ref: z
        .string()
        .describe("What the branch starts at: `HEAD` for `head`, else origin's default branch, such as `origin/main`."),
      sha: z.string().describe("The commit the branch was made at."),
    })
    .describe("Where the branch starts."),
  moved_from: z.string().describe("The directory the session left, which stays as it was."),
  fetched: z
    .boolean()
    .nullable()
    .describe(
      "True when origin was fetched before the branch was made; false when it was not (see `warnings`); null for `head`, which fetches nothing.",
    ),
  warnings: z
    .array(z.string())
    .describe("What the caller should know of how the branch was made; empty when there is nothing."),
  ...runSummaryFields("after the session was moved"),
})

/** The arguments of a call of `opencode_worktree_enter`. */
export type EnterInput = z.output<typeof enterInput>
/** The result of a call of `opencode_worktree_enter`. */
export type EnterOutput = z.input<typeof enterOutput>
