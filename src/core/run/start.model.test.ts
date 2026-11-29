import { afterEach, describe, expect, test } from "bun:test"
import { failure } from "../service/read.testing"
import { MAX_MODEL_TEXT } from "../service/schemas"
import { fakeModel, fakeSession } from "../service/testing"
import { cleanup } from "./git.testing"
import { bindingHeld, modelSetup, settle, switchesOf } from "./start.model.testing"
import { requestsTo, seedRun, startReadOnly, startSetup, startWrite } from "./start.testing"

afterEach(cleanup)

const BRIEF = "Do the work."
const MODEL_2 = { providerID: "acme", id: "model-2" }
const MODEL_2_LOW = { ...MODEL_2, variant: "low" }

const REFUSED: [string, string, string][] = [
  ["a provider that is not allowed", "globex/model-1", "provider_not_allowed"],
  ["a model the service does not list", "acme/gone", "model_unavailable"],
  ["a model that cannot call tools", "acme/tiny", "model_no_tools"],
  ["a variant the model lacks", "acme/model-2#max", "variant_unavailable"],
]

describe("a named model that is refused", () => {
  test.each(REFUSED)("%s creates no session", async (_name, model, code) => {
    const setup = await modelSetup()
    const error = await failure(startReadOnly({ role: "plan", brief: BRIEF, model }, setup.ctx))
    expect(error.code).toBe("invalid_argument")
    expect(error.details).toEqual({ findings: [code] })
    expect(setup.service.state.sessions).toEqual([])
    expect(setup.service.requests.filter((request) => request.method !== "GET")).toEqual([])
  })

  test.each(REFUSED)("%s changes nothing of a continued session", async (_name, model, code) => {
    const setup = await modelSetup()
    const before = structuredClone(await seedRun(setup, "ses_mine"))
    const args = { role: "plan", brief: BRIEF, session: "ses_mine", model }
    expect((await failure(startReadOnly(args, setup.ctx))).details).toEqual({ findings: [code] })
    expect(setup.service.requests.filter((request) => request.method !== "GET")).toEqual([])
    expect(fakeSession(setup.service, "ses_mine")).toEqual(before)
  })

  test.each(["model-1", "acme/", "/model-1", "acme/model-1#", "acme /model-1"])(
    "%j, not written as a model, is refused before any service is contacted",
    async (model) => {
      const setup = await startSetup({ runtime: { running: false } })
      const error = await failure(startReadOnly({ role: "plan", brief: BRIEF, model }, setup.ctx))
      expect(error.code).toBe("invalid_argument")
      expect(error.message).toBe("model must be written <provider>/<model> or <provider>/<model>#<variant>.")
      expect(setup.runtime.started).toEqual([])
      expect(setup.service.requests).toEqual([])
    },
  )

  test("a model over its length is refused as the other arguments are", async () => {
    const setup = await modelSetup()
    const model = `acme/${"m".repeat(500)}`
    expect((await failure(startReadOnly({ role: "plan", brief: BRIEF, model }, setup.ctx))).code).toBe(
      "invalid_argument",
    )
    expect(setup.service.requests).toEqual([])
  })
})

describe("a named model of an allowed provider", () => {
  test("is the model the new session is created on, and the role's choice", async () => {
    const setup = await modelSetup()
    const result = await startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-2#low" }, setup.ctx)
    expect(result).toMatchObject({ model: "acme/model-2#low", model_from: "named", new: true })
    expect(result).not.toHaveProperty("choice_dropped")
    const created = requestsTo(setup.service, "/api/session").find((request) => request.method === "POST")!
    expect(created.body).toMatchObject({ model: MODEL_2_LOW })
    expect(bindingHeld(setup, result.session)).toMatchObject({
      choices: { plan: "acme/model-2#low" },
      model: "acme/model-2#low",
    })
    expect(fakeSession(setup.service, result.session).model).toEqual(MODEL_2_LOW)
  })

  test("is set on a continued session, and sent in the one request that sets the model", async () => {
    const setup = await modelSetup()
    await seedRun(setup, "ses_mine")
    const result = await startReadOnly(
      { role: "plan", brief: BRIEF, session: "ses_mine", model: "acme/model-2" },
      setup.ctx,
    )
    expect(result).toMatchObject({ model: "acme/model-2", model_from: "named", new: false })
    expect(switchesOf(setup)).toEqual([MODEL_2])
    expect(bindingHeld(setup, "ses_mine")).toMatchObject({ choices: { plan: "acme/model-2" }, model: "acme/model-2" })
  })
})

