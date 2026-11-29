import { modelText } from "../role"
import { MAX_RUN_NAME } from "../run/read.schemas"
import { lineOf } from "../run/read.text"
import { listed } from "../service/listing"
import type { TokenCounts, UsageMessage } from "../service/reply.history"
import { MAX_ID } from "../service/schemas"
import { dayOf, type Period } from "./period"
import type { SessionKind } from "./sessions"

/** The fields usage can be grouped by, in the order the schema lists them. */
export const GROUP_FIELDS = ["model", "agent", "directory", "kind", "day"] as const

/** One field usage can be grouped by. */
export type GroupField = (typeof GROUP_FIELDS)[number]

/** The most fields `group_by` takes: each of them once. */
export const MAX_GROUP_FIELDS = GROUP_FIELDS.length

/** The five parts of a token count, which do not overlap. */
const TOKEN_PARTS = [
  "input",
  "output",
  "reasoning",
  "cache_read",
  "cache_write",
] as const satisfies readonly (keyof TokenCounts)[]

/** What a cost is rounded to: six decimals, which hides the error of adding what the service wrote as floating point. */
const COST_SCALE = 1_000_000

/** A period that has both its sides: usage needs a start, and ends now when no end was given. */
export type UsagePeriod = Period & { from: number; to: number }

/** The value a message has for each field it can be grouped by. */
export type GroupValues = {
  model: string
  agent: string
  directory: string
  kind: Exclude<SessionKind, "all">
  day: string
}

/** What a message takes from its session: the directory and kind it is grouped under. */
export type SessionGroup = Pick<GroupValues, "directory" | "kind">

/** A message that counts: one with usage, or one that ended without, which counts with no tokens and no cost. */
export type CountedMessage = UsageMessage

/** What a group adds up: its messages, their tokens and the cost the service wrote for them. */
export type Sums = { messages: number; tokens: TokenCounts; cost: number }

/** What a result says of a group or of the whole: `cost` only when it was asked for. */
type Shown = { messages: number; tokens: TokenCounts; cost?: number }

/** One group of a result: the fields it was grouped by, and what it adds up. */
export type UsageGroup = Partial<GroupValues> & Shown

/** The whole a result adds up: the sessions that had a counted message, with usage or ended without, and the same sums as a group. */
export type UsageTotals = Shown & { sessions: number }

/** A group as a tally keeps it: the fields it was grouped by, and what it adds up. */
type Group = { values: Partial<GroupValues>; sums: Sums }

/** The usage of the messages added so far, by group. A session's own tally joins the call's with `addSession`. */
export type Tally = {
  readonly groupBy: readonly GroupField[]
  readonly timezone: string
  readonly groups: Map<string, Group>
  readonly totals: Sums
  sessions: number
}

/** What a result calls a model in a group: `<provider>/<model>` without the variant, on one line and within the id limit. */
export function modelValue(model: UsageMessage["model"]): string {
  return lineOf(modelText({ providerID: model.providerID, id: model.id }), MAX_ID)
}

const VALUE_OF: Readonly<
  Record<GroupField, (message: UsageMessage, session: SessionGroup, timezone: string) => string>
> = {
  model: (message) => modelValue(message.model),
  agent: (message) => lineOf(message.agent, MAX_RUN_NAME),
  directory: (_message, session) => session.directory,
  kind: (_message, session) => session.kind,
  day: (message, _session, timezone) => dayOf(message.created, timezone),
}

function emptySums(): Sums {
  return { messages: 0, tokens: { input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0 }, cost: 0 }
}

function addSums(into: Sums, from: Sums): void {
  into.messages += from.messages
  into.cost += from.cost
  for (const part of TOKEN_PARTS) into.tokens[part] += from.tokens[part]
}

/** An empty tally of usage grouped by `groupBy`, whose days are cut in `timezone`. */
export function newTally(groupBy: readonly GroupField[], timezone: string): Tally {
  return { groupBy, timezone, groups: new Map(), totals: emptySums(), sessions: 0 }
}

