import { describe, expect, test } from "bun:test"
import { callerKeysOf, isCallersModel, modelKey } from "./callers"
import type { ModelEntry } from "./reply"

const entry = (providerID: string, id: string, fields: Partial<ModelEntry> = {}): ModelEntry => ({
  id,
  providerID,
  name: id,
  status: "active",
  capabilities: { tools: true },
  variants: [],
  ...fields,
})

/** Whether a run on `provider/id` is the caller's, for a caller answering with `callerModels`. */
function callers(callerModels: string[], models: ModelEntry[], provider: string, id: string): boolean {
  return isCallersModel({ providerID: provider, id }, models, callerKeysOf(callerModels, models))
}

describe("modelKey", () => {
  test.each([
    ["acme/Model-2#high", "model-2"],
    ["globex/acme/model-2", "model-2"],
    ["model-2-20260131", "model-2"],
    ["model-2-2026-01-31", "model-2"],
    ["model-2@20260131", "model-2"],
    ["model-2-fast", "model-2-fast"],
    ["model-20", "model-20"],
    ["Model-2", "model-2"],
  ])("%s is %s", (name, key) => {
    expect(modelKey(name)).toBe(key)
  })

  test("takes off one dated suffix only", () => {
    expect(modelKey("model-2-20260131-20260201")).toBe("model-2-20260131")
  })
})

describe("isCallersModel", () => {
  const models = [entry("acme", "model-1"), entry("acme", "model-2"), entry("globex", "model-2")]

  test("a caller named with or without its provider", () => {
    expect(callers(["model-2"], models, "acme", "model-2")).toBe(true)
    expect(callers(["acme/model-2"], models, "acme", "model-2")).toBe(true)
    expect(callers(["acme/model-2#high"], models, "acme", "model-2")).toBe(true)
  })

  test("the same model under another provider", () => {
    expect(callers(["acme/model-2"], models, "globex", "model-2")).toBe(true)
  })

  test("different models are not the same", () => {
    const listed = [...models, entry("acme", "model-20")]
    expect(callers(["model-2"], listed, "acme", "model-20")).toBe(false)
    expect(callers(["model-1"], listed, "acme", "model-2")).toBe(false)
  })

  test("a dated snapshot and the model are the same, both ways", () => {
    const listed = [entry("acme", "model-2"), entry("acme", "model-2-20260131")]
    expect(callers(["model-2"], listed, "acme", "model-2-20260131")).toBe(true)
    expect(callers(["model-2-20260131"], listed, "acme", "model-2")).toBe(true)
  })

  test("a speed tier is the model it is listed as, both ways", () => {
    const listed = [entry("acme", "model-2"), entry("acme", "model-2-fast", { modelID: "model-2" })]
    expect(callers(["model-2-fast"], listed, "acme", "model-2")).toBe(true)
    expect(callers(["model-2"], listed, "acme", "model-2-fast")).toBe(true)
    expect(callers(["model-1"], listed, "acme", "model-2-fast")).toBe(false)
  })

  test("with no caller model known, no model is the caller's", () => {
    const listed = [entry("acme", "model-2-fast", { modelID: "model-2" })]
    expect(callers([], listed, "acme", "model-2")).toBe(false)
    expect(callers([], listed, "acme", "model-2-fast")).toBe(false)
  })
})

describe("callerKeysOf", () => {
  test("holds each name's key and that of the model a listed tier is", () => {
    const listed = [entry("acme", "model-2-fast", { modelID: "model-2" })]
    expect([...callerKeysOf(["Globex/Model-2-Fast"], listed)].sort()).toEqual(["model-2", "model-2-fast"])
  })
})
