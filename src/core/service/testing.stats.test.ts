import { describe, expect, test } from "bun:test"
import { OpenCode, type OpenCodeClient } from "@opencode/client"
import {
  FAKE_ENDPOINT,
  createFakeService,
  fakeReply,
  fakeSession,
  fakeUsage,
  type FakeService,
  type FakeUsage,
} from "./testing"

const T = Date.UTC(2026, 2, 1)
const MINUTE = 60_000
const ACME = { providerID: "acme", id: "model-1" }
const NO_TOKENS = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }

function clientOf(service: FakeService): OpenCodeClient {
  return OpenCode.make({ baseUrl: FAKE_ENDPOINT.url, headers: FAKE_ENDPOINT.headers, fetch: service.fetch })
}

/** A session created at `at`, with `input` in its `usage` steps' tokens at the minutes after it. */
async function used(service: FakeService, at: number, steps: number[], usage: FakeUsage = {}, parentID?: string) {
  service.clock.now = at
  const { id } = await clientOf(service).session.create({ ...(parentID !== undefined && { parentID }) })
  for (const minute of steps) {
    service.clock.now = at + minute * MINUTE
    fakeUsage(service, id, { input: 1, ...usage })
  }
  return id
}

function promptAt(service: FakeService, sessionID: string, at: number): void {
  fakeSession(service, sessionID).messages.push({ id: `prompt_${at}`, time: { created: at }, type: "user", text: "go" })
}

function statsOf(service: FakeService, range: { from?: number; to?: number } = {}) {
  return clientOf(service).experimental.session.stats({ ...range, tools: "none" })
}

describe("the fake service's statistics", () => {
  test("count the steps created from the range's start up to but not including its end, with their tokens and cost", async () => {
    const service = createFakeService()
    await used(service, T, [0, 1, 2, 3], {
      input: 10,
      output: 2,
      reasoning: 3,
      cacheRead: 4,
      cacheWrite: 5,
      cost: 0.25,
    })
    const stats = await statsOf(service, { from: T + MINUTE, to: T + 3 * MINUTE })
    expect(stats).toMatchObject({
      range: { from: T + MINUTE, to: T + 3 * MINUTE },
      steps: 2,
      tokens: { input: 20, output: 4, reasoning: 6, cache: { read: 8, write: 10 } },
      cost: 0.5,
    })
  })

  test("count everything when the request leaves out a side of the range", async () => {
    const service = createFakeService()
    await used(service, T, [0, 1, 2])
    expect((await statsOf(service)).steps).toBe(3)
    expect((await statsOf(service, { from: T + MINUTE })).steps).toBe(2)
    expect((await statsOf(service, { to: T + MINUTE })).steps).toBe(1)
  })

  test("split the same by provider, model and variant, each in the order it first appears", async () => {
    const service = createFakeService()
    const id = await used(service, T, [], {})
    const steps: [FakeUsage["model"], number][] = [
      [{ ...ACME, variant: "high" }, 1],
      [{ providerID: "globex", id: "model-9" }, 2],
      [{ ...ACME, variant: "low" }, 4],
      [{ ...ACME, variant: "high" }, 8],
    ]
    steps.forEach(([model, input], index) => {
      service.clock.now = T + index * MINUTE
      fakeUsage(service, id, { model, input, cost: input })
    })
    const stats = await statsOf(service)
    expect(stats.models).toEqual([
      { model: { ...ACME, variant: "high" }, steps: 2, tokens: { ...NO_TOKENS, input: 9 }, cost: 9 },
      { model: { providerID: "globex", id: "model-9" }, steps: 1, tokens: { ...NO_TOKENS, input: 2 }, cost: 2 },
      { model: { ...ACME, variant: "low" }, steps: 1, tokens: { ...NO_TOKENS, input: 4 }, cost: 4 },
    ])
    expect(stats).toMatchObject({ steps: 4, tokens: { input: 15 }, cost: 15 })
  })

  test("count a step that ended without usage as a step with no tokens and no cost", async () => {
    const service = createFakeService()
    const id = await used(service, T, [0], { input: 5, cost: 1 })
    service.clock.now = T + MINUTE
    const refused = fakeReply(service, id, "")
    expect(refused).not.toHaveProperty("tokens")
    const stats = await statsOf(service)
    expect(stats).toMatchObject({ steps: 2, tokens: { input: 5 }, cost: 1 })
    expect(stats.models).toEqual([{ model: ACME, steps: 2, tokens: { ...NO_TOKENS, input: 5 }, cost: 1 }])
  })

  test("leave out the messages a fork copied, which are created before the fork itself, and count its own steps", async () => {
    const service = createFakeService()
    const source = await used(service, T, [0, 1])
    service.clock.now = T + 10 * MINUTE
    const fork = (await clientOf(service).session.fork({ sessionID: source })).id
    expect(fakeSession(service, fork).messages).toHaveLength(2)
    service.clock.now = T + 11 * MINUTE
    fakeUsage(service, fork, { input: 7 })
    const stats = await statsOf(service)
    expect(stats).toMatchObject({ sessions: 2, steps: 3, tokens: { input: 9 } })
    expect((await statsOf(service, { from: T + 10 * MINUTE })).sessions).toBe(1)
  })

  test("count the sessions with a prompt or a step in the range, a subagent's apart, and the prompts", async () => {
    const service = createFakeService()
    const root = await used(service, T, [0])
    await used(service, T, [1], {}, root)
    const asked = await used(service, T, [])
    promptAt(service, asked, T + 2 * MINUTE)
    promptAt(service, root, T + 3 * MINUTE)
    await used(service, T, [60])
    const stats = await statsOf(service, { from: T, to: T + 4 * MINUTE })
    expect(stats).toMatchObject({ sessions: 2, subagents: 1, prompts: 2, steps: 2 })
  })

  test("have no session to count, and no model, in a range with nothing in it", async () => {
    const service = createFakeService()
    await used(service, T, [0])
    expect(await statsOf(service, { from: T + MINUTE, to: T + 2 * MINUTE })).toMatchObject({
      sessions: 0,
      subagents: 0,
      prompts: 0,
      steps: 0,
      tokens: NO_TOKENS,
      cost: 0,
      models: [],
    })
  })

  test("do not model what no tool reads: the tools are none, and the days of activity are plain values", async () => {
    const service = createFakeService()
    await used(service, T, [0])
    expect(await statsOf(service)).toMatchObject({ tools: { mode: "none" }, activeDays: 0, streak: 0, activity: [] })
  })

  test("are refused with 404 and no body by a service that does not have them, and the request is still recorded", async () => {
    const service = createFakeService({ statsRefused: true })
    const error = await statsOf(service).then(
      () => undefined,
      (failure: unknown) => failure,
    )
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toHaveProperty("_tag")
    expect(service.requests.map((request) => request.path)).toEqual(["/api/experimental/session/stats"])
  })
})
