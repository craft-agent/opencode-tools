import { modelText, rolesOf } from "../role"
import { modelRefOf } from "../service/resolve"
import type { SessionEntry } from "../service/reply"
import { MAX_MODEL_TEXT } from "../service/schemas"
import type { ToolOptions } from "../tool"
import type { Binding } from "./binding"
import { isLimit, type RunRetry } from "./read.retry"
import type { RunReadOutput } from "./read.schemas"
import { lineOf } from "./read.text"
import type { RunState } from "./state"

/** What a read knows of a run that tells whether it met a limit of its provider. */
export type LimitFacts = {
  state: RunState
  /** The error the newest turn ended with. */
  endError?: { type: string }
  /** The retry the result shows. */
  retry?: RunRetry
  binding: Binding
  /** The session's model now. */
  model?: SessionEntry["model"]
  options: ToolOptions | undefined
}

/** Whether the run's turn failed for a limit, or its own session keeps retrying for one: a subagent's limit is not the run's. */
function metLimit(facts: LimitFacts): boolean {
  const { state, endError, retry } = facts
  if (state === "failed") return endError !== undefined && isLimit(endError)
  return state === "running" && retry?.own === true && isLimit(retry.error)
}

/** The alternate of the role the run is bound to, as the settings have it now, unless the session is on it already or it is too long to be given as it is, a cut name being no model; a role that is no longer configured has none. */
function alternateOf(facts: LimitFacts): string | undefined {
  const { binding, model, options } = facts
  const alternate = rolesOf(options)[binding.role]?.alternate
  if (alternate === undefined) return undefined
  const ref = modelRefOf(alternate)
  if (ref === undefined || alternate.length > MAX_MODEL_TEXT) return undefined
  const same = model !== undefined && modelText(model) === modelText(ref)
  return same ? undefined : lineOf(alternate, MAX_MODEL_TEXT)
}

/** `limit` when the run met a limit, and then `alternate` when its role has one the session is not on. */
export function limitFields(facts: LimitFacts): Pick<RunReadOutput, "limit" | "alternate"> {
  if (!metLimit(facts)) return {}
  const alternate = alternateOf(facts)
  return { limit: true, ...(alternate !== undefined && { alternate }) }
}
