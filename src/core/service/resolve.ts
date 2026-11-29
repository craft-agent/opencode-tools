import { VARIANT_DEFAULT, modelText, parseModel, type Role } from "../role"
import { shown } from "../text"
import { callerKeysOf, isCallersModel } from "./callers"
import { cleaned } from "./errors"
import type { AgentEntry, ModelEntry, ModelId } from "./reply"
import { MAX_VARIANTS, type FindingCode } from "./schemas"

/** A model with the variant a run starts with, when it has one. */
export type ModelRef = ModelId & { variant?: string }
/** One thing wrong with a role's agent or model. */
export type RoleFinding = { code: FindingCode; message: string }
/** Where a start's model comes from. */
export type ModelSource = "named" | "choice" | "role" | "agent" | "default"
/** What a role is resolved against. */
export type ResolveInput = {
  name: string
  role: Role
  agents: readonly AgentEntry[]
  models: readonly ModelEntry[]
  /** The service's default model, when it has one. */
  fallback: ModelId | undefined
  /** The model a caller names for this start. */
  named?: ModelRef
  /** The role's choice on the session, when it holds one. */
  choice?: ModelRef
  /** The `allowed_providers` setting. */
  allowedProviders: readonly string[]
  /** The `caller_models` setting. */
  callerModels: readonly string[]
}
/** A role as a loaded directory resolves it. */
export type ResolvedRole = {
  /** The role's agent, when the directory has it. */
  agent?: AgentEntry
  /** The model a run under the role starts with; absent when none resolves. */
  model?: ModelRef
  /** Where `model` comes from; present whenever `model` is. */
  source?: ModelSource
  /** The choice, when it no longer passed and was left aside. */
  dropped?: ModelRef
  /** What is wrong with the agent or the model; empty when a run can start. */
  findings: RoleFinding[]
}

type Resolution = { model?: ModelRef; source?: ModelSource; dropped?: ModelRef; findings: RoleFinding[] }
type Candidate = { ref: ModelRef; source: ModelSource }

/** The modes in which an agent can hold a run; `all` can run as a primary agent, and any other mode, `subagent` or one a later service adds, cannot. */
const RUNNING_MODES = ["primary", "all"]

/** Whose model each source is, for a message. */
const WHOSE: Readonly<Record<ModelSource, (name: string) => string>> = {
  named: () => "The named",
  choice: (name) => `Role ${name}'s chosen`,
  role: (name) => `Role ${name}'s`,
  agent: (name) => `Role ${name}'s agent's own`,
  default: () => "The service's default",
}

/** The model a text names, written `<provider>/<model>` with an optional `#<variant>`; `undefined` when it is not written so. */
export function modelRefOf(text: string): ModelRef | undefined {
  const parsed = parseModel(text)
  return parsed === undefined
    ? undefined
    : { providerID: parsed.providerID, id: parsed.modelID, variant: parsed.variant }
}

function refusal(code: FindingCode, message: string): Resolution {
  return { findings: [{ code, message }] }
}

function sameModel(a: ModelId, b: ModelId | undefined): boolean {
  return b !== undefined && a.providerID === b.providerID && a.id === b.id
}

/** A finding for a variant the model does not have; the variant `default`, which means none, is always there. */
function variantFindings(ref: ModelRef, model: ModelEntry): RoleFinding[] {
  const { variant } = ref
  if (variant === undefined || variant === VARIANT_DEFAULT) return []
  const ids = model.variants.map((candidate) => candidate.id)
  if (ids.includes(variant)) return []
  const has = ids.length === 0 ? "none" : cleaned(ids.slice(0, MAX_VARIANTS).join(", "))
  return [
    {
      code: "variant_unavailable",
      message: `Model ${cleaned(modelText({ ...ref, variant: undefined }))} has no variant ${cleaned(variant)}; it has: ${has}.`,
    },
  ]
}

/** A finding for a named model whose provider a caller may not name a model of, unless the role's own model or alternate is that model. */
function providerFindings(input: ResolveInput, named: ModelRef): RoleFinding[] {
  const { role, allowedProviders } = input
  if (allowedProviders.includes(named.providerID)) return []
  const own = [role.model, role.alternate].map((text) => (text === undefined ? undefined : modelRefOf(text)))
  if (own.some((ref) => sameModel(named, ref))) return []
  const list = allowedProviders.length === 0 ? "none" : allowedProviders.map((provider) => cleaned(provider)).join(", ")
  return [
    {
      code: "provider_not_allowed",
      message: `Model ${cleaned(modelText({ ...named, variant: undefined }))} is from a provider a caller cannot name a model of here: the allowed_providers setting holds ${list}. Method models without a provider lists what can be named.`,
    },
  ]
}

/** The model a run starts with and where it comes from: the first of the named model, the role's, the agent's when the service lists it, and the service's default. */
function candidateOf(input: ResolveInput, agent: AgentEntry | undefined): Candidate | undefined {
  const { named, role, models, fallback } = input
  if (named !== undefined) return { ref: named, source: "named" }
  const own = role.model === undefined ? undefined : modelRefOf(role.model)
  if (own !== undefined) return { ref: own, source: "role" }
  const agentModel = agent?.model ?? undefined
  if (agentModel !== undefined && models.some((model) => sameModel(agentModel, model))) {
    return { ref: agentModel, source: "agent" }
  }
  return fallback ? { ref: fallback, source: "default" } : undefined
}

