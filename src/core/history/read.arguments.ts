import { ToolError } from "../errors"
import { methodArguments } from "../methods"
import { periodOf } from "./period"
import { historyReadInput, type HistoryReadInput, type HistoryReadMethod } from "./read.schemas"
import type { GroupField, UsagePeriod } from "./usage"

type ArgumentName = keyof HistoryReadInput & string

/** What `usage` groups by when `group_by` is left out. */
const DEFAULT_GROUP_BY: readonly GroupField[] = ["model"]

/** The arguments each method takes besides the shared ones. */
const METHOD_ARGUMENTS: Readonly<Record<HistoryReadMethod, readonly ArgumentName[]>> = {
  list: [
    "from",
    "to",
    "days",
    "timezone",
    "directory",
    "agent",
    "model",
    "kind",
    "own",
    "archived",
    "offset",
    "titles",
  ],
  get: ["session", "titles"],
  usage: ["from", "to", "days", "timezone", "directory", "agent", "model", "kind", "own", "group_by"],
}

/** The argument rules of `opencode_history_read`'s methods: what a method refuses, and what it requires. */
export const { refuseForeignArguments, requireArgument } = methodArguments<HistoryReadInput>({
  names: Object.keys(historyReadInput.shape) as ArgumentName[],
  shared: ["method", "costs"],
  methods: METHOD_ARGUMENTS,
})

/**
 * The period `usage` reads: it needs a start (`days`, or `from`), and with no
 * end it ends at `now`. `invalid_argument` for a call with no start, and for a
 * start that is not before `now`, which the period would be empty of.
 */
export function requireUsagePeriod(args: HistoryReadInput, now: number): UsagePeriod {
  const period = periodOf(args, now)
  if (period.from === undefined) throw new ToolError("invalid_argument", "usage needs a period: give days, or from.")
  const to = period.to ?? now
  if (period.from >= to) {
    throw new ToolError("invalid_argument", `Argument "from" must be before now when "to" is left out.`)
  }
  return { ...period, from: period.from, to }
}

/** The fields `usage` groups by: those given, or `DEFAULT_GROUP_BY`; `invalid_argument` when one is given twice. */
export function groupByOf(args: HistoryReadInput): readonly GroupField[] {
  const groupBy = args.group_by ?? DEFAULT_GROUP_BY
  if (new Set(groupBy).size < groupBy.length) {
    throw new ToolError("invalid_argument", `Argument "group_by" must name each field once at most.`)
  }
  return groupBy
}
