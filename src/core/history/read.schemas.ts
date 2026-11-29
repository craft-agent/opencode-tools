import { z } from "zod"
import { MAX_ID, MAX_MODEL_TEXT } from "../service/schemas"
import { MAX_DAYS, type Period } from "./period"
import { tokensSchema, usageOutputFields } from "./read.usage.schemas"
import { SESSION_KINDS, type SessionFilters } from "./sessions"
import { GROUP_FIELDS, MAX_GROUP_FIELDS, type GroupField, type UsagePeriod } from "./usage"

/** The methods of `opencode_history_read`, in the order the schema lists them; a method is added here, in `read.arguments.ts`, in `CheckedCall` and in the dispatch of `read.tool.ts`. */
export const HISTORY_READ_METHODS = ["list", "get", "usage"] as const

/** One method of `opencode_history_read`. */
export type HistoryReadMethod = (typeof HISTORY_READ_METHODS)[number]

/** The most sessions, or messages, a read asks the service for at a time. */
export const HISTORY_PAGE_SIZE = 200
/** The most pages `list` follows: a person's service may hold far more sessions than a period needs. */
export const MAX_HISTORY_PAGES = 50
/** The most sessions `get` finds below a session. */
export const MAX_TREE_SESSIONS = 200
/** The most sessions `list` skips. */
export const MAX_OFFSET = 100_000
/** The most characters of a `from` or a `to`: a date-time with a fraction and an offset takes 29. */
const MAX_TIME_TEXT = 40
/** The most characters of a `timezone`. */
const MAX_TIMEZONE_TEXT = 64

/** The arguments of `opencode_history_read`: one `method`, and the arguments that method takes (`read.arguments.ts` checks which). */
export const historyReadInput = z.object({
  method: z
    .enum(HISTORY_READ_METHODS)
    .describe(
      "What to read: `list` the sessions of a period, `get` one session with its subagents' sessions, `usage` the tokens the sessions used in a period.",
    ),
  session: z
    .string()
    .min(1)
    .max(MAX_ID)
    .optional()
    .describe("Method `get`, required there: the id of any session the service holds, whoever started it."),
  from: z
    .string()
    .max(MAX_TIME_TEXT)
    .optional()
    .describe(
      "Methods `list` and `usage`: the start of the period, a date (`2026-03-01`) or an ISO 8601 date-time; the period runs from it up to but not including `to`. Left out, `list` has no start; `usage` needs `from` or `days`.",
    ),
  to: z
    .string()
    .max(MAX_TIME_TEXT)
    .optional()
    .describe(
      "Methods `list` and `usage`: the end of the period, a date or an ISO 8601 date-time, not included; a date is the start of that day. Left out, `list` has no end and `usage` ends now.",
    ),
  days: z
    .number()
    .int()
    .min(1)
    .max(MAX_DAYS)
    .optional()
    .describe(
      `Methods \`list\` and \`usage\`: the last N calendar days, today included, 1 to ${MAX_DAYS}; not together with \`from\` or \`to\`.`,
    ),
  timezone: z
    .string()
    .max(MAX_TIMEZONE_TEXT)
    .optional()
    .describe(
      "Methods `list` and `usage`: an IANA time zone name such as `Asia/Tokyo`; reads a date or a time written without an offset, and cuts a day. Left out, the machine's.",
    ),
  directory: z
    .string()
    .optional()
    .describe(
      "Methods `list` and `usage`: an absolute path; keeps the sessions of that directory and of any directory below it.",
    ),
  agent: z
    .string()
    .max(MAX_ID)
    .optional()
    .describe(
      "Method `list`: keeps the sessions whose agent is exactly this. Method `usage`: keeps the messages written by exactly this agent.",
    ),
  model: z
    .string()
    .max(MAX_MODEL_TEXT)
    .optional()
    .describe(
      "Method `list`: keeps the sessions on this model, written `<provider>/<model>` or as the model's id alone, exactly; with `#<variant>` the variant has to match too. Method `usage`: the same, for the messages written on it.",
    ),
  kind: z
    .enum(SESSION_KINDS)
    .optional()
    .describe(
      "Methods `list` and `usage`: `root` keeps the sessions with no parent, `subagent` those a run started as subagents, `all` both; `root` for `list` and `all` for `usage` when left out.",
    ),
  own: z
    .boolean()
    .optional()
    .describe(
      "Methods `list` and `usage`: true keeps only the caller's own runs and their subagents; false or left out, every session.",
    ),
  archived: z
    .boolean()
    .optional()
    .describe("Method `list`: true lists archived sessions too; they are left out otherwise."),
  offset: z
    .number()
    .int()
    .min(0)
    .max(MAX_OFFSET)
    .optional()
    .describe(
      "Method `list`: how many of the matching sessions to skip, newest update first; a result that was cut says `next_offset`.",
    ),
  titles: z
    .boolean()
    .optional()
    .describe("Methods `list` and `get`: true adds each session's title, which is text the session wrote."),
  costs: z
    .boolean()
    .optional()
    .describe(
      "Methods `list`, `get` and `usage`: true adds each session's cost, or the usage's, in US dollars, as the service recorded it; 0 where a provider reports none.",
    ),
  group_by: z
    .array(z.enum(GROUP_FIELDS))
    .min(1)
    .max(MAX_GROUP_FIELDS)
    .optional()
    .describe(
      `Method \`usage\`: how to group the messages, 1 to ${MAX_GROUP_FIELDS} of \`model\`, \`agent\`, \`directory\`, \`kind\` and \`day\`, none twice; \`model\` when left out.`,
    ),
})