/** Whether the service lists the model, it can call tools, and its variant is the model's: a model a session can be on. */
export function usableModel(models: readonly ModelEntry[], ref: ModelRef): boolean {
  const entry = models.find((model) => sameModel(ref, model))
  return entry !== undefined && entry.capabilities.tools && variantFindings(ref, entry).length === 0
}

/** Whether a run under the role is refused on the model: the caller answers with it, and the role does not allow it. */
export function refusedAsCallers(input: Pick<ResolveInput, "role" | "models" | "callerModels">, ref: ModelId): boolean {
  const { role, models, callerModels } = input
  if (role.allowsCallerModel === true || callerModels.length === 0) return false
  return isCallersModel(ref, models, callerKeysOf(callerModels, models))
}

/** The candidate, which passed every other check, as a resolution: refused when it is a model the caller answers with, and the role does not allow it. */
function checkedCaller(input: ResolveInput, candidate: Candidate): Resolution {
  const { name } = input
  const { ref, source } = candidate
  if (!refusedAsCallers(input, ref)) return { model: ref, source, findings: [] }
  return refusal(
    "callers_model",
    `${WHOSE[source](name)} model ${cleaned(modelText({ ...ref, variant: undefined }))} is a model the caller of this run answers with, so the caller would check its own work; name another model with the model argument, or the role needs caller_model: allow.`,
  )
}

/** The candidate checked: a model a caller names or chose must be one it may name; any must be one the service lists, where that can be told, and must be able to call tools. */
function checkedModel(input: ResolveInput, candidate: Candidate): Resolution {
  const { name, models } = input
  const { ref, source } = candidate
  if (source === "named" || source === "choice") {
    const refused = providerFindings(input, ref)
    if (refused.length > 0) return { findings: refused }
  }
  const entry = models.find((model) => sameModel(ref, model))
  const written = cleaned(modelText({ ...ref, variant: undefined }))
  if (entry === undefined) {
    if (source === "named" || source === "choice" || source === "role") {
      const subject = source === "role" ? `Role ${name}'s model ${written}` : `Model ${written}`
      return refusal(
        "model_unavailable",
        `${subject} is not a model the service can use here; method models lists a provider's.`,
      )
    }
    return checkedCaller(input, candidate)
  }
  if (!entry.capabilities.tools) {
    return refusal("model_no_tools", `${WHOSE[source](name)} model ${written} cannot call tools, which a run needs.`)
  }
  const variantRefused = source === "default" ? [] : variantFindings(ref, entry)
  if (variantRefused.length > 0) return { model: ref, source, findings: variantRefused }
  return checkedCaller(input, candidate)
}

/**
 * The model a run under the role starts with, as the service resolves it: the
 * model a caller names, which must be one it may name; else the role's choice,
 * checked as a named model is, and left aside when it no longer passes; else
 * the role's own; else the agent's, when the service lists it; else the
 * service's default. The model found must be one the service lists, where
 * that can be told, and must be able to call tools.
 */
function resolveModel(input: ResolveInput, agent: AgentEntry | undefined): Resolution {
  const { name, named, choice } = input
  let dropped: ModelRef | undefined
  if (named === undefined && choice !== undefined) {
    const chosen = checkedModel(input, { ref: choice, source: "choice" })
    if (chosen.findings.length === 0) return chosen
    dropped = choice
  }
  const candidate = candidateOf(input, agent)
  const resolution =
    candidate === undefined
      ? refusal(
          "no_model",
          `Role ${name} names no model, its agent has none the service can use, and the service has no default model.`,
        )
      : checkedModel(input, candidate)
  return dropped === undefined ? resolution : { ...resolution, dropped }
}

/** Resolves a role against what a loaded directory offers, as the service will: pure. */
export function resolveRole(input: ResolveInput): ResolvedRole {
  const { name, role, agents } = input
  const findings: RoleFinding[] = []
  const agent = agents.find((candidate) => candidate.id === role.agent)
  const whose = `Role ${name}'s agent ${shown(role.agent)}`
  if (agent === undefined) {
    findings.push({
      code: "agent_missing",
      message: `${whose} is not an agent of this directory; method agents lists them.`,
    })
  } else {
    if (!RUNNING_MODES.includes(agent.mode)) {
      findings.push({
        code: "agent_not_primary",
        message: `${whose} is not a primary agent (its mode is ${shown(agent.mode)}); a run needs one.`,
      })
    }
    if (agent.hidden) {
      findings.push({ code: "agent_hidden", message: `${whose} is hidden: OpenCode keeps it for its own use.` })
    }
  }
  const resolution = resolveModel(input, agent)
  findings.push(...resolution.findings)
  return { agent, model: resolution.model, source: resolution.source, dropped: resolution.dropped, findings }
}
