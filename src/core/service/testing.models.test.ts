import { describe, expect, test } from "bun:test"
import { OpenCode, type OpenCodeClient } from "@opencode/client"
import {
  FAKE_ENDPOINT,
  createFakeService,
  fakeEnd,
  fakeJob,
  fakeModel,
  fakeProviderError,
  fakeSession,
  fakeSwitchModel,
  type FakeService,
} from "./testing"

function clientOf(service: FakeService): OpenCodeClient {
  return OpenCode.make({ baseUrl: FAKE_ENDPOINT.url, headers: FAKE_ENDPOINT.headers, fetch: service.fetch })
}

const LISTED = { id: "model-1", providerID: "acme" }
const UNLISTED = { id: "model-9", providerID: "acme" }
const OTHER_PROVIDER = { id: "model-1", providerID: "other" }
const DIRECTORY = "/work/moved"
const NO_ROUTE = "provider.no-route"

/** The types of the messages a session holds, oldest first. */
function typesOf(service: FakeService, id: string): string[] {
  return fakeSession(service, id).messages.map((message) => message.type)
}

/** The end a turn that could not start leaves: failed, with the error of the service and no assistant message. */
function expectNoRoute(service: FakeService, id: string, message: string) {
  const session = fakeSession(service, id)
  expect(typesOf(service, id)).toEqual(["user", "idle"])
  expect(session.messages[1]).toMatchObject({ type: "idle", outcome: "failed", error: { type: NO_ROUTE, message } })
  expect(session.outcome).toBe("failed")
  expect(session.time.idle).toBe(service.clock.now)
  expect(service.state.active).not.toContain(id)
}

