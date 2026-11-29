import { PROVIDER_SEPARATOR, VARIANT_SEPARATOR } from "../role"
import type { ModelEntry, ModelId } from "./reply"

/** A dated snapshot's suffix: eight digits, or a date with dashes, after a dash or an at sign. */
const SNAPSHOT_SUFFIX = /[-@](?:\d{8}|\d{4}-\d{2}-\d{2})$/

/** A model's name with what does not tell two models apart taken off: the provider (what precedes the last `/`), a variant (from the first `#` after it), the case of its letters and a dated snapshot's suffix. */
export function modelKey(name: string): string {
  const model = name.slice(name.lastIndexOf(PROVIDER_SEPARATOR) + 1)
  const variant = model.indexOf(VARIANT_SEPARATOR)
  const bare = variant === -1 ? model : model.slice(0, variant)
  return bare.toLowerCase().replace(SNAPSHOT_SUFFIX, "")
}

/** The keys of the models a caller answers with: each name's own, and the key of the model the service lists it as another name of. */
export function callerKeysOf(callerModels: readonly string[], models: readonly ModelEntry[]): ReadonlySet<string> {
  const keys = new Set<string>()
  for (const name of callerModels) {
    const key = modelKey(name)
    keys.add(key)
    for (const entry of models) {
      if (entry.modelID !== undefined && modelKey(entry.id) === key) keys.add(modelKey(entry.modelID))
    }
  }
  return keys
}

/** Whether `model` is one the caller answers with: its own key, or the key of the model the service lists it as another name of, is one of the caller's. */
export function isCallersModel(
  model: ModelId,
  models: readonly ModelEntry[],
  callerKeys: ReadonlySet<string>,
): boolean {
  if (callerKeys.size === 0) return false
  if (callerKeys.has(modelKey(model.id))) return true
  const entry = models.find((listed) => listed.providerID === model.providerID && listed.id === model.id)
  return entry?.modelID !== undefined && callerKeys.has(modelKey(entry.modelID))
}
