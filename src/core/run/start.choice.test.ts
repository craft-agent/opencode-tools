import { afterEach, describe, expect, test } from "bun:test"
import { failure } from "../service/read.testing"
import { fakeSession } from "../service/testing"
import { withBinding } from "./binding"
import { cleanup } from "./git.testing"
import { bindingHeld, modelSetup, settle, switchesOf } from "./start.model.testing"
import {
  callsOf,
  expectedBinding,
  seedRun,
  seedSession,
  startReadOnly,
  startWrite,
  type StartSetup,
} from "./start.testing"

afterEach(cleanup)

const BRIEF = "Do the work."
const MODEL_2 = { providerID: "acme", id: "model-2" }
const MODEL_2_LOW = { ...MODEL_2, variant: "low" }

describe("a choice that no longer passes", () => {
  async function chosen(options: Record<string, unknown> = {}) {
    const setup = await modelSetup(options)
    const first = await startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-2#low" }, setup.ctx)
    settle(setup)
    return { setup, session: first.session }
  }

  test("is dropped when its provider is no longer allowed: the result says so and the binding no longer holds it", async () => {
    const { setup, session } = await chosen()
    setup.ctx.options = { ...setup.ctx.options, allowed_providers: ["globex"] }
    const next = await startReadOnly({ role: "plan", brief: BRIEF, session }, setup.ctx)
    expect(next).toMatchObject({ model: "acme/model-1", model_from: "default", choice_dropped: "acme/model-2#low" })
    expect(bindingHeld(setup, session)).toMatchObject({ model: "acme/model-1" })
    expect(bindingHeld(setup, session)).not.toHaveProperty("choices")
  })

  test("is dropped when the service no longer lists it, and the role's own model applies", async () => {
    const roles = { plan: { agent: "plan", policy: "read-only", model: "globex/model-1" } }
    const { setup, session } = await chosen({ roles })
    setup.service.state.models = setup.service.state.models.filter(
      (model) => !(model.providerID === "acme" && model.id === "model-2"),
    )
    const next = await startReadOnly({ role: "plan", brief: BRIEF, session }, setup.ctx)
    expect(next).toMatchObject({ model: "globex/model-1", model_from: "role", choice_dropped: "acme/model-2#low" })
    expect(bindingHeld(setup, session)).toMatchObject({ model: "globex/model-1" })
    expect(bindingHeld(setup, session)).not.toHaveProperty("choices")
  })

  test("is dropped when the model's variant is gone", async () => {
    const { setup, session } = await chosen()
    const model = setup.service.state.models.find(
      (candidate) => candidate.providerID === "acme" && candidate.id === "model-2",
    )!
    model.variants = [{ id: "high" }]
    const next = await startReadOnly({ role: "plan", brief: BRIEF, session }, setup.ctx)
    expect(next).toMatchObject({ model_from: "default", choice_dropped: "acme/model-2#low" })
  })

  test("is dropped alone: the choices of the other roles stay", async () => {
    const { setup, session } = await chosen()
    await startWrite({ role: "build", brief: BRIEF, session, model: "acme/model-2#high" }, setup.ctx)
    settle(setup)
    setup.ctx.options = { ...setup.ctx.options, allowed_providers: ["globex"] }
    await startReadOnly({ role: "plan", brief: BRIEF, session }, setup.ctx)
    expect(bindingHeld(setup, session)?.choices).toEqual({ build: "acme/model-2#high" })
  })

  test("is left on the session by a start that is refused, whose findings are the role's own", async () => {
    const { setup, session } = await chosen()
    const roles = { plan: { agent: "plan", policy: "read-only", model: "acme/gone" } }
    setup.ctx.options = { ...setup.ctx.options, roles, allowed_providers: [] }
    const error = await failure(startReadOnly({ role: "plan", brief: BRIEF, session }, setup.ctx))
    expect(error.details).toEqual({ findings: ["model_unavailable"] })
    expect(bindingHeld(setup, session)?.choices).toEqual({ plan: "acme/model-2#low" })
  })
})

describe("the choices of roles that are no longer configured", () => {
  test("are not written back, and the configured roles' are", async () => {
    const setup = await modelSetup()
    const binding = expectedBinding(setup, "plan", {
      choices: { gone: "acme/model-2", build: "acme/model-2#high", plan: "acme/model-2#low" },
      model: "acme/model-2#low",
    })
    await seedRun(setup, "ses_mine", "plan", { model: MODEL_2_LOW, metadata: withBinding(undefined, binding) })
    const result = await startReadOnly({ role: "plan", brief: BRIEF, session: "ses_mine" }, setup.ctx)
    expect(result.model_from).toBe("choice")
    expect(bindingHeld(setup, "ses_mine")?.choices).toEqual({ build: "acme/model-2#high", plan: "acme/model-2#low" })
  })

  test("a role named like an object's own property has no choice it did not make", async () => {
    const setup = await modelSetup({ roles: { constructor: { agent: "plan", policy: "read-only" } } })
    const binding = expectedBinding(setup, "plan", { choices: { plan: "acme/model-2" } })
    await seedRun(setup, "ses_mine", "plan", { metadata: withBinding(undefined, binding) })
    const result = await startReadOnly({ role: "constructor", brief: BRIEF, session: "ses_mine" }, setup.ctx)
    expect(result).toMatchObject({ model_from: "default", role: "constructor" })
    expect(bindingHeld(setup, "ses_mine")).not.toHaveProperty("choices")
  })
})

