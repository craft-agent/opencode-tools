import { ToolError } from "../errors"
import type { ToolOptions } from "../tool"
import { MAX_ID } from "./schemas"

/** The most provider ids the `allowed_providers` setting may hold. */
export const MAX_ALLOWED_PROVIDERS = 50
/** The name of the `allowed_providers` setting. */
const ALLOWED_PROVIDERS_OPTION = "allowed_providers"

const CONTROL_CHARACTER = /\p{Cc}/u

function invalid(message: string): ToolError {
  return new ToolError("invalid_argument", message)
}

function isProviderId(value: string): boolean {
  return value !== "" && value.length <= MAX_ID && !CONTROL_CHARACTER.test(value)
}

/** The `allowed_providers` setting: at most `MAX_ALLOWED_PROVIDERS` provider ids, trimmed and without duplicates. Unset gives none. */
export function allowedProvidersOf(options: ToolOptions | undefined): readonly string[] {
  const configured: unknown = options?.[ALLOWED_PROVIDERS_OPTION]
  if (configured === undefined) return []
  if (!Array.isArray(configured) || !configured.every((item) => typeof item === "string")) {
    throw invalid(`Setting "${ALLOWED_PROVIDERS_OPTION}" must be a list of provider ids.`)
  }
  if (configured.length > MAX_ALLOWED_PROVIDERS) {
    throw invalid(
      `Setting "${ALLOWED_PROVIDERS_OPTION}" has ${configured.length} provider ids; at most ${MAX_ALLOWED_PROVIDERS} are allowed.`,
    )
  }
  const providers = configured.map((item: string, position) => {
    const provider = item.trim()
    if (!isProviderId(provider)) {
      throw invalid(
        `Setting "${ALLOWED_PROVIDERS_OPTION}", entry ${position + 1}, must be non-empty text without control characters, at most ${MAX_ID} characters.`,
      )
    }
    return provider
  })
  return [...new Set(providers)]
}
