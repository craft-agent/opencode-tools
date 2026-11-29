import { z } from "zod"
import type { JsonValue } from "../errors"
import { MAX_ROLES, isRoleName, parseModel } from "../role"
import { MAX_MODEL_TEXT } from "../service/schemas"

/** The key of the package's own entry in a session's metadata. */
export const BINDING_KEY = "opencode-tools"
/** The version of the binding's shape, which a binding of another version is not read as. */
export const BINDING_VERSION = 1
/** How long a start's mark counts. */
export const STARTING_MS = 60_000

/** A start's mark on its session while it sets it up: when, and a token of that call. */
export type Starting = { at: number; token: string }

/** What binds a session to its caller, its role and the worktree's repository and branch. */
export type Binding = {
  v: 1
  caller: string
  role: string
  /** The real path of the repository's common directory. */
  repository: string
  /** The branch the run is bound to; null on a detached HEAD. */
  branch: string | null
  starting?: Starting
  /** The idle time the session had when the tools last moved it; while the session's idle time is still that one, a read looks past the move. */
  moved?: number
  /** The model a caller named for a role, by role name, each written `<provider>/<model>` with `#<variant>` when it has one. */
  choices?: Readonly<Record<string, string>>
  /** The model the tools last set on the session, written the same way: a session on another one was moved by something else. */
  model?: string
}

const text = z.string().min(1)

/** `choices` and `model` are read apart from the rest, so that a malformed one never costs the session its binding. */
const bindingSchema = z.object({
  v: z.literal(BINDING_VERSION),
  caller: text,
  role: text,
  repository: text,
  branch: z.string().nullable(),
  starting: z.object({ at: z.number().finite(), token: text }).optional(),
  moved: z.number().finite().optional(),
  choices: z.unknown().optional(),
  model: z.unknown().optional(),
})

/** The model a stored value names, as written; undefined when it is not a model of a size a start could have written. */
function modelOf(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > MAX_MODEL_TEXT) return undefined
  return parseModel(value) === undefined ? undefined : value
}

/** The choices a stored value holds that a start could have written: at most `MAX_ROLES`, none when no entry is left. */
function choicesOf(value: unknown): Record<string, string> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  const entries: [string, string][] = []
  for (const [name, written] of Object.entries(value)) {
    const model = modelOf(written)
    if (isRoleName(name) && model !== undefined) entries.push([name, model])
  }
  return entries.length === 0 ? undefined : Object.fromEntries(entries.slice(0, MAX_ROLES))
}

/** The binding in a session's metadata: undefined when there is none, or what is there is not a binding of this version (another shape, another `v`). Never throws. */
export function bindingOf(metadata: unknown): Binding | undefined {
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) return undefined
  const parsed = bindingSchema.safeParse((metadata as Record<string, unknown>)[BINDING_KEY])
  if (!parsed.success) return undefined
  const { choices, model, ...rest } = parsed.data
  const kept = choicesOf(choices)
  const last = modelOf(model)
  return { ...rest, ...(kept !== undefined && { choices: kept }), ...(last !== undefined && { model: last }) }
}

/** The model a caller named for `role` on the session, as written; undefined when there is none. */
export function choiceOf(binding: Binding | undefined, role: string): string | undefined {
  const choices = binding?.choices
  return choices !== undefined && Object.hasOwn(choices, role) ? choices[role] : undefined
}

/** The binding as stored: `starting`, `moved`, `choices` and `model` only when it has them. */
function stored(binding: Binding): Record<string, JsonValue> {
  const { starting, moved, choices, model, ...rest } = binding
  return {
    ...rest,
    ...(starting !== undefined && { starting: { ...starting } }),
    ...(moved !== undefined && { moved }),
    ...(choices !== undefined && Object.keys(choices).length > 0 && { choices: { ...choices } }),
    ...(model !== undefined && { model }),
  }
}

function sameChoices(a: Binding["choices"], b: Binding["choices"]): boolean {
  const left = Object.entries(a ?? {})
  const right = b ?? {}
  return left.length === Object.keys(right).length && left.every(([name, model]) => right[name] === model)
}

/** A session's metadata with the binding set and every other key kept: the service replaces metadata as a whole. */
export function withBinding(
  metadata: Readonly<Record<string, JsonValue>> | undefined,
  binding: Binding,
): Record<string, JsonValue> {
  return { ...metadata, [BINDING_KEY]: stored(binding) }
}

/** Whether two bindings are the same in every field, the mark included. */
export function sameBinding(a: Binding | undefined, b: Binding | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return (
    a.v === b.v &&
    a.caller === b.caller &&
    a.role === b.role &&
    a.repository === b.repository &&
    a.branch === b.branch &&
    a.starting?.at === b.starting?.at &&
    a.starting?.token === b.starting?.token &&
    a.moved === b.moved &&
    a.model === b.model &&
    sameChoices(a.choices, b.choices)
  )
}

/** The binding with `moved` set to `idle`, the idle time a session has just after a move; without `moved` when `idle` is undefined. */
export function withMoved(binding: Binding, idle: number | undefined): Binding {
  const { moved: _moved, ...rest } = binding
  return idle === undefined ? rest : { ...rest, moved: idle }
}

/** A binding without its mark. */
export function unmarked(binding: Binding): Binding {
  const { starting: _starting, ...rest } = binding
  return rest
}

/** A binding that names no model the tools set: the next start sets what it resolves. */
export function withoutModel(binding: Binding): Binding {
  const { model: _model, ...rest } = binding
  return rest
}

/** Whether a session is being set up at `now`: marked less than STARTING_MS ago (and not in the future by more than that), and not busy since the mark. */
export function isStarting(binding: Binding | undefined, time: { busy?: number }, now: number): boolean {
  const mark = binding?.starting
  if (mark === undefined) return false
  if (Math.abs(now - mark.at) >= STARTING_MS) return false
  return time.busy === undefined || time.busy < mark.at
}
