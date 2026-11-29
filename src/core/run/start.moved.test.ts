import { afterEach, describe, expect, test } from "bun:test"
import { failure } from "../service/read.testing"
import { fakeSession, fakeSwitchModel } from "../service/testing"
import { withBinding } from "./binding"
import { afterRequest } from "./control.testing"
import { cleanup } from "./git.testing"
import { bindingHeld, modelSetup, settle, switchesOf } from "./start.model.testing"
import { expectedBinding, seedRun, startReadOnly, startWrite, type StartSetup } from "./start.testing"

afterEach(cleanup)

const BRIEF = "Go on."
const MODEL_1 = { providerID: "acme", id: "model-1" }
const MODEL_2 = { providerID: "acme", id: "model-2" }
const ROLES = {
  plan: { agent: "plan", policy: "read-only" },
  other: { agent: "plan", policy: "read-only" },
  deep: { agent: "plan", policy: "read-only", model: "acme/model-2#low" },
  build: { agent: "build", policy: "write" },
}

/** A session a start made on `acme/model-1` and something else then moved to `acme/model-2`, idle. */
async function movedSession(options: Record<string, unknown> = { roles: ROLES }) {
  const setup = await modelSetup(options)
  const { session } = await startReadOnly({ role: "plan", brief: BRIEF }, setup.ctx)
  settle(setup)
  fakeSwitchModel(setup.service, session, MODEL_2)
  return { setup, session }
}

const continues = (setup: StartSetup, session: string, extra: Record<string, unknown> = {}) =>
  startReadOnly({ role: "plan", brief: BRIEF, session, ...extra }, setup.ctx)

