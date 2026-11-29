import { describe, expect, test } from "bun:test"
import type { ToolOptions } from "../tool"
import { CWD, failure, read, setup, type ReadSetup } from "./read.testing"
import { fakeModel } from "./testing"

const MODELS = [
  fakeModel("model-1"),
  fakeModel("model-2", { variants: ["low", "high"] }),
  fakeModel("tiny", { tools: false }),
  fakeModel("model-g", { providerID: "globex" }),
]

/** A fake service listing `MODELS`, with the settings given. */
function withSettings(options: { roles?: unknown; allowed_providers?: unknown } = {}): ReadSetup {
  return setup({ state: { models: MODELS }, ctx: { options: options as ToolOptions } })
}

const check = (setting: ReadSetup, model?: string) =>
  read({ method: "ready", role: "plan", ...(model !== undefined && { model }) }, setting.ctx)

describe("ready with a model", () => {
  test("accepts a model of an allowed provider, with its variant, and checks it instead of the role's own", async () => {
    const result = await check(withSettings({ allowed_providers: ["acme"] }), "acme/model-2#low")
    expect(result.ready).toBe(true)
    expect(result.summary).toContain("model acme/model-2#low,")
  })

  test("refuses a provider that is not allowed, naming the setting's providers", async () => {
    const result = await check(withSettings({ allowed_providers: ["globex", "unused"] }), "acme/model-1")
    expect(result.findings).toEqual([
      {
        code: "provider_not_allowed",
        message:
          "Model acme/model-1 is from a provider a caller cannot name a model of here: the allowed_providers setting holds globex, unused. Method models without a provider lists what can be named.",
      },
    ])
  })

  test("refuses every provider when none is allowed, and says none", async () => {
    const result = await check(withSettings(), "acme/model-1")
    expect(result.findings![0]!.message).toContain("holds none.")
  })

  test("accepts a provider that is not allowed when the model is the role's own, whatever the variant", async () => {
    const roles = { plan: { agent: "plan", policy: "read-only", model: "acme/model-2#low" } }
    const result = await check(withSettings({ roles }), "acme/model-2#high")
    expect(result.ready).toBe(true)
  })

  test("accepts a provider that is not allowed when the model is the role's alternate, with another variant", async () => {
    const roles = { plan: { agent: "plan", policy: "read-only", alternate: "globex/model-g#fast" } }
    const result = await check(withSettings({ roles }), "globex/model-g")
    expect(result.ready).toBe(true)
  })

  test("a model of the role's provider that is not its model is still refused", async () => {
    const roles = { plan: { agent: "plan", policy: "read-only", model: "acme/model-2" } }
    const result = await check(withSettings({ roles }), "acme/model-1")
    expect(result.findings!.map((finding) => finding.code)).toEqual(["provider_not_allowed"])
  })

  test("refuses a model the service does not list", async () => {
    const result = await check(withSettings({ allowed_providers: ["acme"] }), "acme/nope")
    expect(result.findings).toEqual([
      {
        code: "model_unavailable",
        message: "Model acme/nope is not a model the service can use here; method models lists a provider's.",
      },
    ])
  })

  test("refuses a model that cannot call tools", async () => {
    const result = await check(withSettings({ allowed_providers: ["acme"] }), "acme/tiny")
    expect(result.findings).toEqual([
      { code: "model_no_tools", message: "The named model acme/tiny cannot call tools, which a run needs." },
    ])
  })

  test("refuses a variant the model lacks", async () => {
    const result = await check(withSettings({ allowed_providers: ["acme"] }), "acme/model-2#max")
    expect(result.findings!.map((finding) => finding.code)).toEqual(["variant_unavailable"])
  })

  test("the role's own model that cannot call tools is refused when no model is named", async () => {
    const roles = { plan: { agent: "plan", policy: "read-only", model: "acme/tiny" } }
    const result = await check(withSettings({ roles }))
    expect(result.findings).toEqual([
      { code: "model_no_tools", message: "Role plan's model acme/tiny cannot call tools, which a run needs." },
    ])
  })

  test("a model that is not written <provider>/<model> is refused before the service is contacted", async () => {
    const setting = setup({ runtime: { running: false } })
    const error = await failure(check(setting, "model-1"))
    expect(error.code).toBe("invalid_argument")
    expect(error.message).toBe("Argument model must be written <provider>/<model> or <provider>/<model>#<variant>.")
    expect(setting.service.requests).toEqual([])
    expect(setting.runtime.started).toEqual([])
  })

  test("is checked in the directory asked about", async () => {
    const result = await check(withSettings({ allowed_providers: ["acme"] }), "acme/model-1")
    expect(result).toMatchObject({ directory: CWD, role: "plan" })
  })
})
