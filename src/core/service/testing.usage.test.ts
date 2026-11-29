import { describe, expect, test } from "bun:test"
import { OpenCode, type OpenCodeClient } from "@opencode/client"
import {
  FAKE_ENDPOINT,
  createFakeService,
  fakeArchive,
  fakeReply,
  fakeSession,
  fakeUsage,
  type FakeService,
} from "./testing"

function clientOf(service: FakeService): OpenCodeClient {
  return OpenCode.make({ baseUrl: FAKE_ENDPOINT.url, headers: FAKE_ENDPOINT.headers, fetch: service.fetch })
}

async function created(service: FakeService, input: Parameters<OpenCodeClient["session"]["create"]>[0] = {}) {
  return (await clientOf(service).session.create(input)).id
}

describe("fakeUsage", () => {
  test("adds a completed assistant message with no content that carries the tokens and the cost, at the clock", async () => {
    const service = createFakeService()
    const id = await created(service, { agent: "build", model: { providerID: "acme", id: "model-1" } })
    service.clock.now += 9
    const message = fakeUsage(service, id, {
      input: 10,
      output: 20,
      reasoning: 3,
      cacheRead: 40,
      cacheWrite: 5,
      cost: 0.25,
    })
    expect(message).toMatchObject({
      type: "assistant",
      agent: "build",
      model: { providerID: "acme", id: "model-1", variant: "default" },
      content: [],
      time: { created: service.clock.now, completed: service.clock.now },
      tokens: { input: 10, output: 20, reasoning: 3, cache: { read: 40, write: 5 } },
      cost: 0.25,
    })
    expect(fakeSession(service, id).messages.at(-1)).toBe(message)
    expect((await clientOf(service).message.list({ sessionID: id })).data[0]).toEqual(message)
  })

  test("takes the parts left out as 0 and the cost left out as 0", async () => {
    const service = createFakeService()
    const id = await created(service)
    const message = fakeUsage(service, id, { output: 7 })
    expect(message.tokens).toEqual({ input: 0, output: 7, reasoning: 0, cache: { read: 0, write: 0 } })
    expect(message.cost).toBe(0)
  })

  test("is written as every played assistant message is, unless a model or an agent is given", async () => {
    const service = createFakeService()
    const id = await created(service)
    const played = fakeReply(service, id, "Done.")
    const plain = fakeUsage(service, id, {})
    expect([plain.agent, plain.model]).toEqual([played.agent, played.model])
    const other = fakeUsage(service, id, {
      agent: "scout",
      model: { providerID: "acme", id: "model-2", variant: "high" },
    })
    expect(other).toMatchObject({ agent: "scout", model: { providerID: "acme", id: "model-2", variant: "high" } })
  })

  test("adds to the session's totals with each message and moves its update to the clock", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const id = await created(service)
    service.clock.now += 5
    fakeUsage(service, id, { input: 10, output: 1, cacheRead: 100, cost: 0.5 })
    service.clock.now += 5
    fakeUsage(service, id, { input: 2, reasoning: 4, cacheWrite: 8, cost: 0.25 })
    expect(await client.session.get({ sessionID: id })).toMatchObject({
      tokens: { input: 12, output: 1, reasoning: 4, cache: { read: 100, write: 8 } },
      cost: 0.75,
      time: { updated: service.clock.now },
    })
  })

  test("leaves a reply the helpers of a played turn wrote with no usage and the session's totals as they were", async () => {
    const service = createFakeService()
    const id = await created(service)
    const reply = fakeReply(service, id, "Done.")
    expect(reply).not.toHaveProperty("tokens")
    expect(reply).not.toHaveProperty("cost")
    expect(fakeSession(service, id)).toMatchObject({ cost: 0, tokens: { input: 0, cache: { read: 0 } } })
  })

  test("is refused for a session the service does not hold", () => {
    expect(() => fakeUsage(createFakeService(), "ses_none", {})).toThrow("The fake service holds no session ses_none")
  })
})

describe("fakeArchive", () => {
  test("sets the archived time and the update to the clock, which the service lists as archived", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const id = await created(service)
    const kept = await created(service)
    service.clock.now += 30
    fakeArchive(service, id)
    expect(await client.session.get({ sessionID: id })).toMatchObject({
      time: { archived: service.clock.now, updated: service.clock.now },
    })
    expect(fakeSession(service, kept).time).not.toHaveProperty("archived")
    expect((await client.session.list({ archived: true })).data.map((session) => session.id)).toEqual([id])
  })
})
