import { ToolError } from "../errors"
import { shown } from "../text"

/** The most days `days` takes. */
export const MAX_DAYS = 366

/** What a call says of its period, as the tool's arguments give it. */
export type PeriodInput = { from?: string; to?: string; days?: number; timezone?: string }

/** A period as a read uses it: from `from` up to but not including `to`, each in epoch milliseconds and absent when the period is open on that side; `timezone` is the IANA name dates were read in and days are cut in. */
export type Period = { from?: number; to?: number; timezone: string }

const MS_PER_SECOND = 1000
const MS_PER_MINUTE = 60 * MS_PER_SECOND
const MS_PER_HOUR = 60 * MS_PER_MINUTE
const MS_PER_DAY = 24 * MS_PER_HOUR
const FRACTION_DIGITS = 3

/** A date, or a date-time with seconds and a fraction of a second as options, then an offset as an option; groups: year, month, day, hour, minute, second, fraction, offset. */
const TIME = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?)?$/

/** A time zone's formatters, one per name: a usage read asks for the day of every message. */
const formatters = new Map<string, Intl.DateTimeFormat>()

/** A calendar date and a time of day, as a clock on the wall shows them. */
type Wall = { year: number; month: number; day: number; hour: number; minute: number; second: number }

function invalid(message: string): ToolError {
  return new ToolError("invalid_argument", message)
}

function formatterOf(timezone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timezone)
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    })
    formatters.set(timezone, formatter)
  }
  return formatter
}

function wallOf(ms: number, timezone: string): Wall {
  const parts = formatterOf(timezone).formatToParts(ms)
  const values = new Map<string, number>(parts.map((part) => [part.type, Number(part.value)]))
  const at = (type: string) => values.get(type) ?? 0
  return {
    year: at("year"),
    month: at("month"),
    day: at("day"),
    hour: at("hour"),
    minute: at("minute"),
    second: at("second"),
  }
}

/** The wall as if it were read in UTC: the number a clock shows, not an instant. */
function asUtc(wall: Partial<Wall> & Pick<Wall, "year" | "month" | "day">, millisecond = 0): number {
  const date = new Date(0)
  date.setUTCFullYear(wall.year, wall.month - 1, wall.day)
  date.setUTCHours(wall.hour ?? 0, wall.minute ?? 0, wall.second ?? 0, millisecond)
  return date.getTime()
}

/** The zone's offset from UTC at an instant, in milliseconds: what the wall shows minus the instant, to the second. */
function offsetAt(ms: number, timezone: string): number {
  return asUtc(wallOf(ms, timezone)) - Math.floor(ms / MS_PER_SECOND) * MS_PER_SECOND
}

/**
 * The instant a wall-clock time (as `asUtc` gives it) is in `timezone`. The
 * offsets a day before and a day after bound any one change of the clocks; an
 * instant that reads back as the same wall time is a match, and of two (the hour
 * repeated) the earlier wins. With none (the hour skipped) the offset from before
 * the change applies, so the time lands after the skipped hour.
 */
function instantOf(local: number, timezone: string): number {
  const before = offsetAt(local - MS_PER_DAY, timezone)
  const after = offsetAt(local + MS_PER_DAY, timezone)
  const matches = [local - before, local - after].filter((instant) => offsetAt(instant, timezone) === local - instant)
  return matches.length > 0 ? Math.min(...matches) : local - before
}

const two = (value: number) => String(value).padStart(2, "0")
const dayText = ({ year, month, day }: Wall) => `${String(year).padStart(4, "0")}-${two(month)}-${two(day)}`

function daysIn(year: number, month: number): number {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  return month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31
}

/** The calendar day `day` (`YYYY-MM-DD`) as `asUtc` gives it, at 00:00. */
function utcOfDay(day: string): number {
  const [year, month, date] = day.split("-").map(Number)
  return asUtc({ year, month, day: date })
}

/** The calendar day `count` days after `day` (`YYYY-MM-DD`), counted on the calendar, so a day of 23 or 25 hours is one day. */
export function addDays(day: string, count: number): string {
  return new Date(utcOfDay(day) + count * MS_PER_DAY).toISOString().slice(0, 10)
}

/** How many calendar days lie from `first` through `last` (`YYYY-MM-DD`, `first` not after `last`), counted on the calendar, so a day of 23 or 25 hours is one day. */
export function daysBetween(first: string, last: string): number {
  return Math.round((utcOfDay(last) - utcOfDay(first)) / MS_PER_DAY) + 1
}

/** The calendar day an instant falls on in `timezone`, as `YYYY-MM-DD`. */
export function dayOf(ms: number, timezone: string): string {
  return dayText(wallOf(ms, timezone))
}