describe("a named model the role's settings name", () => {
  const roles = {
    plan: { agent: "plan", policy: "read-only", model: "globex/model-1", alternate: "globex/model-2#high" },
  }

  test("is accepted with no provider allowed, the role's own model and its alternate", async () => {
    const setup = await modelSetup({ allowed_providers: [], roles })
    const own = await startReadOnly({ role: "plan", brief: BRIEF, model: "globex/model-1" }, setup.ctx)
    expect(own).toMatchObject({ model: "globex/model-1", model_from: "named" })
    settle(setup)
    const alternate = await startReadOnly(
      { role: "plan", brief: BRIEF, session: own.session, model: "globex/model-2#high" },
      setup.ctx,
    )
    expect(alternate).toMatchObject({ model: "globex/model-2#high", model_from: "named" })
    expect(bindingHeld(setup, own.session)?.choices).toEqual({ plan: "globex/model-2#high" })
  })

  test("is refused for another model of the same provider", async () => {
    const setup = await modelSetup({ allowed_providers: [], roles })
    const error = await failure(startReadOnly({ role: "plan", brief: BRIEF, model: "globex/model-3" }, setup.ctx))
    expect(error.details).toEqual({ findings: ["provider_not_allowed"] })
  })
})

describe("the role's choice", () => {
  test("is the model of the role's next turn, which is not switched when the session is on it", async () => {
    const setup = await modelSetup()
    const first = await startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-2#low" }, setup.ctx)
    settle(setup)
    const next = await startReadOnly({ role: "plan", brief: BRIEF, session: first.session }, setup.ctx)
    expect(next).toMatchObject({ model: "acme/model-2#low", model_from: "choice" })
    expect(next).not.toHaveProperty("choice_dropped")
    expect(switchesOf(setup)).toEqual([])
    expect(bindingHeld(setup, first.session)).toMatchObject({
      choices: { plan: "acme/model-2#low" },
      model: "acme/model-2#low",
    })
  })

  test("is for its role only: another role runs on its own model, and the first goes back to its choice", async () => {
    const setup = await modelSetup()
    const first = await startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-2#low" }, setup.ctx)
    settle(setup)
    const built = await startWrite({ role: "build", brief: BRIEF, session: first.session }, setup.ctx)
    expect(built).toMatchObject({ model: "acme/model-1", model_from: "default" })
    expect(switchesOf(setup)).toEqual([{ providerID: "acme", id: "model-1" }])
    expect(bindingHeld(setup, first.session)).toMatchObject({
      role: "build",
      choices: { plan: "acme/model-2#low" },
      model: "acme/model-1",
    })
    settle(setup)
    const planned = await startReadOnly({ role: "plan", brief: BRIEF, session: first.session }, setup.ctx)
    expect(planned).toMatchObject({ model: "acme/model-2#low", model_from: "choice" })
    expect(switchesOf(setup)).toEqual([{ providerID: "acme", id: "model-1" }, MODEL_2_LOW])
    expect(bindingHeld(setup, first.session)?.model).toBe("acme/model-2#low")
  })

  test("is replaced by the next model named, and the other roles' choices stay", async () => {
    const setup = await modelSetup()
    const first = await startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-2#low" }, setup.ctx)
    settle(setup)
    await startWrite({ role: "build", brief: BRIEF, session: first.session, model: "acme/model-2#high" }, setup.ctx)
    settle(setup)
    await startReadOnly({ role: "plan", brief: BRIEF, session: first.session, model: "acme/model-2" }, setup.ctx)
    expect(bindingHeld(setup, first.session)?.choices).toEqual({
      plan: "acme/model-2",
      build: "acme/model-2#high",
    })
  })

  test("a role that names no model is no longer left on what the session held", async () => {
    const setup = await modelSetup()
    const planned = await startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-2" }, setup.ctx)
    settle(setup)
    const built = await startWrite({ role: "build", brief: BRIEF, session: planned.session }, setup.ctx)
    expect(built).toMatchObject({ model: "acme/model-1", model_from: "default" })
    expect(fakeSession(setup.service, planned.session).model).toMatchObject({ providerID: "acme", id: "model-1" })
  })

  test("comes before the role's own model, and the agent's", async () => {
    const roles = { plan: { agent: "plan", policy: "read-only", model: "acme/model-1" } }
    const setup = await modelSetup({ roles })
    const first = await startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-2" }, setup.ctx)
    expect(first.model_from).toBe("named")
    settle(setup)
    const next = await startReadOnly({ role: "plan", brief: BRIEF, session: first.session }, setup.ctx)
    expect(next).toMatchObject({ model: "acme/model-2", model_from: "choice" })
  })

  describe("when the model the role runs on without it is named", () => {
    const roles = { plan: { agent: "plan", policy: "read-only", model: "acme/model-1" } }

    async function named(options: Record<string, unknown>, model: string) {
      const setup = await modelSetup(options)
      const first = await startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-2#low" }, setup.ctx)
      settle(setup)
      const result = await startReadOnly({ role: "plan", brief: BRIEF, session: first.session, model }, setup.ctx)
      return { setup, session: first.session, result }
    }

    test("is taken away: the model is set as any named one, and the binding holds no choice for the role", async () => {
      const { setup, session, result } = await named({ roles }, "acme/model-1")
      expect(result).toMatchObject({ model: "acme/model-1", model_from: "named" })
      expect(switchesOf(setup)).toEqual([{ providerID: "acme", id: "model-1" }])
      expect(bindingHeld(setup, session)).toMatchObject({ model: "acme/model-1" })
      expect(bindingHeld(setup, session)).not.toHaveProperty("choices")
    })

    test("leaves the role following the settings: a later change of the role's model is the next turn's", async () => {
      const { setup, session } = await named({ roles }, "acme/model-1")
      settle(setup)
      const changed = { plan: { agent: "plan", policy: "read-only", model: "acme/model-2#high" } }
      setup.ctx.options = { ...setup.ctx.options, roles: changed }
      const next = await startReadOnly({ role: "plan", brief: BRIEF, session }, setup.ctx)
      expect(next).toMatchObject({ model: "acme/model-2#high", model_from: "role" })
    })

    test("takes away the choice of a role with no model too, where the service's default is named", async () => {
      const { setup, session, result } = await named({}, "acme/model-1")
      expect(result).toMatchObject({ model: "acme/model-1", model_from: "named" })
      expect(bindingHeld(setup, session)).not.toHaveProperty("choices")
    })

    test("takes away the choice of a role whose agent has its own model, where that is named", async () => {
      const setup = await modelSetup()
      setup.service.state.agents.find((agent) => agent.id === "plan")!.model = { providerID: "acme", id: "model-2" }
      const first = await startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-1" }, setup.ctx)
      expect(bindingHeld(setup, first.session)?.choices).toEqual({ plan: "acme/model-1" })
      settle(setup)
      const result = await startReadOnly(
        { role: "plan", brief: BRIEF, session: first.session, model: "acme/model-2" },
        setup.ctx,
      )
      expect(result).toMatchObject({ model: "acme/model-2", model_from: "named" })
      expect(bindingHeld(setup, first.session)).not.toHaveProperty("choices")
    })

    test("is still a choice with another variant of the role's own model", async () => {
      const { setup, session, result } = await named({ roles }, "acme/model-2#low")
      expect(result).toMatchObject({ model: "acme/model-2#low", model_from: "named" })
      expect(bindingHeld(setup, session)?.choices).toEqual({ plan: "acme/model-2#low" })
      const own = { plan: { agent: "plan", policy: "read-only", model: "acme/model-2" } }
      const variant = await named({ roles: own }, "acme/model-2#high")
      expect(bindingHeld(variant.setup, variant.session)?.choices).toEqual({ plan: "acme/model-2#high" })
    })

    test("leaves the choices of the other roles", async () => {
      const setup = await modelSetup({ roles: { ...roles, build: { agent: "build", policy: "write" } } })
      const first = await startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-2#low" }, setup.ctx)
      settle(setup)
      await startWrite({ role: "build", brief: BRIEF, session: first.session, model: "acme/model-2#high" }, setup.ctx)
      settle(setup)
      await startReadOnly({ role: "plan", brief: BRIEF, session: first.session, model: "acme/model-1" }, setup.ctx)
      expect(bindingHeld(setup, first.session)?.choices).toEqual({ build: "acme/model-2#high" })
    })
  })

  test("a model named with the variant `default` is a choice written without it, which a later turn does not switch", async () => {
    const setup = await modelSetup()
    const first = await startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-2#default" }, setup.ctx)
    expect(first).toMatchObject({ model: "acme/model-2", model_from: "named" })
    expect(bindingHeld(setup, first.session)).toMatchObject({
      choices: { plan: "acme/model-2" },
      model: "acme/model-2",
    })
    settle(setup)
    const next = await startReadOnly({ role: "plan", brief: BRIEF, session: first.session }, setup.ctx)
    expect(next).toMatchObject({ model: "acme/model-2", model_from: "choice" })
    expect(switchesOf(setup)).toEqual([])
  })
})

describe("a role whose model is too long for the binding", () => {
  test("starts, and the binding names no model", async () => {
    const id = "m".repeat(MAX_MODEL_TEXT)
    const roles = { plan: { agent: "plan", policy: "read-only", model: `acme/${id}` } }
    const setup = await modelSetup({ roles })
    setup.service.state.models.push(fakeModel(id))
    const result = await startReadOnly({ role: "plan", brief: BRIEF }, setup.ctx)
    expect(result).toMatchObject({ model: `acme/${id}`, model_from: "role", state: "running" })
    expect(bindingHeld(setup, result.session)).toBeDefined()
    expect(bindingHeld(setup, result.session)).not.toHaveProperty("model")
  })
})
