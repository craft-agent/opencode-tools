import { describe, expect, test } from "bun:test"
import { ToolError } from "../errors"
import { MAX_ALLOWED_PROVIDERS, allowedProvidersOf } from "./options"
import { MAX_ID } from "./schemas"

function invalidWith(run: () => unknown, message: string): void {
  let error: unknown
  try {
    run()
  } catch (caught) {
    error = caught
  }
  expect(error).toBeInstanceOf(ToolError)
  expect((error as ToolError).code).toBe("invalid_argument")
  expect((error as ToolError).message).toBe(message)
}

describe("allowedProvidersOf", () => {
  test("unset gives none", () => {
    expect(allowedProvidersOf(undefined)).toEqual([])
    expect(allowedProvidersOf({})).toEqual([])
  })

  test("a list is returned trimmed, in order, without duplicates", () => {
    expect(allowedProvidersOf({ allowed_providers: ["  acme  ", "globex", "acme"] })).toEqual(["acme", "globex"])
  })

  test("accepts the most ids and the longest id", () => {
    const full = Array.from({ length: MAX_ALLOWED_PROVIDERS }, (_, index) => `provider-${index}`)
    expect(allowedProvidersOf({ allowed_providers: full })).toHaveLength(MAX_ALLOWED_PROVIDERS)
    const long = "a".repeat(MAX_ID)
    expect(allowedProvidersOf({ allowed_providers: [long] })).toEqual([long])
  })

  test.each([["text"], [3], [["acme", 1]], [{ a: 1 }]])("refuses %p, which is not a list of text", (value) => {
    invalidWith(
      () => allowedProvidersOf({ allowed_providers: value } as never),
      `Setting "allowed_providers" must be a list of provider ids.`,
    )
  })

  test("refuses more ids than the limit", () => {
    const ids = Array.from({ length: MAX_ALLOWED_PROVIDERS + 1 }, (_, index) => `provider-${index}`)
    invalidWith(
      () => allowedProvidersOf({ allowed_providers: ids }),
      `Setting "allowed_providers" has 51 provider ids; at most 50 are allowed.`,
    )
  })

  test.each([
    ["an empty id", ""],
    ["a blank id", "   "],
    ["an id that is too long", "a".repeat(MAX_ID + 1)],
    ["an id with a control character", "a\nb"],
  ])("refuses %s, naming its position", (_name, bad) => {
    invalidWith(
      () => allowedProvidersOf({ allowed_providers: ["acme", bad] }),
      `Setting "allowed_providers", entry 2, must be non-empty text without control characters, at most ${MAX_ID} characters.`,
    )
  })
})