function groupOf(tally: Tally, values: Partial<GroupValues>) {
  const key = JSON.stringify(tally.groupBy.map((field) => values[field]))
  let group = tally.groups.get(key)
  if (group === undefined) {
    group = { values, sums: emptySums() }
    tally.groups.set(key, group)
  }
  return group
}

/** Adds a message whole to the group its fields name; it is the caller's to have checked that the message counts. */
export function addMessage(tally: Tally, message: CountedMessage, session: SessionGroup): void {
  const values = Object.fromEntries(
    tally.groupBy.map((field) => [field, VALUE_OF[field](message, session, tally.timezone)]),
  ) as Partial<GroupValues>
  const one: Sums = { messages: 1, tokens: message.tokens ?? emptySums().tokens, cost: message.cost ?? 0 }
  addSums(groupOf(tally, values).sums, one)
  addSums(tally.totals, one)
}

/** Joins the tally of one session, read whole, to the call's; the session counts when it had a message. Both tallies group by the same fields. */
export function addSession(into: Tally, session: Tally): void {
  for (const { values, sums } of session.groups.values()) addSums(groupOf(into, values).sums, sums)
  addSums(into.totals, session.totals)
  if (session.totals.messages > 0) into.sessions += 1
}

/** Adds the sums of a group as the service gave them, to the group the fields in `values` name, and to nothing else: the totals are the caller's to give (`addTotals`). `values` holds only the fields the tally groups by. */
export function addGroup(tally: Tally, values: Partial<GroupValues>, sums: Sums): void {
  addSums(groupOf(tally, values).sums, sums)
}

/** Adds the sums of the whole, as the service gave them, and the sessions that had a message in it. */
export function addTotals(tally: Tally, sums: Sums, sessions: number): void {
  addSums(tally.totals, sums)
  tally.sessions += sessions
}

function tokenSum(tokens: TokenCounts): number {
  return TOKEN_PARTS.reduce((sum, part) => sum + tokens[part], 0)
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** Days ascending when the groups have them, then the most tokens first, then the fields as text in the order they were asked: the same groups always come in the same order. */
function orderOf(groupBy: readonly GroupField[]): (a: Group, b: Group) => number {
  return (a, b) => {
    const byDay = groupBy.includes("day") ? compareText(a.values.day ?? "", b.values.day ?? "") : 0
    if (byDay !== 0) return byDay
    const byTokens = tokenSum(b.sums.tokens) - tokenSum(a.sums.tokens)
    if (byTokens !== 0) return byTokens
    for (const field of groupBy) {
      const byField = compareText(a.values[field] ?? "", b.values[field] ?? "")
      if (byField !== 0) return byField
    }
    return 0
  }
}

function shownOf({ messages, tokens, cost }: Sums, costs: boolean): Shown {
  return { messages, tokens: { ...tokens }, ...(costs && { cost: Math.round(cost * COST_SCALE) / COST_SCALE }) }
}

/** The totals and the groups of a tally, ordered; a cost only when `costs`, rounded to six decimals. */
export function usageOf(tally: Tally, costs: boolean): { totals: UsageTotals; groups: UsageGroup[] } {
  const groups = [...tally.groups.values()]
    .sort(orderOf(tally.groupBy))
    .map(({ values, sums }) => ({ ...values, ...shownOf(sums, costs) }))
  return { totals: { sessions: tally.sessions, ...shownOf(tally.totals, costs) }, groups }
}

/** What every usage result says of a tally, whichever way it was read: its totals, its groups cut to a list's size, and how many groups there were. */
export function shownUsage(
  tally: Tally,
  costs: boolean,
): { totals: UsageTotals; groups: UsageGroup[]; total: number; truncated: boolean } {
  const { totals, groups } = usageOf(tally, costs)
  const { kept, truncated } = listed(groups)
  return { totals, groups: kept, total: groups.length, truncated }
}
