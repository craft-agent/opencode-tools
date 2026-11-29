import { z } from "zod"
import { runSummaryFields } from "../run/summary"
import { MAX_ID } from "../service/schemas"

/** Why a worktree's branch is still there after a leave, in the order the tool's description gives them. */
export const KEPT_BECAUSE = [
  "detached",
  "default_branch",
  "checked_out",
  "not_landed",
  "moved",
  "delete_failed",
] as const

/** Why a leave kept the branch. */
export type KeptBecause = (typeof KEPT_BECAUSE)[number]

/** The arguments of `opencode_worktree_leave`. */
export const leaveInput = z.object({
  session: z
    .string()
    .min(1)
    .max(MAX_ID)
    .describe("The id of an idle session of the caller's that sits in the worktree to leave."),
})

/** The result of `opencode_worktree_leave`. */
export const leaveOutput = z.object({
  service_started: z.boolean().describe("True when this call found no service running and started one."),
  session: z.string().describe("The run's session, now in the repository's main checkout."),
  removed: z.string().describe("The worktree's directory, which is gone."),
  moved_to: z.string().describe("The repository's main checkout: where the sessions are now."),
  sessions: z
    .array(z.string())
    .describe("The sessions that were moved, the named one included: the caller's own that sat in the worktree."),
  left_behind: z
    .number()
    .int()
    .describe(
      "How many sessions of others (another caller's, a person's own) sat in the worktree and stay in its removed directory.",
    ),
  branch: z.string().nullable().describe("The branch the worktree was on; null on a detached HEAD."),
  branch_deleted: z.boolean().describe("True when the branch had landed and was deleted."),
  landed_in: z
    .string()
    .nullable()
    .describe("Where the deleted branch's tip is: origin's default branch, such as `origin/main`; null when kept."),
  kept_because: z
    .enum(KEPT_BECAUSE)
    .nullable()
    .describe(
      "Why the branch is still there; null when it was deleted: `detached` (the worktree had no branch), `default_branch` (it is origin's default branch), `checked_out` (another worktree has it checked out), `not_landed` (its tip is not in origin's default branch, or that could not be proven), `moved` (the branch moved on while it was being deleted), `delete_failed` (git did not delete it, or the check could not be made).",
    ),
  fetched: z
    .boolean()
    .nullable()
    .describe(
      "True when origin was fetched to prove the branch landed; false when it was not (see `warnings`); null when no fetch was tried.",
    ),
  warnings: z
    .array(z.string())
    .describe("What the caller should know of how the leave went; empty when there is nothing."),
  ...runSummaryFields("after the session was moved back"),
})

/** The arguments of a call of `opencode_worktree_leave`. */
export type LeaveInput = z.output<typeof leaveInput>
/** The result of a call of `opencode_worktree_leave`. */
export type LeaveOutput = z.input<typeof leaveOutput>
