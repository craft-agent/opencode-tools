import { ToolError } from "../errors"
import { modelText, rolesOf, type Role } from "../role"
import type { ServiceConnection } from "../service/connect"
import { agentsOf, defaultModelOf, modelsOf, type ModelEntry } from "../service/reply"
import { cleaned } from "../service/errors"
import type { FindingCode } from "../service/schemas"
import {
  modelRefOf,
  refusedAsCallers,
  resolveRole,
  usableModel,
  type ModelRef,
  type ModelSource,
  type ResolveInput,
} from "../service/resolve"
import type { ToolContext } from "../tool"
import { choiceOf, type Binding } from "./binding"
import type { ModelFrom } from "./start.schemas"

/** What a start knows of the session it continues, or of the one it copies. */
export type HeldSession = {
  /** The session's model now. */
  model?: ModelRef
  /** The session's binding. */
  binding?: Binding
}

/** What a start resolves its role against. */
export type StartRoleInput = {
  name: string
  role: Role
  /** The model this call names. */
  named?: ModelRef
  /** The `allowed_providers` setting. */
  allowedProviders: readonly string[]
  /** The `caller_models` setting. */
  callerModels: readonly string[]
  /** The session that is continued, or the one that is copied. */
  held?: HeldSession
}

/** The agent and the model a start sets, and what the binding says of them. */
export type ResolvedStart = {
  agent: string
  /** The model the session is set to for this turn. */
  model: ModelRef
  /** The model the tools stand for, as the binding names it: what was resolved, also where the session keeps another it was moved to. */
  bound: string
  from: ModelFrom
  /** The role's choice that no longer passed and was left aside, as written. */
  dropped?: string
  /** The call named the model the role runs on without a choice, so the role's choice is taken away. */
  unchosen?: true
}

/**
 * The model the session keeps, when something else moved it away from the one
 * the tools last set, this start would set that very one again, and the
 * service still lists the model it is on, with tools. A model a call names is
 * always set.
 */
function keptModel(
  held: HeldSession | undefined,
  resolved: ModelRef,
  source: ModelSource,
  models: readonly ModelEntry[],
): ModelRef | undefined {
  const last = held?.binding?.model
  const current = held?.model
  if (source === "named" || last === undefined || current === undefined) return undefined
  const moved = modelText(current) !== last && modelText(resolved) === last
  return moved && usableModel(models, current) ? current : undefined
}

/**
 * Resolves the role as `opencode_service_read` method `ready` does, before a
 * session exists: the model named, else the role's choice on the session, else
 * the role's own, the agent's and the service's default. Any finding is
 * `invalid_argument` carrying the findings' messages and their codes. A
 * session that something else moved to another model keeps it where this start
 * would set the model the tools set before.
 */
export async function resolveStartRole(
  service: ServiceConnection,
  directory: string,
  input: StartRoleInput,
): Promise<ResolvedStart> {
  const { name, role, named, allowedProviders, callerModels, held } = input
  const location = { location: { directory } }
  const { client } = service
  const [agents, models, fallback] = await Promise.all([
    client.agent.list(location),
    client.model.list(location),
    client.model.default(location),
  ])
  const written = choiceOf(held?.binding, name)
  const choice = written === undefined ? undefined : modelRefOf(written)
  const listed = modelsOf(models)
  const against = {
    name,
    role,
    agents: agentsOf(agents),
    models: listed,
    fallback: defaultModelOf(fallback),
    allowedProviders,
    callerModels,
  }
  const resolved = resolveRole({
    ...against,
    ...(named !== undefined && { named }),
    ...(choice !== undefined && { choice }),
  })
  const { model, source, dropped } = resolved
  if (resolved.findings.length > 0 || model === undefined || source === undefined) {
    throw new ToolError("invalid_argument", resolved.findings.map((finding) => finding.message).join(" "), {
      details: { findings: resolved.findings.map((finding) => finding.code) },
    })
  }
  const kept = keptModel(held, model, source, listed)
  if (kept !== undefined && refusedAsCallers(against, kept)) {
    throw new ToolError(
      "invalid_argument",
      cleaned(
        `The session is on ${modelText({ ...kept, variant: undefined })}, which something other than these tools moved it to and which is a model the caller of this run answers with; name another model with the model argument, or the role needs caller_model: allow.`,
      ),
      { details: { findings: ["callers_model" satisfies FindingCode] } },
    )
  }
  return {
    agent: role.agent,
    model: kept ?? model,
    bound: modelText(model),
    from: kept === undefined ? source : "moved",
    ...(dropped !== undefined && { dropped: modelText(dropped) }),
    ...(named !== undefined && runsOnAnyway(against, named) && { unchosen: true as const }),
  }
}

/** Whether the role, with no model named and no choice, would run on the model that is named. */
function runsOnAnyway(against: ResolveInput, named: ModelRef): boolean {
  const own = resolveRole(against)
  return own.findings.length === 0 && own.model !== undefined && modelText(own.model) === modelText(named)
}

/**
 * The choices a start writes into the binding: those of the session it
 * continues or copies, for the roles that are configured now; the model this
 * call names for its role, unless that is the model the role runs on without
 * a choice, which takes the choice away; and not the one that no longer passed.
 */
export function choicesFor(
  ctx: Pick<ToolContext, "options">,
  name: string,
  source: Binding | undefined,
  start: { named?: ModelRef; resolved: ResolvedStart },
): Record<string, string> {
  const roles = rolesOf(ctx.options)
  const choices: Record<string, string> = {}
  for (const [role, model] of Object.entries(source?.choices ?? {})) {
    if (Object.hasOwn(roles, role)) choices[role] = model
  }
  if (start.named !== undefined && start.resolved.unchosen !== true) choices[name] = modelText(start.named)
  else if (start.resolved.unchosen === true || start.resolved.dropped !== undefined) delete choices[name]
  return choices
}