/** The first instant of the calendar day `day` (`YYYY-MM-DD`) in `timezone`, in epoch milliseconds. */
export function startOfDay(day: string, timezone: string): number {
  return instantOf(utcOfDay(day), timezone)
}

/**
 * The part of the calendar day `day` (`YYYY-MM-DD`) that lies in a period, from
 * the later of the day's start and the period's start up to the earlier of the
 * next day's start and the period's end; `undefined` when none of it does, as
 * for a day the clocks skipped altogether.
 */
export function partOfDay(
  day: string,
  period: { from: number; to: number; timezone: string },
): { from: number; to: number } | undefined {
  const from = Math.max(period.from, startOfDay(day, period.timezone))
  const to = Math.min(period.to, startOfDay(addDays(day, 1), period.timezone))
  return from < to ? { from, to } : undefined
}

/** The instant a matched `from` or `to` stands for, or `undefined` for a time that does not exist. */
function instantFrom(match: RegExpExecArray, timezone: string): number | undefined {
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map((group) => Number(group ?? 0))
  const millisecond = Number((match[7] ?? "").padEnd(FRACTION_DIGITS, "0"))
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysIn(year, month)) return undefined
  if (hour > 23 || minute > 59 || second > 59) return undefined
  const local = asUtc({ year, month, day, hour, minute, second }, millisecond)
  const offset = match[8]
  if (offset === undefined) return instantOf(local, timezone)
  if (offset === "Z") return local
  const [offsetHour, offsetMinute] = offset.slice(1).split(":").map(Number)
  if (offsetHour > 23 || offsetMinute > 59) return undefined
  const sign = offset.startsWith("-") ? -1 : 1
  return local - sign * (offsetHour * MS_PER_HOUR + offsetMinute * MS_PER_MINUTE)
}

function readTime(name: "from" | "to", text: string, timezone: string): number {
  const match = TIME.exec(text)
  const instant = match === null ? undefined : instantFrom(match, timezone)
  if (instant === undefined) {
    throw invalid(
      `Argument "${name}" must be a date (2026-03-01) or a date-time, with an offset or without (2026-03-01T15:00, 2026-03-01T15:00:00.5, 2026-03-01T15:00:00+09:00, 2026-03-01T06:00:00Z), and a real one; got ${shown(text)}.`,
    )
  }
  return instant
}

function machineTimezone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone
}

/** The period of a call at `now` (epoch milliseconds). Throws `ToolError("invalid_argument", …)` for what it cannot read. */
export function periodOf(input: PeriodInput, now: number): Period {
  const timezone = input.timezone ?? machineTimezone()
  try {
    formatterOf(timezone)
  } catch {
    throw invalid(`Argument "timezone" must be an IANA time zone name such as Asia/Tokyo; got ${shown(timezone)}.`)
  }
  const { from, to, days } = input
  if (days !== undefined) {
    if (from !== undefined || to !== undefined) throw invalid("Give days, or from and to, not both.")
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) {
      throw invalid(`Argument "days" must be a whole number from 1 to ${MAX_DAYS}.`)
    }
    const today = dayOf(now, timezone)
    return {
      from: startOfDay(addDays(today, 1 - days), timezone),
      to: startOfDay(addDays(today, 1), timezone),
      timezone,
    }
  }
  const start = from === undefined ? undefined : readTime("from", from, timezone)
  const end = to === undefined ? undefined : readTime("to", to, timezone)
  if (start !== undefined && end !== undefined && start >= end) {
    throw invalid(`Argument "from" must be before "to": the period runs up to but not including "to".`)
  }
  return {
    ...(start === undefined ? {} : { from: start }),
    ...(end === undefined ? {} : { to: end }),
    timezone,
  }
}

/** Whether a session with these times is in the period: updated at or after its start and created before its end; an open side excludes nothing. */
export function inPeriod(period: Period, time: { created: number; updated: number }): boolean {
  return (
    (period.from === undefined || time.updated >= period.from) && (period.to === undefined || time.created < period.to)
  )
}

/** An instant as a result gives it: ISO 8601 in UTC, to the second (`2026-03-01T15:00:00Z`). */
export function isoOf(ms: number): string {
  return new Date(Math.floor(ms / MS_PER_SECOND) * MS_PER_SECOND).toISOString().replace(".000Z", "Z")
}

/** The period as a result states it: its sides as `isoOf` writes them, those it has, and the time zone. */
export function shownPeriod(period: Period): { from?: string; to?: string; timezone: string } {
  return {
    ...(period.from === undefined ? {} : { from: isoOf(period.from) }),
    ...(period.to === undefined ? {} : { to: isoOf(period.to) }),
    timezone: period.timezone,
  }
}