const sessionSchema = z.object({
  session: z.string(),
  parent: z.string().optional().describe("A subagent's session: the id of its parent."),
  forked_from: z.string().optional().describe("Present for a fork: the id of the session it was copied from."),
  own: z.boolean().describe("True for the caller's own run, and for a subagent of one."),
  title: z.string().optional().describe("With `titles` true, when the session has a title."),
  directory: z.string(),
  agent: z.string().optional(),
  model: z.string().optional().describe("The session's model written `<provider>/<model>`, with `#<variant>`."),
  created: z.string().describe("ISO 8601 in UTC."),
  updated: z.string().describe("ISO 8601 in UTC."),
  archived: z
    .string()
    .optional()
    .describe("When the session was archived, ISO 8601 in UTC; absent for one that is not."),
  tokens: tokensSchema.describe(
    "The session's own totals over its whole life, in five parts that do not overlap; not what it used in a period.",
  ),
  cost: z
    .number()
    .optional()
    .describe("With `costs` true: what the service recorded in US dollars over the session's whole life."),
})

const periodSchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  timezone: z.string(),
})

/** The result of `opencode_history_read`: the fields every method has, and those of the method that was read, each left out by the others. */
export const historyReadOutput = z.object({
  method: z.enum(HISTORY_READ_METHODS).describe("The method that was read."),
  service_started: z.boolean().describe("True when this call found no service running and started one."),
  period: periodSchema
    .optional()
    .describe(
      "Methods `list` and `usage`: the period that was read, in UTC; for `list` present when it has a start or an end.",
    ),
  sessions: z.array(sessionSchema).optional().describe("Method `list`: the matching sessions, newest update first."),
  total: z
    .number()
    .optional()
    .describe(
      "Methods `list` and `get`: how many sessions there are among those that were read, before the size limit. Method `usage`: how many groups there are, before the size limit.",
    ),
  offset: z.number().optional().describe("Method `list`: how many matching sessions were skipped."),
  next_offset: z
    .number()
    .optional()
    .describe("Method `list`, present when the result was cut: the `offset` that lists the sessions after these."),
  truncated: z
    .boolean()
    .optional()
    .describe(
      "Methods `list` and `get`: true when sessions were left out of the result. Method `usage`: true when groups were left out; `totals` still count everything that was read.",
    ),
  more: z
    .boolean()
    .optional()
    .describe(
      "Methods `list` and `get`, present and true when the reading stopped before the end of what there is: `total` is then a lower bound. Method `usage`: the list of sessions was left before the start of the period, so the oldest sessions are not counted.",
    ),
  session: sessionSchema.optional().describe("Method `get`: the session that was asked for."),
  subagents: z
    .array(sessionSchema)
    .optional()
    .describe("Method `get`: the sessions below it at any depth, oldest created first, each with its `parent`."),
  ...usageOutputFields,
})

/** The arguments of a call of `opencode_history_read`. */
export type HistoryReadInput = z.output<typeof historyReadInput>
/** The result of a call of `opencode_history_read`. */
export type HistoryReadOutput = z.input<typeof historyReadOutput>

/** What a result adds to each session, which no filter changes. */
type Shown = { titles: boolean; costs: boolean }

/**
 * A call whose arguments and context have been checked, with what the checks
 * resolved: nothing about it can be refused once the service is connected.
 */
export type CheckedCall =
  | ({ method: "list"; period: Period; filters: SessionFilters; offset: number } & Shown)
  | ({ method: "get"; session: string } & Shown)
  | {
      method: "usage"
      period: UsagePeriod
      /** By session: the directory, the kind and `own`; archived sessions always count. */
      filters: SessionFilters
      /** By message: the agent that wrote it, and the model it was written on. */
      agent?: string
      model?: string
      groupBy: readonly GroupField[]
      costs: boolean
    }

/** The checked call of one method. */
export type CallOf<Method extends HistoryReadMethod> = Extract<CheckedCall, { method: Method }>
