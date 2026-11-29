import { afterEach, describe, expect, test } from "bun:test"
import { failure, read } from "../service/read.testing"
import { fakeEnd, fakeModel, fakeProviderError, fakeReply, fakeSession, fakeSwitchModel } from "../service/testing"
import { writesOf } from "./control.testing"
import { cleanup } from "./git.testing"
import { readRun } from "./read.testing"
import { bindingHeld, modelSetup, settle, switchesOf } from "./start.model.testing"
import { callsOf, requestsTo, startReadOnly, startWrite, type StartSetup } from "./start.testing"

afterEach(cleanup)

const BRIEF = "Do the work."
const AFTER_TURN_MS = 1000
const MODEL_1 = { providerID: "acme", id: "model-1" }
const MODEL_2_HIGH = { providerID: "acme", id: "model-2", variant: "high" }
const ROLES = {
  plan: { agent: "plan", policy: "read-only", model: "acme/model-1" },
  build: { agent: "build", policy: "write" },
}

/** Ends the turn of `session` with `reply`, moves the clock on and lets the session be started again. */
function endTurn(setup: StartSetup, session: string, reply = "Done."): void {
  fakeReply(setup.service, session, reply)
  fakeEnd(setup.service, session, "succeeded")
  setup.service.clock.now += AFTER_TURN_MS
  settle(setup)
}

const get = (setup: StartSetup, session: string) => readRun({ method: "get", session }, setup.ctx)
const plan = (setup: StartSetup, session: string, extra: Record<string, unknown> = {}) =>
  startReadOnly({ role: "plan", brief: BRIEF, session, ...extra }, setup.ctx)

