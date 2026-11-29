import { describe, expect, test } from "bun:test"
import { ToolError } from "../errors"
import { MAX_DAYS, dayOf, inPeriod, isoOf, periodOf, shownPeriod, startOfDay, type PeriodInput } from "./period"

const UTC = "UTC"
const TOKYO = "Asia/Tokyo"
const NEW_YORK = "America/New_York"
/** A zone whose clocks went forward at midnight on 2018-11-04, so that day began at 01:00. */
const SAO_PAULO = "America/Sao_Paulo"
const NOW = Date.UTC(2026, 2, 1, 12)

const at = (iso: string) => Date.parse(iso)

function refusal(run: () => unknown): ToolError {
  try {
    run()
  } catch (error) {
    if (error instanceof ToolError) return error
    throw error
  }
  throw new Error("expected a ToolError")
}

function read(input: PeriodInput, now = NOW) {
  const { from, to, timezone } = periodOf(input, now)
  return { from: from === undefined ? undefined : isoOf(from), to: to === undefined ? undefined : isoOf(to), timezone }
}

describe("periodOf: from and to", () => {
  test("reads a date as the first instant of that day in the time zone", () => {
    expect(read({ from: "2026-03-01", timezone: TOKYO }).from).toBe("2026-02-28T15:00:00Z")
    expect(read({ to: "2026-03-01", timezone: UTC }).to).toBe("2026-03-01T00:00:00Z")
    expect(read({ from: "2026-03-08", timezone: NEW_YORK }).from).toBe("2026-03-08T05:00:00Z")
  })

  test("reads a date-time without an offset as that wall-clock time in the time zone", () => {
    expect(read({ from: "2026-03-01T09:30", timezone: TOKYO }).from).toBe("2026-03-01T00:30:00Z")
    expect(read({ from: "2026-03-01T09:30:45", timezone: TOKYO }).from).toBe("2026-03-01T00:30:45Z")
    expect(periodOf({ from: "2026-03-01T09:30:45.5", timezone: TOKYO }, NOW).from).toBe(at("2026-03-01T00:30:45.500Z"))
    expect(periodOf({ from: "2026-03-01T09:30:45.12", timezone: TOKYO }, NOW).from).toBe(at("2026-03-01T00:30:45.120Z"))
    expect(periodOf({ from: "2026-03-01T09:30:45.123", timezone: TOKYO }, NOW).from).toBe(
      at("2026-03-01T00:30:45.123Z"),
    )
    expect(read({ to: "2026-03-01T10:00", timezone: NEW_YORK }).to).toBe("2026-03-01T15:00:00Z")
  })

  test("reads a date-time with Z or an offset as that instant, whatever the time zone", () => {
    for (const timezone of [UTC, TOKYO, NEW_YORK]) {
      expect(read({ from: "2026-03-01T15:00:00Z", timezone }).from).toBe("2026-03-01T15:00:00Z")
      expect(read({ from: "2026-03-01T15:00+09:00", timezone }).from).toBe("2026-03-01T06:00:00Z")
      expect(read({ from: "2026-03-01T15:00:00-05:30", timezone }).from).toBe("2026-03-01T20:30:00Z")
    }
  })

  test("accepts a leap day and the first and last moments of a day", () => {
    expect(read({ from: "2024-02-29", timezone: UTC }).from).toBe("2024-02-29T00:00:00Z")
    expect(read({ to: "2026-12-31T23:59:59", timezone: UTC }).to).toBe("2026-12-31T23:59:59Z")
  })

  test.each([
    ["a space for the T", "2026-03-01 15:00"],
    ["a day that does not exist", "2026-02-30"],
    ["a 29 February of a year that is not a leap year", "2025-02-29"],
    ["an hour of 24", "2026-03-01T24:00"],
    ["a month of 13", "2026-13-01"],
    ["the year 0", "0000-01-01"],
    ["an hour without minutes", "2026-03-01T15"],
    ["60 seconds", "2026-03-01T15:00:60"],
    ["4 digits of a second's fraction", "2026-03-01T15:00:00.1234"],
    ["a fraction without seconds", "2026-03-01T15:00.5"],
    ["an offset without a colon", "2026-03-01T15:00+0900"],
    ["an offset of 24 hours", "2026-03-01T15:00+24:00"],
    ["a lower-case z", "2026-03-01T15:00z"],
    ["an offset on a date", "2026-03-01Z"],
    ["a date without leading zeros", "2026-3-1"],
    ["a word", "yesterday"],
    ["nothing", ""],
  ])("refuses %s, naming the argument and the forms it takes", (_, text) => {
    for (const name of ["from", "to"] as const) {
      const error = refusal(() => periodOf({ [name]: text, timezone: UTC }, NOW))
      expect(error).toMatchObject({ code: "invalid_argument" })
      expect(error.message).toContain(`"${name}"`)
      expect(error.message).toContain("2026-03-01T15:00:00+09:00")
    }
  })

  test("echoes no more than a short piece of what it was given", () => {
    const error = refusal(() => periodOf({ from: "x".repeat(10_000) }, NOW))
    expect(error.message.length).toBeLessThan(500)
  })

  test("refuses a start that is not before the end", () => {
    for (const [from, to] of [
      ["2026-03-02", "2026-03-01"],
      ["2026-03-01", "2026-03-01"],
      ["2026-03-01T00:00+09:00", "2026-02-28T15:00Z"],
    ]) {
      const error = refusal(() => periodOf({ from, to, timezone: UTC }, NOW))
      expect(error).toMatchObject({ code: "invalid_argument" })
      expect(error.message).toContain('"from"')
    }
    expect(read({ from: "2026-03-01", to: "2026-03-02", timezone: UTC })).toEqual({
      from: "2026-03-01T00:00:00Z",
      to: "2026-03-02T00:00:00Z",
      timezone: UTC,
    })
  })

  test("is open on both sides with none of from, to and days", () => {
    expect(periodOf({ timezone: UTC }, NOW)).toStrictEqual({ timezone: UTC })
    expect(periodOf({ from: "2026-03-01", timezone: UTC }, NOW)).not.toHaveProperty("to")
    expect(periodOf({ to: "2026-03-01", timezone: UTC }, NOW)).not.toHaveProperty("from")
  })
})

