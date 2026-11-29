import { cut } from "../describe"
import type { ServiceConnection } from "./connect"
import { MAX_MODEL_TEXT, MAX_NAME, type CallOf, type ServiceReadOutput } from "./schemas"

/** Method `status`: the service's version, as the connection found it, and the configured roles. It asks the service for nothing more. */
export async function readStatus(checked: CallOf<"status">, service: ServiceConnection): Promise<ServiceReadOutput> {
  const roles = Object.entries(checked.roles).map(([name, role]) => ({
    name,
    agent: cut(role.agent, MAX_NAME),
    policy: role.policy,
    model: role.model === undefined ? null : cut(role.model, MAX_MODEL_TEXT),
    alternate: role.alternate === undefined ? null : cut(role.alternate, MAX_MODEL_TEXT),
    caller_model: role.allowsCallerModel ? ("allow" as const) : ("refuse" as const),
  }))
  return {
    method: "status",
    service_started: service.started,
    version: cut(service.version, MAX_NAME),
    roles,
    allowed_providers: [...checked.allowedProviders],
    caller_models: [...checked.callerModels],
  }
}