describe("a run's model, from what a caller can name to a turn that ran", () => {
  test("a caller reads what it can name, names a model for a plan, and the build that follows runs on its own", async () => {
    const setup = await modelSetup({ roles: ROLES, allowed_providers: ["acme"] })
    setup.service.state.models.push(fakeModel("model-9", { providerID: "globex" }))

    const status = await read({ method: "status" }, setup.ctx)
    expect(status.allowed_providers).toEqual(["acme"])
    expect(status.roles).toEqual([
      {
        name: "plan",
        agent: "plan",
        policy: "read-only",
        model: "acme/model-1",
        alternate: null,
        caller_model: "refuse",
      },
      { name: "build", agent: "build", policy: "write", model: null, alternate: null, caller_model: "refuse" },
    ])
    const listed = await read({ method: "models" }, setup.ctx)
    expect(listed.models!.map((model) => `${model.provider}/${model.id}`)).toEqual(["acme/model-1", "acme/model-2"])
    expect(await read({ method: "ready", role: "plan", model: "acme/model-2#high" }, setup.ctx)).toMatchObject({
      ready: true,
    })
    const refused = await read({ method: "ready", role: "plan", model: "globex/model-9" }, setup.ctx)
    expect(refused.ready).toBe(false)
    expect(refused.findings!.map((finding) => finding.code)).toEqual(["provider_not_allowed"])

    const started = await startReadOnly({ role: "plan", brief: BRIEF, model: "acme/model-2#high" }, setup.ctx)
    expect(started).toMatchObject({ model: "acme/model-2#high", model_from: "named", new: true })
    endTurn(setup, started.session, "The plan.")
    expect(await get(setup, started.session)).toMatchObject({
      state: "completed",
      result: "The plan.",
      model: "acme/model-2#high",
    })

    const again = await plan(setup, started.session)
    expect(again).toMatchObject({ model: "acme/model-2#high", model_from: "choice" })
    expect(switchesOf(setup)).toEqual([])
    endTurn(setup, started.session)

    const built = await startWrite({ role: "build", brief: BRIEF, session: started.session }, setup.ctx)
    expect(built).toMatchObject({ model: "acme/model-1", model_from: "default" })
    expect(switchesOf(setup)).toEqual([MODEL_1])
    endTurn(setup, started.session)
    const back = await plan(setup, started.session)
    expect(back).toMatchObject({ model: "acme/model-2#high", model_from: "choice" })
    expect(switchesOf(setup)).toEqual([MODEL_1, MODEL_2_HIGH])
    endTurn(setup, started.session)

    const before = structuredClone(bindingHeld(setup, started.session))
    const copy = await plan(setup, started.session, { fork: true })
    expect(copy).toMatchObject({ new: true, forked_from: started.session, model: "acme/model-2#high" })
    expect(copy.session).not.toBe(started.session)
    expect(bindingHeld(setup, copy.session)).toMatchObject({ role: "plan", model: "acme/model-2#high" })
    expect(bindingHeld(setup, started.session)).toEqual(before)
  })

  test("a run that meets a limit is continued on its role's alternate, and goes back to its own model", async () => {
    const roles = { plan: { ...ROLES.plan, alternate: "globex/model-9" } }
    const setup = await modelSetup({ roles, allowed_providers: [] })
    setup.service.state.models.push(fakeModel("model-9", { providerID: "globex" }))

    const { session } = await startReadOnly({ role: "plan", brief: BRIEF }, setup.ctx)
    fakeProviderError(setup.service, session, { type: "provider.quota", message: "Quota used up." })
    setup.service.clock.now += AFTER_TURN_MS
    settle(setup)
    expect(await get(setup, session)).toMatchObject({ state: "failed", limit: true, alternate: "globex/model-9" })

    const moved = await plan(setup, session, { model: "globex/model-9" })
    expect(moved).toMatchObject({ model: "globex/model-9", model_from: "named" })
    endTurn(setup, session)
    const finished = await get(setup, session)
    expect(finished.state).toBe("completed")
    expect(finished).not.toHaveProperty("limit")

    expect(await plan(setup, session)).toMatchObject({ model: "globex/model-9", model_from: "choice" })
    endTurn(setup, session)

    expect(await plan(setup, session, { model: "acme/model-1" })).toMatchObject({
      model: "acme/model-1",
      model_from: "named",
    })
    expect(bindingHeld(setup, session)).not.toHaveProperty("choices")
    endTurn(setup, session)
    expect(await plan(setup, session)).toMatchObject({ model: "acme/model-1", model_from: "role" })
    endTurn(setup, session)

    const writes = writesOf(setup.service).length
    const error = await failure(plan(setup, session, { model: "acme/model-2" }))
    expect(error.details).toEqual({ findings: ["provider_not_allowed"] })
    expect(writesOf(setup.service)).toHaveLength(writes)
  })

  test("a session something else moved is left on its model, unless that model is the caller's own", async () => {
    const setup = await modelSetup({ roles: { plan: ROLES.plan } })
    const { session } = await startReadOnly({ role: "plan", brief: BRIEF }, setup.ctx)
    endTurn(setup, session)
    fakeSwitchModel(setup.service, session, { providerID: "acme", id: "model-2" })
    const switches = switchesOf(setup).length

    const kept = await plan(setup, session)
    expect(kept).toMatchObject({ model: "acme/model-2", model_from: "moved" })
    expect(switchesOf(setup)).toHaveLength(switches)
    expect(bindingHeld(setup, session)?.model).toBe("acme/model-1")
    endTurn(setup, session)

    setup.ctx.options = { ...setup.ctx.options, caller_models: ["model-2"] }
    expect((await read({ method: "status" }, setup.ctx)).caller_models).toEqual(["model-2"])
    const listed = await read({ method: "models" }, setup.ctx)
    expect(listed.models!.filter((model) => model.callers_own).map((model) => model.id)).toEqual(["model-2"])

    const writes = writesOf(setup.service).length
    const error = await failure(plan(setup, session))
    expect(error.details).toEqual({ findings: ["callers_model"] })
    expect(writesOf(setup.service)).toHaveLength(writes)
    expect(fakeSession(setup.service, session).model).toMatchObject({ providerID: "acme", id: "model-2" })

    expect(await plan(setup, session, { model: "acme/model-1" })).toMatchObject({
      model: "acme/model-1",
      model_from: "named",
    })
    expect(requestsTo(setup.service, "/model").filter((request) => request.method === "POST")).toHaveLength(
      switches + 1,
    )
  })

  test("the caller's own model, answered through a speed tier, refuses a new start unless the role allows it", async () => {
    const roles = { plan: { agent: "plan", policy: "read-only", model: "acme/model-2" } }
    const setup = await modelSetup({ roles, caller_models: ["model-2-fast"] })
    setup.service.state.models.push(fakeModel("model-2-fast", { modelID: "model-2" }))

    const error = await failure(startReadOnly({ role: "plan", brief: BRIEF }, setup.ctx))
    expect(error.details).toEqual({ findings: ["callers_model"] })
    expect(setup.service.state.sessions).toEqual([])
    expect(writesOf(setup.service)).toEqual([])

    setup.ctx.options = { ...setup.ctx.options, roles: { plan: { ...roles.plan, caller_model: "allow" } } }
    const allowed = await startReadOnly({ role: "plan", brief: BRIEF }, setup.ctx)
    expect(allowed).toMatchObject({ model: "acme/model-2", model_from: "role", new: true })
    expect(callsOf(setup.service).filter((call) => call === "POST /api/session")).toHaveLength(1)
  })
})
