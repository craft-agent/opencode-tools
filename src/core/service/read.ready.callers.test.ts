import { describe, expect, test } from "bun:test"
import type { ToolOptions } from "../tool"
import { read, setup, type ReadSetup } from "./read.testing"
import { fakeModel } from "./testing"

const MODELS = [fakeModel("model-1"), fakeModel("model-2"), fakeModel("model-2-fast", { modelID: "model-2" })]

const OWN = "The role's own"
const OWN_MESSAGE =
  "Role plan's model acme/model-2 is a model the caller of this run answers with, so the caller would check its own work; name another model with the model argument, or the role needs caller_model: allow."
const NAMED_MESSAGE =
  "The named model acme/model-2 is a model the caller of this run answers with, so the caller would check its own work; name another model with the model argument, or the role needs caller_model: allow."

/** A fake service listing `MODELS`, with a `plan` role on `model` and the caller answering with `callerModels`. */
function withCaller(callerModels: string[], role: Record<string, unknown> = {}): ReadSetup {
  const roles = { plan: { agent: "plan", policy: "read-only", ...role } }
  const options = { roles, allowed_providers: ["acme"], caller_models: callerModels } as ToolOptions
  return setup({ state: { models: MODELS }, ctx: { options } })
}

const check = (setting: ReadSetup, model?: string) =>
  read({ method: "ready", role: "plan", ...(model !== undefined && { model }) }, setting.ctx)

describe("ready: the caller's own model", () => {
  test(`${OWN} model is a finding, and a role that is not ready`, async () => {
    const result = await check(withCaller(["model-2"], { model: "acme/model-2" }))
    expect(result.ready).toBe(false)
    expect(result.findings).toEqual([{ code: "callers_model", message: OWN_MESSAGE }])
  })

  test("a named model is a finding", async () => {
    const result = await check(withCaller(["acme/model-2"], { model: "acme/model-1" }), "acme/model-2")
    expect(result.findings).toEqual([{ code: "callers_model", message: NAMED_MESSAGE }])
  })

  test("naming another model is ready", async () => {
    const result = await check(withCaller(["model-2"], { model: "acme/model-2" }), "acme/model-1")
    expect(result.ready).toBe(true)
  })

  test("a speed tier of the caller's model is the caller's", async () => {
    const result = await check(withCaller(["model-2"]), "acme/model-2-fast")
    expect(result.findings!.map((finding) => finding.code)).toEqual(["callers_model"])
  })

  test("`caller_model: allow` lets it through", async () => {
    const setting = withCaller(["model-2"], { model: "acme/model-2", caller_model: "allow" })
    expect((await check(setting)).ready).toBe(true)
    expect((await check(setting, "acme/model-2")).ready).toBe(true)
  })

  test("with no caller model known, nothing is refused", async () => {
    const result = await check(withCaller([], { model: "acme/model-2" }))
    expect(result.ready).toBe(true)
  })
})