describe("periodOf: timezone", () => {
  test("is the machine's when left out", () => {
    const machine = Intl.DateTimeFormat().resolvedOptions().timeZone
    expect(periodOf({}, NOW).timezone).toBe(machine)
    expect(periodOf({ days: 1 }, NOW).from).toBe(startOfDay(dayOf(NOW, machine), machine))
  })

  test.each(["Mars/Olympus", "", "x".repeat(10_000)])(
    "refuses the unknown zone %#, naming the argument",
    (timezone) => {
      const error = refusal(() => periodOf({ timezone }, NOW))
      expect(error).toMatchObject({ code: "invalid_argument" })
      expect(error.message).toContain('"timezone"')
      expect(error.message.length).toBeLessThan(500)
    },
  )
})

describe("periodOf: days", () => {
  test("is the day alone for 1, cut in the zone's day, not UTC's", () => {
    expect(read({ days: 1, timezone: TOKYO }, at("2026-03-01T14:59:59Z"))).toEqual({
      from: "2026-02-28T15:00:00Z",
      to: "2026-03-01T15:00:00Z",
      timezone: TOKYO,
    })
    expect(read({ days: 1, timezone: TOKYO }, at("2026-03-01T15:00:00Z"))).toEqual({
      from: "2026-03-01T15:00:00Z",
      to: "2026-03-02T15:00:00Z",
      timezone: TOKYO,
    })
    expect(read({ days: 1, timezone: UTC }, at("2026-03-01T15:00:00Z")).from).toBe("2026-03-01T00:00:00Z")
  })

  test("is the last 7 calendar days, today included", () => {
    expect(read({ days: 7, timezone: TOKYO }, at("2026-03-01T14:59:59Z"))).toMatchObject({
      from: "2026-02-22T15:00:00Z",
      to: "2026-03-01T15:00:00Z",
    })
  })

  test("counts calendar days across the clocks going forward, a day of 23 hours", () => {
    expect(read({ days: 1, timezone: NEW_YORK }, at("2026-03-08T12:00:00Z"))).toMatchObject({
      from: "2026-03-08T05:00:00Z",
      to: "2026-03-09T04:00:00Z",
    })
    expect(read({ days: 2, timezone: NEW_YORK }, at("2026-03-09T12:00:00Z"))).toMatchObject({
      from: "2026-03-08T05:00:00Z",
      to: "2026-03-10T04:00:00Z",
    })
    expect(read({ days: 7, timezone: NEW_YORK }, at("2026-03-10T12:00:00Z"))).toMatchObject({
      from: "2026-03-04T05:00:00Z",
      to: "2026-03-11T04:00:00Z",
    })
  })

  test("counts calendar days across the clocks going back, a day of 25 hours", () => {
    expect(read({ days: 1, timezone: NEW_YORK }, at("2026-11-01T12:00:00Z"))).toMatchObject({
      from: "2026-11-01T04:00:00Z",
      to: "2026-11-02T05:00:00Z",
    })
  })

  test("takes the most days it allows and no more", () => {
    const { from, to } = periodOf({ days: MAX_DAYS, timezone: UTC }, NOW)
    expect(((to ?? 0) - (from ?? 0)) / 86_400_000).toBe(MAX_DAYS)
    expect(isoOf(to ?? 0)).toBe("2026-03-02T00:00:00Z")
  })

  test.each([0, -1, MAX_DAYS + 1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("refuses %p days", (days) => {
    const error = refusal(() => periodOf({ days, timezone: UTC }, NOW))
    expect(error).toMatchObject({ code: "invalid_argument" })
    expect(error.message).toContain('"days"')
  })

  test.each([{ from: "2026-03-01" }, { to: "2026-03-01" }, { from: "2026-03-01", to: "2026-03-02" }])(
    "refuses days given with %p",
    (sides) => {
      const error = refusal(() => periodOf({ days: 3, timezone: UTC, ...sides }, NOW))
      expect(error).toMatchObject({ code: "invalid_argument" })
      expect(error.message).toContain("days")
      expect(error.message).toContain("from")
    },
  )
})

describe("inPeriod", () => {
  const period = { from: 1000, to: 2000, timezone: UTC }

  test("takes a session updated at or after the start and created before the end", () => {
    expect(inPeriod(period, { created: 0, updated: 1000 })).toBe(true)
    expect(inPeriod(period, { created: 0, updated: 999 })).toBe(false)
    expect(inPeriod(period, { created: 1999, updated: 5000 })).toBe(true)
    expect(inPeriod(period, { created: 2000, updated: 5000 })).toBe(false)
    expect(inPeriod(period, { created: 1500, updated: 1500 })).toBe(true)
  })

  test("excludes nothing on an open side", () => {
    expect(inPeriod({ to: 2000, timezone: UTC }, { created: 1999, updated: 0 })).toBe(true)
    expect(inPeriod({ to: 2000, timezone: UTC }, { created: 2000, updated: 9000 })).toBe(false)
    expect(inPeriod({ from: 1000, timezone: UTC }, { created: 9000, updated: 9000 })).toBe(true)
    expect(inPeriod({ timezone: UTC }, { created: 0, updated: 0 })).toBe(true)
  })
})

describe("isoOf and shownPeriod", () => {
  test("writes ISO 8601 in UTC to the second, cutting the milliseconds", () => {
    expect(isoOf(Date.UTC(2026, 2, 1, 15))).toBe("2026-03-01T15:00:00Z")
    expect(isoOf(Date.UTC(2026, 2, 1, 15, 0, 0, 999))).toBe("2026-03-01T15:00:00Z")
    expect(isoOf(0)).toBe("1970-01-01T00:00:00Z")
    expect(isoOf(-1)).toBe("1969-12-31T23:59:59Z")
  })

  test("states the sides a period has, and its time zone", () => {
    expect(
      shownPeriod({ from: Date.UTC(2026, 2, 1), to: Date.UTC(2026, 2, 2, 0, 0, 0, 500), timezone: TOKYO }),
    ).toStrictEqual({
      from: "2026-03-01T00:00:00Z",
      to: "2026-03-02T00:00:00Z",
      timezone: TOKYO,
    })
    expect(shownPeriod({ to: 0, timezone: UTC })).toStrictEqual({ to: "1970-01-01T00:00:00Z", timezone: UTC })
    expect(shownPeriod({ timezone: UTC })).toStrictEqual({ timezone: UTC })
  })
})

describe("dayOf and startOfDay", () => {
  test("cut a day in the zone, not in UTC", () => {
    expect(dayOf(at("2026-03-01T14:59:59Z"), TOKYO)).toBe("2026-03-01")
    expect(dayOf(at("2026-03-01T15:00:00Z"), TOKYO)).toBe("2026-03-02")
    expect(dayOf(at("2026-03-01T04:59:59Z"), NEW_YORK)).toBe("2026-02-28")
    expect(dayOf(at("2026-03-01T05:00:00Z"), NEW_YORK)).toBe("2026-03-01")
  })

  test.each([
    [UTC, ["2025-12-31", "2026-01-01", "2026-03-01"]],
    [TOKYO, ["2026-02-28", "2026-03-01", "2026-12-31"]],
    [NEW_YORK, ["2026-03-07", "2026-03-08", "2026-03-09", "2026-10-31", "2026-11-01", "2026-11-02"]],
    [SAO_PAULO, ["2018-11-03", "2018-11-04", "2018-11-05"]],
  ])("round trip in %s", (timezone, days) => {
    for (const day of days) {
      const start = startOfDay(day, timezone)
      expect(dayOf(start, timezone)).toBe(day)
      const before = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
      expect(dayOf(start - 1, timezone)).toBe(before)
    }
  })

  test("starts a day whose midnight is skipped at the first instant that falls on it", () => {
    expect(isoOf(startOfDay("2018-11-04", SAO_PAULO))).toBe("2018-11-04T03:00:00Z")
    expect(isoOf(startOfDay("2018-11-05", SAO_PAULO))).toBe("2018-11-05T02:00:00Z")
    expect(read({ from: "2018-11-04", timezone: SAO_PAULO }).from).toBe("2018-11-04T03:00:00Z")
  })
})

describe("a wall-clock time at a change of the clocks", () => {
  test("is the earlier instant when the hour is repeated", () => {
    expect(read({ from: "2026-11-01T01:30", timezone: NEW_YORK }).from).toBe("2026-11-01T05:30:00Z")
    expect(read({ from: "2026-11-01T01:00", timezone: NEW_YORK }).from).toBe("2026-11-01T05:00:00Z")
    expect(read({ from: "2026-11-01T02:00", timezone: NEW_YORK }).from).toBe("2026-11-01T07:00:00Z")
  })

  test("is the same amount after the skipped hour began when the hour is skipped", () => {
    expect(read({ from: "2026-03-08T02:30", timezone: NEW_YORK }).from).toBe("2026-03-08T07:30:00Z")
    expect(read({ from: "2026-03-08T02:00", timezone: NEW_YORK }).from).toBe("2026-03-08T07:00:00Z")
    expect(read({ from: "2026-03-08T01:59:59", timezone: NEW_YORK }).from).toBe("2026-03-08T06:59:59Z")
    expect(read({ from: "2026-03-08T03:00", timezone: NEW_YORK }).from).toBe("2026-03-08T07:00:00Z")
  })
})
