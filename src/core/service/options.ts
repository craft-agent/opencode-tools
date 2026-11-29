import { ToolError } from "../errors"
import type { ToolOptions } from "../tool"
import { MAX_ID } from "./schemas"

/** The most provider ids the `allowed_providers` setting may hold. */
export const MAX_ALLOWED_PROVIDERS = 50
/** The name of the `allowed_providers` setting. */
const ALLOWED_PROVIDERS_OPTION = "allowed_providers"
/** The most model names the `caller_models` setting may hold. */
export const MAX_CALLER_MODELS = 20
/** The name of the `caller_models` setting. */
const CALLER_MODELS_OPTION = "caller_models"

const CONTROL_CHARACTER = /\p{Cc}/u

function invalid(message: string): ToolError {
  return new ToolError("invalid_argument", message)
}

function isName(value: string): boolean {
  return value !== "" && value.length <= MAX_ID && !CONTROL_CHARACTER.test(value)
}

/** A setting that is a list of names: what its entries are called, and how many it may hold. */
type NameList = { option: string; noun: string; max: number }

function namesOf(options: ToolOptions | undefined, list: NameList): readonly string[] {
  const { option, noun, max } = list
  const configured: unknown = options?.[option]
  if (configured === undefined) return []
  if (!Array.isArray(configured) || !configured.every((item) => typeof item === "string")) {
    throw invalid(`Setting "${option}" must be a list of ${noun}s.`)
  }
  if (configured.length > max) {
    throw invalid(`Setting "${option}" has ${configured.length} ${noun}s; at most ${max} are allowed.`)
  }
  const names = configured.map((item: string, position) => {
    const name = item.trim()
    if (!isName(name)) {
      throw invalid(
        `Setting "${option}", entry ${position + 1}, must be non-empty text without control characters, at most ${MAX_ID} characters.`,
      )
    }
    return name
  })
  return [...new Set(names)]
}

/** The `allowed_providers` setting: at most `MAX_ALLOWED_PROVIDERS` provider ids, trimmed and without duplicates. Unset gives none. */
export function allowedProvidersOf(options: ToolOptions | undefined): readonly string[] {
  return namesOf(options, { option: ALLOWED_PROVIDERS_OPTION, noun: "provider id", max: MAX_ALLOWED_PROVIDERS })
}

/** The `caller_models` setting: at most `MAX_CALLER_MODELS` model names, trimmed and without duplicates. Unset gives none. */
export function callerModelsOf(options: ToolOptions | undefined): readonly string[] {
  return namesOf(options, { option: CALLER_MODELS_OPTION, noun: "model name", max: MAX_CALLER_MODELS })
}
