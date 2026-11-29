import { z } from "zod"
import { GROUP_FIELDS } from "./usage"

/** How usage can be read, as a result says: `statistics` is the service's own, `messages` counts the assistant messages of each session. */
export const USAGE_SOURCES = ["statistics", "messages"] as const

/** Token counts as a result gives them: five parts that do not overlap. */
export const tokensSchema = z.object({
  input: z.number(),
  output: z.number(),
  reasoning: z.number(),
  cache_read: z.number(),
  cache_write: z.number(),
})

const COST_DESCRIPTION = "With `costs` true: what the service recorded in US dollars, rounded to six decimals."

const usageGroupSchema = z.object({
  model: z.string().optional().describe("With `model` in `group_by`: `<provider>/<model>`, without the variant."),
  agent: z.string().optional().describe("With `agent` in `group_by`."),
  directory: z.string().optional().describe("With `directory` in `group_by`: the directory of the messages' session."),
  kind: z
    .enum(["root", "subagent"])
    .optional()
    .describe("With `kind` in `group_by`: whether the messages' session has no parent (`root`) or is a subagent's."),
  day: z
    .string()
    .optional()
    .describe("With `day` in `group_by`: the calendar day the messages were created on in `timezone`, `YYYY-MM-DD`."),
  messages: z
    .number()
    .describe("How many assistant messages the group holds, those that ended without usage included."),
  tokens: tokensSchema,
  cost: z.number().optional().describe(COST_DESCRIPTION),
})

/** The fields of a result that only method `usage` has, as `historyReadOutput` adds them. */
export const usageOutputFields = {
  source: z
    .enum(USAGE_SOURCES)
    .optional()
    .describe(
      "Method `usage`: how the usage was read; `statistics` is the service's own, `messages` counts each session's assistant messages.",
    ),
  group_by: z.array(z.enum(GROUP_FIELDS)).optional().describe("Method `usage`: the fields the groups are grouped by."),
  totals: z
    .object({
      sessions: z
        .number()
        .describe(
          "The sessions that had at least one counted message; read from the statistics, it also counts a session that only took a prompt in the period.",
        ),
      messages: z.number(),
      tokens: tokensSchema,
      cost: z.number().optional().describe(COST_DESCRIPTION),
    })
    .optional()
    .describe("Method `usage`: the usage of everything that was read, whatever the groups below were cut to."),
  groups: z
    .array(usageGroupSchema)
    .optional()
    .describe(
      "Method `usage`: the usage by group, the days first oldest first when `day` is a field, then the most tokens first.",
    ),
  partial: z
    .boolean()
    .optional()
    .describe("Method `usage`, present and true when the result could not read everything: see `unread` and `more`."),
  unread: z
    .object({
      sessions: z
        .number()
        .optional()
        .describe("Sessions left out: not started before the call's time ended, or whose read failed."),
      messages: z
        .number()
        .optional()
        .describe("Messages in the period that are still being written, so their usage is not known yet."),
      days: z
        .number()
        .optional()
        .describe(
          "Days left out of a usage grouped by day and read from the statistics: not started before the call's time ended, or whose request failed.",
        ),
    })
    .optional()
    .describe("Method `usage`: what was not read, only the counts that are not 0."),
}
