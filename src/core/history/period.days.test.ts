import { describe, expect, test } from "bun:test"
import { addDays, daysBetween, isoOf, partOfDay } from "./period"

const NEW_YORK = "America/New_York"
/** A zone that skipped 2011-12-30 altogether, when it moved to the other side of the date line. */
const APIA = "Pacific/Apia"

const at = (iso: string) => Date.parse(iso)

/** The part of `day` in the period, as ISO times. */
function part(day: string, from: string, to: string, timezone: string) {
  const found = partOfDay(day, { from: at(from), to: at(to), timezone })
  return found === undefined ? undefined : { from: isoOf(found.from), to: isoOf(found.to) }
}

describe("addDays", () => {
  test("steps on the calendar over a month, a year and a leap day, forwards and back", () => {
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01")
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01")
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29")
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28")
    expect(addDays("2026-03-08", 0)).toBe("2026-03-08")
    expect(addDays("2026-03-01", 366)).toBe("2027-03-02")
  })
})

describe("daysBetween", () => {
  test("counts the days from the first through the last, so one day is 1", () => {
    expect(daysBetween("2026-03-01", "2026-03-01")).toBe(1)
    expect(daysBetween("2026-03-01", "2026-03-07")).toBe(7)
    expect(daysBetween("2026-02-27", "2026-03-02")).toBe(4)
    expect(daysBetween("2026-01-01", "2026-12-31")).toBe(365)
  })

  test("agrees with addDays, whatever the days are", () => {
    for (const count of [0, 1, 30, 400]) expect(daysBetween("2026-03-01", addDays("2026-03-01", count))).toBe(count + 1)
  })
})

describe("partOfDay", () => {
  test("is the whole day when the period holds it", () => {
    expect(part("2026-03-02", "2026-03-01T00:00:00Z", "2026-03-04T00:00:00Z", "UTC")).toEqual({
      from: "2026-03-02T00:00:00Z",
      to: "2026-03-03T00:00:00Z",
    })
  })

  test("is cut at the period's start on the first day and at its end on the last, which a period inside one day cuts at both", () => {
    expect(part("2026-03-01", "2026-03-01T06:30:00Z", "2026-03-04T00:00:00Z", "UTC")).toEqual({
      from: "2026-03-01T06:30:00Z",
      to: "2026-03-02T00:00:00Z",
    })
    expect(part("2026-03-03", "2026-03-01T00:00:00Z", "2026-03-03T18:00:00Z", "UTC")).toEqual({
      from: "2026-03-03T00:00:00Z",
      to: "2026-03-03T18:00:00Z",
    })
    expect(part("2026-03-01", "2026-03-01T06:00:00Z", "2026-03-01T18:00:00Z", "UTC")).toEqual({
      from: "2026-03-01T06:00:00Z",
      to: "2026-03-01T18:00:00Z",
    })
  })

  test("is cut where the day starts in a time zone ahead of UTC", () => {
    expect(part("2026-03-02", "2026-03-01T00:00:00Z", "2026-03-04T00:00:00Z", "Asia/Tokyo")).toEqual({
      from: "2026-03-01T15:00:00Z",
      to: "2026-03-02T15:00:00Z",
    })
  })

  test("is 23 hours on the day the clocks go forward and 25 hours on the day they go back", () => {
    expect(part("2026-03-08", "2026-03-01T00:00:00Z", "2026-03-20T00:00:00Z", NEW_YORK)).toEqual({
      from: "2026-03-08T05:00:00Z",
      to: "2026-03-09T04:00:00Z",
    })
    expect(part("2026-11-01", "2026-10-01T00:00:00Z", "2026-12-01T00:00:00Z", NEW_YORK)).toEqual({
      from: "2026-11-01T04:00:00Z",
      to: "2026-11-02T05:00:00Z",
    })
  })

  test("is nothing for a day the clocks skipped altogether, and for a day the period does not reach", () => {
    expect(part("2011-12-30", "2011-12-01T00:00:00Z", "2012-01-10T00:00:00Z", APIA)).toBeUndefined()
    expect(part("2011-12-31", "2011-12-01T00:00:00Z", "2012-01-10T00:00:00Z", APIA)).toEqual({
      from: "2011-12-30T10:00:00Z",
      to: "2011-12-31T10:00:00Z",
    })
    expect(part("2026-03-05", "2026-03-01T00:00:00Z", "2026-03-04T00:00:00Z", "UTC")).toBeUndefined()
    expect(part("2026-03-04", "2026-03-01T00:00:00Z", "2026-03-04T00:00:00Z", "UTC")).toBeUndefined()
  })
})