describe("a start on a fork", () => {
  const SOURCE = "ses_source"

  async function sourceOf(setup: StartSetup) {
    const binding = expectedBinding(setup, "plan", {
      choices: { plan: "acme/model-2#low", build: "acme/model-2#high" },
      model: "acme/model-2#low",
    })
    const source = await seedRun(setup, SOURCE, "plan", {
      model: MODEL_2_LOW,
      metadata: withBinding(undefined, binding),
    })
    source.messages.push({
      id: `${SOURCE}:message1`,
      time: { created: setup.service.clock.now },
      type: "user",
      text: "Go.",
    })
    return source
  }

  test("runs the role on its choice on the copy, and the copy carries the source's choices", async () => {
    const setup = await modelSetup()
    const source = await sourceOf(setup)
    const before = structuredClone(source)
    const result = await startReadOnly({ role: "plan", brief: BRIEF, session: SOURCE, fork: true }, setup.ctx)
    expect(result).toMatchObject({ model: "acme/model-2#low", model_from: "choice", new: true })
    expect(switchesOf(setup)).toEqual([])
    expect(bindingHeld(setup, result.session)).toMatchObject({
      choices: { plan: "acme/model-2#low", build: "acme/model-2#high" },
      model: "acme/model-2#low",
    })
    expect(fakeSession(setup.service, SOURCE)).toEqual(before)
  })

  test("under another role carries the choices too, and sets that role's model", async () => {
    const setup = await modelSetup()
    await sourceOf(setup)
    const result = await startWrite({ role: "build", brief: BRIEF, session: SOURCE, fork: true }, setup.ctx)
    expect(result).toMatchObject({ model: "acme/model-2#high", model_from: "choice" })
    expect(bindingHeld(setup, result.session)?.choices).toEqual({
      plan: "acme/model-2#low",
      build: "acme/model-2#high",
    })
  })

  test("that names a model sets it on the copy only: the source's binding is untouched", async () => {
    const setup = await modelSetup()
    const source = await sourceOf(setup)
    const before = structuredClone(source)
    const result = await startReadOnly(
      { role: "plan", brief: BRIEF, session: SOURCE, fork: true, model: "acme/model-2" },
      setup.ctx,
    )
    expect(result).toMatchObject({ model: "acme/model-2", model_from: "named" })
    expect(bindingHeld(setup, result.session)).toMatchObject({
      choices: { plan: "acme/model-2", build: "acme/model-2#high" },
      model: "acme/model-2",
    })
    expect(fakeSession(setup.service, SOURCE)).toEqual(before)
  })

  test("refused for a named model, creates no copy", async () => {
    const setup = await modelSetup()
    await sourceOf(setup)
    const error = await failure(
      startReadOnly({ role: "plan", brief: BRIEF, session: SOURCE, fork: true, model: "acme/tiny" }, setup.ctx),
    )
    expect(error.details).toEqual({ findings: ["model_no_tools"] })
    expect(callsOf(setup.service)).not.toContain(`POST /api/session/${SOURCE}/fork`)
    expect(setup.service.state.sessions.map((session) => session.id)).toEqual([SOURCE])
  })
})

describe("a continued start that gives up after the session was set up", () => {
  test("leaves what it set: the named model and its choice, with no mark", async () => {
    const setup = await modelSetup()
    await seedRun(setup, "ses_mine")
    const rival = {
      ...expectedBinding(setup, "plan", { caller: "someone-else" }),
      starting: { at: setup.service.clock.now, token: "rival" },
    }
    seedSession(setup.service, { id: "ses_rival", directory: setup.directory, metadata: withBinding(undefined, rival) })
    const args = { role: "plan", brief: BRIEF, session: "ses_mine", model: "acme/model-2#low" }
    expect((await failure(startReadOnly(args, setup.ctx))).code).toBe("stale")
    expect(bindingHeld(setup, "ses_mine")).toEqual(
      expectedBinding(setup, "plan", { choices: { plan: "acme/model-2#low" }, model: "acme/model-2#low" }),
    )
    expect(fakeSession(setup.service, "ses_mine").model).toMatchObject(MODEL_2_LOW)
    expect(fakeSession(setup.service, "ses_mine").prompts).toEqual([])
  })
})
