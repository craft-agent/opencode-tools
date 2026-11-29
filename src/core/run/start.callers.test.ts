import { afterEach, describe, expect, test } from "bun:test"
import { failure } from "../service/read.testing"
import { fakeModel, fakeSession, fakeSwitchModel } from "../service/testing"
import { cleanup } from "./git.testing"
import { bindingHeld, modelSetup, settle, switchesOf } from "./start.model.testing"
import { startReadOnly, type StartSetup } from "./start.testing"

afterEach(cleanup)

const BRIEF = "Do the work."
const MODEL_1 = { providerID: "acme", id: "model-1" }
const MODEL_2 = { providerID: "acme", id: "model-2" }
const FINDING = { findings: ["callers_model"] }

const role = (fields: Record<string, unknown> = {}) => ({
  plan: { agent: "plan", policy: "read-only", ...fields },
})

/** What changed the service: every request that is not a read. */
const writesOf = (setup: StartSetup) => setup.service.requests.filter((request) => request.method !== "GET")

/** Makes `acme/model-2` the model of the role's agent. */
function agentOnModel2(setup: StartSetup): void {
  setup.service.state.agents.find((agent) => agent.id === "plan")!.model = MODEL_2
}

describe("a model the caller answers with", () => {
  test.each([
    ["the role's own", { roles: role({ model: "acme/model-2" }) }, "model-2", () => {}],
    ["the agent's own", {}, "model-2", agentOnModel2],
    ["the service's default", {}, "model-1", () => {}],
  ] as [string, Record<string, unknown>, string, (setup: StartSetup) => void][])(
    "as %s is refused with its finding, and creates no session",
    async (_name, options, caller, prepare) => {
      const setup = await modelSetup({ ...options, caller_models: [caller] })
      prepare(setup)
      const error = await failure(startReadOnly({ role: "plan", brief: BRIEF }, setup.ctx))
      expect(error.code).toBe("invalid_argument")
      expect(error.details).toEqual(FINDING)
      expect(error.message).toContain("is a model the caller of this run answers with")
      expect(setup.service.state.sessions).toEqual([])
      expect(writesOf(setup)).toEqual([])
    },
  )

  test("is started on another model that is named", async () => {
    const setup = await modelSetup({ roles: role({ model: "acme/model-2" }), caller_models: ["model-2"] })
    const result = await startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-1" }, setup.ctx)
    expect(result).toMatchObject({ model: "acme/model-1", model_from: "named", new: true })
  })

  test("is refused when it is named, with or without its provider in the setting", async () => {
    for (const caller of ["model-2", "globex/Model-2"]) {
      const setup = await modelSetup({ caller_models: [caller] })
      const error = await failure(startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-2" }, setup.ctx))
      expect(error.details).toEqual(FINDING)
      expect(error.message).toStartWith("The named model acme/model-2 is a model the caller")
      expect(setup.service.state.sessions).toEqual([])
    }
  })

  test("is let through when the role says caller_model allow", async () => {
    const roles = role({ model: "acme/model-2", caller_model: "allow" })
    const own = await modelSetup({ roles, caller_models: ["model-2"] })
    expect(await startReadOnly({ role: "plan", brief: BRIEF }, own.ctx)).toMatchObject({
      model: "acme/model-2",
      model_from: "role",
    })
    const named = await modelSetup({ roles: role({ caller_model: "allow" }), caller_models: ["model-2"] })
    expect(await startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-2" }, named.ctx)).toMatchObject({
      model: "acme/model-2",
      model_from: "named",
    })
  })

  test("is let through when no caller model is known", async () => {
    const setup = await modelSetup({ roles: role({ model: "acme/model-2" }) })
    expect(await startReadOnly({ role: "plan", brief: BRIEF }, setup.ctx)).toMatchObject({ model: "acme/model-2" })
  })

  test("is the model of a speed tier the service lists as another name of it", async () => {
    const setup = await modelSetup({ roles: role({ model: "acme/model-2" }), caller_models: ["model-2-fast"] })
    setup.service.state.models.push(fakeModel("model-2-fast", { modelID: "model-2" }))
    const error = await failure(startReadOnly({ role: "plan", brief: BRIEF }, setup.ctx))
    expect(error.details).toEqual(FINDING)
    expect(setup.service.state.sessions).toEqual([])
  })
})

describe("the role's choice that became the caller's own model", () => {
  test("is dropped, and the role's own model applies", async () => {
    const roles = role({ model: "acme/model-1" })
    const setup = await modelSetup({ roles })
    const first = await startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-2" }, setup.ctx)
    settle(setup)
    setup.ctx.options = { ...setup.ctx.options, caller_models: ["model-2"] }
    const next = await startReadOnly({ role: "plan", brief: BRIEF, session: first.session }, setup.ctx)
    expect(next).toMatchObject({ model: "acme/model-1", model_from: "role", choice_dropped: "acme/model-2" })
    expect(switchesOf(setup)).toEqual([MODEL_1])
    expect(bindingHeld(setup, first.session)).not.toHaveProperty("choices")
  })
})

describe("a session something else moved to the caller's own model", () => {
  async function moved() {
    const setup = await modelSetup({ caller_models: ["model-2"] })
    const { session } = await startReadOnly({ role: "plan", brief: BRIEF }, setup.ctx)
    settle(setup)
    fakeSwitchModel(setup.service, session, MODEL_2)
    return { setup, session }
  }

  test("is refused when a start would keep it, and nothing is changed", async () => {
    const { setup, session } = await moved()
    const before = structuredClone(fakeSession(setup.service, session))
    const writes = writesOf(setup).length
    const error = await failure(startReadOnly({ role: "plan", brief: BRIEF, session }, setup.ctx))
    expect(error.code).toBe("invalid_argument")
    expect(error.details).toEqual(FINDING)
    expect(error.message).toBe(
      "The session is on acme/model-2, which something other than these tools moved it to and which is a model the caller of this run answers with; name another model with the model argument, or the role needs caller_model: allow.",
    )
    expect(writesOf(setup)).toHaveLength(writes)
    expect(fakeSession(setup.service, session)).toEqual(before)
  })

  test("continues when another model is named", async () => {
    const { setup, session } = await moved()
    const result = await startReadOnly({ role: "plan", brief: BRIEF, session, model: "acme/model-1" }, setup.ctx)
    expect(result).toMatchObject({ model: "acme/model-1", model_from: "named" })
    expect(switchesOf(setup)).toEqual([MODEL_1])
  })

  test("continues when the role allows it", async () => {
    const setup = await modelSetup({ roles: role({ caller_model: "allow" }), caller_models: ["model-2"] })
    const { session } = await startReadOnly({ role: "plan", brief: BRIEF }, setup.ctx)
    settle(setup)
    fakeSwitchModel(setup.service, session, MODEL_2)
    const result = await startReadOnly({ role: "plan", brief: BRIEF, session }, setup.ctx)
    expect(result).toMatchObject({ model: "acme/model-2", model_from: "moved" })
    expect(bindingHeld(setup, session)?.model).toBe("acme/model-1")
  })
})