describe("the fake service's models", () => {
  test("fakeModel lists acme's model with no variants and tools unless told otherwise", () => {
    expect(fakeModel("model-1")).toMatchObject({
      id: "model-1",
      modelID: "model-1",
      providerID: "acme",
      variants: [],
      capabilities: { tools: true },
      enabled: true,
    })
  })

  test("fakeModel takes variants, a provider, another model it is, no tools and a disabled state", () => {
    expect(
      fakeModel("tiny", { providerID: "other", variants: ["low"], tools: false, modelID: "model-1", enabled: false }),
    ).toMatchObject({
      id: "tiny",
      modelID: "model-1",
      providerID: "other",
      variants: [{ id: "low" }],
      capabilities: { tools: false },
      enabled: false,
    })
  })

  test("the service lists model-1 and model-2 by default, and the first is the default model", () => {
    const service = createFakeService()
    expect(service.state.models.map((model) => model.id)).toEqual(["model-1", "model-2"])
    expect(service.state.defaultModel).toBe(service.state.models[0]!)
  })

  test("a model given to createFakeService is the only one listed", () => {
    const models = [fakeModel("tiny")]
    expect(createFakeService({ models }).state.models).toBe(models)
  })

  test("a change of model leaves a model-switched message with the model it left", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const { id } = await client.session.create({ model: LISTED })
    service.clock.now += 5
    await client.session.switchModel({ sessionID: id, model: { ...UNLISTED, variant: "low" } })
    expect(fakeSession(service, id).messages).toEqual([
      {
        id: `${id}:message1`,
        time: { created: service.clock.now },
        type: "model-switched",
        model: { ...UNLISTED, variant: "low" },
        previous: { ...LISTED, variant: "default" },
      },
    ])
    expect(fakeSession(service, id).model).toEqual({ ...UNLISTED, variant: "low" })
    expect(fakeSession(service, id).time.updated).toBe(service.clock.now)
  })

  test("the first model of a session that had none leaves a message with no previous model", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const { id } = await client.session.create()
    await client.session.switchModel({ sessionID: id, model: LISTED })
    const [message] = fakeSession(service, id).messages
    expect(message).toMatchObject({ type: "model-switched", model: { ...LISTED, variant: "default" } })
    expect(message).not.toHaveProperty("previous")
  })

  test("the same model again, with no variant or with default, changes nothing", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const { id } = await client.session.create({ model: LISTED })
    service.clock.now += 5
    await client.session.switchModel({ sessionID: id, model: LISTED })
    await client.session.switchModel({ sessionID: id, model: { ...LISTED, variant: "default" } })
    expect(fakeSession(service, id).messages).toEqual([])
    expect(fakeSession(service, id).time.updated).toBe(fakeSession(service, id).time.created)
  })

  test("another variant or another provider is another model", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const { id } = await client.session.create({ model: LISTED })
    await client.session.switchModel({ sessionID: id, model: { ...LISTED, variant: "low" } })
    await client.session.switchModel({ sessionID: id, model: OTHER_PROVIDER })
    expect(typesOf(service, id)).toEqual(["model-switched", "model-switched"])
  })

  test("fakeSwitchModel moves the session as the route does, at the clock", async () => {
    const service = createFakeService()
    const { id } = await clientOf(service).session.create({ model: LISTED })
    service.clock.now += 3
    fakeSwitchModel(service, id, UNLISTED)
    fakeSwitchModel(service, id, UNLISTED)
    const session = fakeSession(service, id)
    expect(session.model).toEqual({ ...UNLISTED, variant: "default" })
    expect(session.messages).toMatchObject([
      { type: "model-switched", time: { created: service.clock.now }, previous: { ...LISTED, variant: "default" } },
    ])
    expect(session.time.updated).toBe(service.clock.now)
  })

  test("a prompt to a session on an unlisted model is admitted and its turn ends at once as failed", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const { id } = await client.session.create({ model: UNLISTED })
    service.clock.now += 2
    const item = await client.session.prompt({ sessionID: id, text: "go" })
    expect(item).toMatchObject({ type: "user", payload: { text: "go" } })
    expectNoRoute(service, id, "Model unavailable: acme/model-9")
    expect(await client.session.active()).toEqual({})
  })

  test("a model of another provider is unlisted too", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const { id } = await client.session.create({ model: OTHER_PROVIDER })
    await client.session.prompt({ sessionID: id, text: "go" })
    expectNoRoute(service, id, "Model unavailable: other/model-1")
  })

  test("a listed model with a variant it does not list ends the turn as failed", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const { id } = await client.session.create({ model: { ...LISTED, variant: "high" } })
    await client.session.prompt({ sessionID: id, text: "go" })
    expectNoRoute(service, id, "Variant unavailable for acme/model-1: high")
  })

  test("a listed model, with a listed variant, none or default, runs a turn that stays active", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const models = [LISTED, { ...LISTED, variant: "default" }, { ...LISTED, id: "model-2", variant: "low" }]
    for (const model of models) {
      const { id } = await client.session.create({ model })
      await client.session.prompt({ sessionID: id, text: "go" })
      expect(typesOf(service, id)).toEqual(["user"])
      expect(service.state.active).toContain(id)
    }
  })

  test("a session with no model is not checked", async () => {
    const service = createFakeService({ models: [] })
    const client = clientOf(service)
    const { id } = await client.session.create()
    await client.session.prompt({ sessionID: id, text: "go" })
    expect(typesOf(service, id)).toEqual(["user"])
    expect(service.state.active).toContain(id)
  })

  test("a model added to the list can be run on", async () => {
    const service = createFakeService()
    service.state.models.push(fakeModel("model-9", { variants: ["low"] }))
    const { id } = await clientOf(service).session.create({ model: { ...UNLISTED, variant: "low" } })
    await clientOf(service).session.prompt({ sessionID: id, text: "go" })
    expect(typesOf(service, id)).toEqual(["user"])
  })

  test("a prompt that is not started is not checked until it is", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const { id } = await client.session.create({ model: UNLISTED })
    await client.session.prompt({ sessionID: id, text: "later", resume: false })
    expect(typesOf(service, id)).toEqual([])
    expect(fakeSession(service, id).inbox).toHaveLength(1)
  })

  test("a report that wakes a stopped session on an unlisted model ends the turn as failed", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const { id } = await client.session.create({ model: LISTED })
    await client.session.prompt({ sessionID: id, text: "go" })
    const job = fakeJob(service, id, "pnpm dev")
    fakeEnd(service, id, "succeeded")
    fakeSwitchModel(service, id, UNLISTED)
    service.clock.now += 4
    await client.experimental.job.cancel({ id: job.id })
    expect(typesOf(service, id)).toEqual(["user", "idle", "model-switched", "synthetic", "idle"])
    expect(fakeSession(service, id).messages.at(-1)).toMatchObject({
      type: "idle",
      outcome: "failed",
      error: { type: NO_ROUTE, message: "Model unavailable: acme/model-9" },
    })
    expect(fakeSession(service, id).outcome).toBe("failed")
    expect(service.state.active).not.toContain(id)
  })

  test("a move whose wake takes up a prompt on an unlisted model ends the turn as failed, and one with nothing else does not", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const { id } = await client.session.create({ model: UNLISTED })
    await client.session.move({ sessionID: id, directory: DIRECTORY })
    expect(typesOf(service, id)).toEqual(["location-switched", "idle"])
    expect(fakeSession(service, id).outcome).toBe("succeeded")

    await client.session.prompt({ sessionID: id, text: "later", resume: false })
    await client.session.move({ sessionID: id, directory: "/work/again" })
    expect(typesOf(service, id).slice(2)).toEqual(["location-switched", "user", "idle"])
    expect(fakeSession(service, id).outcome).toBe("failed")
    expect(service.state.active).not.toContain(id)
  })

  test("fakeProviderError leaves an assistant message that holds the error and no text, then the failed end", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const { id } = await client.session.create({ model: LISTED, agent: "plan" })
    await client.session.prompt({ sessionID: id, text: "go" })
    service.clock.now += 6
    const error = { type: "provider.refused", message: "The provider refused the request." }
    fakeProviderError(service, id, error)
    const session = fakeSession(service, id)
    expect(session.messages.slice(1)).toMatchObject([
      { type: "assistant", error, content: [], time: { created: service.clock.now, completed: service.clock.now } },
      { type: "idle", outcome: "failed", error },
    ])
    expect(session.outcome).toBe("failed")
    expect(service.state.active).not.toContain(id)
  })
})