describe("a session something else moved to another model", () => {
  test("stays on it when the role would set the model the tools set before, and the binding keeps naming that one", async () => {
    const { setup, session } = await movedSession()
    const result = await continues(setup, session)
    expect(result).toMatchObject({ model: "acme/model-2", model_from: "moved", new: false })
    expect(switchesOf(setup)).toEqual([])
    expect(fakeSession(setup.service, session).model).toMatchObject(MODEL_2)
    expect(bindingHeld(setup, session)?.model).toBe("acme/model-1")
  })

  test("stays on it when another role resolves to the same model", async () => {
    const { setup, session } = await movedSession()
    const result = await continues(setup, session, { role: "other" })
    expect(result).toMatchObject({ model: "acme/model-2", model_from: "moved", role: "other" })
    expect(switchesOf(setup)).toEqual([])
    expect(bindingHeld(setup, session)).toMatchObject({ role: "other", model: "acme/model-1" })
  })

  test("stays on it for a role whose own model is the one the tools set", async () => {
    const roles = { ...ROLES, plan: { agent: "plan", policy: "read-only", model: "acme/model-1" } }
    const { setup, session } = await movedSession({ roles })
    const result = await continues(setup, session)
    expect(result).toMatchObject({ model: "acme/model-2", model_from: "moved" })
    expect(switchesOf(setup)).toEqual([])
  })

  test("stays on it for a role's choice that is the one the tools set, and keeps the choice", async () => {
    const setup = await modelSetup({ roles: ROLES })
    const { session } = await startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-2#low" }, setup.ctx)
    settle(setup)
    fakeSwitchModel(setup.service, session, MODEL_1)
    const result = await continues(setup, session)
    expect(result).toMatchObject({ model: "acme/model-1", model_from: "moved" })
    expect(switchesOf(setup)).toEqual([])
    expect(bindingHeld(setup, session)).toMatchObject({
      model: "acme/model-2#low",
      choices: { plan: "acme/model-2#low" },
    })
  })

  test("is set to the model a call names, even the one the tools set before, which is no choice as the role runs on it anyway", async () => {
    const { setup, session } = await movedSession()
    const result = await continues(setup, session, { model: "acme/model-1" })
    expect(result).toMatchObject({ model: "acme/model-1", model_from: "named" })
    expect(switchesOf(setup)).toEqual([MODEL_1])
    expect(bindingHeld(setup, session)).toMatchObject({ model: "acme/model-1" })
    expect(bindingHeld(setup, session)).not.toHaveProperty("choices")
  })

  test("is set to another model a call names, which then is the role's choice", async () => {
    const { setup, session } = await movedSession()
    const result = await continues(setup, session, { model: "acme/model-2#high" })
    expect(result).toMatchObject({ model: "acme/model-2#high", model_from: "named" })
    expect(switchesOf(setup)).toEqual([{ ...MODEL_2, variant: "high" }])
    expect(bindingHeld(setup, session)).toMatchObject({
      model: "acme/model-2#high",
      choices: { plan: "acme/model-2#high" },
    })
  })

  test("is kept when only its variant was moved", async () => {
    const setup = await modelSetup({ roles: ROLES })
    const { session } = await startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-2#low" }, setup.ctx)
    settle(setup)
    fakeSwitchModel(setup.service, session, MODEL_2)
    const result = await continues(setup, session)
    expect(result).toMatchObject({ model: "acme/model-2", model_from: "moved" })
    expect(switchesOf(setup)).toEqual([])
    expect(bindingHeld(setup, session)).toMatchObject({
      model: "acme/model-2#low",
      choices: { plan: "acme/model-2#low" },
    })
  })

  test("is set to the model it is on when that is the one named, with nothing switched", async () => {
    const { setup, session } = await movedSession()
    const result = await continues(setup, session, { model: "acme/model-2" })
    expect(result).toMatchObject({ model: "acme/model-2", model_from: "named" })
    expect(switchesOf(setup)).toEqual([])
    expect(bindingHeld(setup, session)?.model).toBe("acme/model-2")
  })

  test("is set to the model of a role that resolves to another, which the binding then names", async () => {
    const { setup, session } = await movedSession()
    const result = await continues(setup, session, { role: "deep" })
    expect(result).toMatchObject({ model: "acme/model-2#low", model_from: "role" })
    expect(switchesOf(setup)).toEqual([{ ...MODEL_2, variant: "low" }])
    expect(bindingHeld(setup, session)?.model).toBe("acme/model-2#low")
  })

  test("is set to the model of a write role that resolves to another", async () => {
    const roles = { ...ROLES, build: { agent: "build", policy: "write", model: "globex/model-1" } }
    const { setup, session } = await movedSession({ roles })
    const result = await startWrite({ role: "build", brief: BRIEF, session }, setup.ctx)
    expect(result).toMatchObject({ model: "globex/model-1", model_from: "role" })
    expect(bindingHeld(setup, session)?.model).toBe("globex/model-1")
  })

  const GONE: [string, { providerID: string; id: string; variant?: string }][] = [
    ["the service does not list", { providerID: "acme", id: "gone" }],
    ["cannot call tools", { providerID: "acme", id: "tiny" }],
    ["has not the variant", { providerID: "acme", id: "model-2", variant: "max" }],
  ]

  test.each(GONE)("is set back when the model it is on %s", async (_name, model) => {
    const { setup, session } = await movedSession()
    fakeSwitchModel(setup.service, session, model)
    const result = await continues(setup, session)
    expect(result).toMatchObject({ model: "acme/model-1", model_from: "default" })
    expect(switchesOf(setup)).toEqual([MODEL_1])
    expect(bindingHeld(setup, session)?.model).toBe("acme/model-1")
  })

  test("is set as the role resolves when its binding names no model, as an earlier version wrote it", async () => {
    const setup = await modelSetup({ roles: ROLES })
    await seedRun(setup, "ses_mine", "plan", { model: { ...MODEL_2, variant: "default" } })
    const result = await continues(setup, "ses_mine")
    expect(result).toMatchObject({ model: "acme/model-1", model_from: "default" })
    expect(switchesOf(setup)).toEqual([MODEL_1])
    expect(bindingHeld(setup, "ses_mine")?.model).toBe("acme/model-1")
  })

  test("is set as the role resolves when it is on the model the binding names", async () => {
    const setup = await modelSetup({ roles: ROLES })
    const binding = expectedBinding(setup, "plan", { model: "acme/model-2" })
    await seedRun(setup, "ses_mine", "plan", {
      model: { ...MODEL_2, variant: "default" },
      metadata: withBinding(undefined, binding),
    })
    const result = await continues(setup, "ses_mine", { role: "deep" })
    expect(result).toMatchObject({ model: "acme/model-2#low", model_from: "role" })
  })

  test("is kept by a start on a fork too: the copy has the model the source is on", async () => {
    const { setup, session } = await movedSession()
    fakeSession(setup.service, session).messages.push({
      id: `${session}:message1`,
      time: { created: setup.service.clock.now },
      type: "user",
      text: "Go.",
    })
    const result = await continues(setup, session, { fork: true })
    expect(result).toMatchObject({ model: "acme/model-2", model_from: "moved", new: true })
    expect(switchesOf(setup)).toEqual([])
    expect(bindingHeld(setup, result.session)?.model).toBe("acme/model-1")
  })
})

describe("a continued session whose setup fails halfway", () => {
  const FAILED = new Response("{}", { status: 500, headers: { "content-type": "application/json" } })

  test("is left with a binding that names no model, so the next start sets one instead of keeping the model as moved", async () => {
    const setup = await modelSetup({ roles: ROLES })
    const { session } = await startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-2#low" }, setup.ctx)
    settle(setup)
    const before = bindingHeld(setup, session)!
    // The model is switched first, and the request after it is the update that writes the binding.
    afterRequest(setup.runtime, "POST", /\/model$/, (nth) => {
      if (nth === 1) setup.service.failNext(/\/api\/session\/[^/]+$/, FAILED)
    })
    const error = await failure(continues(setup, session, { role: "other" }))
    expect(error.code).toBe("upstream_error")
    expect(switchesOf(setup)).toEqual([MODEL_1])
    expect(fakeSession(setup.service, session).model).toMatchObject(MODEL_1)

    // The first start's own mark is still there, and is taken off with the model.
    expect(before.starting).toBeDefined()
    const { model: _model, starting: _starting, ...kept } = before
    expect(bindingHeld(setup, session)).toEqual(kept)

    const next = await continues(setup, session)
    expect(next).toMatchObject({ model: "acme/model-2#low", model_from: "choice" })
    expect(switchesOf(setup)).toEqual([MODEL_1, { ...MODEL_2, variant: "low" }])
    expect(bindingHeld(setup, session)?.model).toBe("acme/model-2#low")
  })
})
