/**
 * What the fake service (see `testing.ts`) does with a session's model, as a
 * real OpenCode 2.4.2 service was seen to: any model is accepted when it is set
 * and a change of it leaves a message, but a turn runs only on a model the
 * service lists. Typed by the client's own types; uses no test runner's API.
 */
import type {
  ModelInfo,
  SessionCreateInput,
  SessionInfo,
  SessionMessageModelSelected,
  SessionStructuredError,
} from "@opencode/client"
import { VARIANT_DEFAULT } from "../role"
import { endTurn, nextMessageId } from "./testing.lifecycle"
import type { FakeSession, FakeSessionState } from "./testing.sessions"

/** The provider of the models the fake lists unless a test names another. */
const DEFAULT_PROVIDER = "acme"
/** The error type of a turn that has no model to run on. */
const NO_ROUTE = "provider.no-route"

/** A model as a session reads it back. */
type SessionModel = NonNullable<SessionInfo["model"]>

/** A model as a request names it: the variant may be missing. */
export type ModelInput = NonNullable<SessionCreateInput["model"]>

/** What `fakeModel` lets a test change of the model it makes. */
export type FakeModelOptions = {
  providerID?: string
  /** The ids of the variants the model lists. Default none. */
  variants?: string[]
  /** Whether the model can call tools. Default true. */
  tools?: boolean
  /** The model it is, when `id` is another name of it, as a speed tier is. Default `id`. */
  modelID?: string
  /** Default true. */
  enabled?: boolean
}

/** A model the fake service lists: `id` under provider `acme`, unless the options say otherwise. */
export function fakeModel(id: string, options: FakeModelOptions = {}): ModelInfo {
  const { providerID = DEFAULT_PROVIDER, variants = [], tools = true, modelID = id, enabled = true } = options
  return {
    id,
    modelID,
    providerID,
    name: `Acme ${id}`,
    capabilities: { tools, input: ["text"], output: ["text"] },
    variants: variants.map((variant) => ({ id: variant })),
    time: { released: 0 },
    cost: [],
    status: "active",
    enabled,
    limit: { context: 100_000, output: 8_000 },
  }
}

/** The models a new fake service lists: `model-1` with no variants and `model-2` with `low` and `high`. */
export function defaultModels(): ModelInfo[] {
  return [fakeModel("model-1"), fakeModel("model-2", { variants: ["low", "high"] })]
}

/** The model as a session holds it: a missing variant is `default`. */
export function modelOf(model: ModelInput): SessionModel {
  return { id: model.id, providerID: model.providerID, variant: model.variant ?? VARIANT_DEFAULT }
}

/** The error a turn on `model` ends with when the service does not list the model, or the model not the variant; `undefined` when it can run, or the session has no model to check. */
export function routeError(
  models: readonly ModelInfo[],
  model: SessionInfo["model"],
): SessionStructuredError | undefined {
  if (model === undefined) return undefined
  const name = `${model.providerID}/${model.id}`
  const listed = models.find((candidate) => candidate.providerID === model.providerID && candidate.id === model.id)
  if (listed === undefined) return { type: NO_ROUTE, message: `Model unavailable: ${name}` }
  const variant = model.variant ?? VARIANT_DEFAULT
  if (variant === VARIANT_DEFAULT || listed.variants.some((candidate) => candidate.id === variant)) return undefined
  return { type: NO_ROUTE, message: `Variant unavailable for ${name}: ${variant}` }
}

/** Whether two models are the same one: the same provider and id, and the same variant, a missing one being `default`. */
export function sameModel(a: SessionModel, b: SessionModel): boolean {
  return (
    a.providerID === b.providerID && a.id === b.id && (a.variant ?? VARIANT_DEFAULT) === (b.variant ?? VARIANT_DEFAULT)
  )
}

/** What the model route does at `now`: nothing when the session is on `model` already, else the session moves to it and a `model-switched` message, with the model it left when it had one, says so. Nothing is checked. */
export function switchModel(session: FakeSession, model: ModelInput, now: number): void {
  const next = modelOf(model)
  const previous = session.model
  if (previous !== undefined && sameModel(previous, next)) return
  const message: SessionMessageModelSelected = {
    id: nextMessageId(session),
    time: { created: now },
    type: "model-switched",
    model: next,
    ...(previous !== undefined && { previous: { ...previous } }),
  }
  session.messages.push(message)
  session.model = next
  session.time.updated = now
}

/** Ends the turn that just started as `failed` when the service lists no route for the session's model, and returns whether it did. Call it after the messages of the start are written. */
export function failUnrouted(state: FakeSessionState, session: FakeSession, now: number): boolean {
  const error = routeError(state.models, session.model)
  if (error === undefined) return false
  endTurn(state, session, now, "failed", error)
  return true
}
