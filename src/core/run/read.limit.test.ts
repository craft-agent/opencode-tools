import { describe, expect, test } from "bun:test"
import { fakeChild, fakeEnd, fakeProviderError, fakeReply, fakeRetry, type FakeService } from "../service/testing"
import { RETRY_HANDBACK_ATTEMPT, isLimit } from "./read.retry"
import { runStateOutput } from "./read.schemas"
import { boundRun, readRun, runSetup, type RunSetup } from "./read.testing"

const ID = "ses_run"
const ALTERNATE = "acme/model-2#high"
const ROLES = { plan: { agent: "plan", policy: "read-only", model: "acme/model-1", alternate: ALTERNATE } }
const QUOTA = { type: "provider.quota", message: "Quota used up." }
const RATE = { type: "provider.rate-limit", message: "Slow down." }

/** A setup whose settings configure `ROLES`, unless `roles` says otherwise. */
function setupWith(roles: Record<string, unknown> = ROLES, waitSeconds?: number): RunSetup {
  const setup = runSetup({ waitSeconds })
  setup.ctx.options = { ...setup.ctx.options, roles } as typeof setup.ctx.options
  return setup
}

/** A run whose turn has just begun: busy, and in the active set. */
function begun(service: FakeService, overrides: Parameters<typeof boundRun>[2] = {}) {
  return boundRun(service, ID, { busy: service.clock.now, active: true, ...overrides })
}

/** A run whose newest turn failed with `error`. */
function failedWith(
  setup: RunSetup,
  error: { type: string; message: string },
  overrides: Parameters<typeof boundRun>[2] = {},
) {
  begun(setup.service, overrides)
  fakeProviderError(setup.service, ID, error)
}

const get = (setup: RunSetup) => readRun({ method: "get", session: ID }, setup.ctx)
const wait = (setup: RunSetup) => readRun({ method: "wait", session: ID }, setup.ctx)

describe("get: a run that failed for a limit", () => {
  test.each([QUOTA, RATE, { type: "provider.usage-limit", message: "x" }, { type: "Provider.Quota", message: "x" }])(
    "says `limit` and names the role's alternate for $type",
    async (error) => {
      const setup = setupWith()
      failedWith(setup, error)
      const result = await get(setup)
      expect(result).toMatchObject({ state: "failed", limit: true, alternate: ALTERNATE, error: { type: error.type } })
    },
  )

  test.each([
    { type: "provider.no-route", message: "Model unavailable: acme/model-1" },
    { type: "provider.auth", message: "Login refused." },
    { type: "tool.rate-limit", message: "Not the provider's." },
    { type: "network.quota", message: "Not the provider's." },
    { type: "provider.error", message: "A rate limit, in words." },
  ])("says neither `limit` nor `alternate` for $type", async (error) => {
    const setup = setupWith()
    failedWith(setup, error)
    const result = await get(setup)
    expect(result.state).toBe("failed")
    expect(result).not.toHaveProperty("limit")
    expect(result).not.toHaveProperty("alternate")
  })

  test("says `limit` alone for a role that has no alternate", async () => {
    const setup = setupWith({ plan: { agent: "plan", policy: "read-only", model: "acme/model-1" } })
    failedWith(setup, QUOTA)
    const result = await get(setup)
    expect(result.limit).toBe(true)
    expect(result).not.toHaveProperty("alternate")
  })

  test("says `limit` alone for a role that is no longer configured", async () => {
    const setup = setupWith()
    failedWith(setup, QUOTA, { role: "retired" })
    const result = await get(setup)
    expect(result.limit).toBe(true)
    expect(result).not.toHaveProperty("alternate")
  })

  test("says `limit` alone when the session is on the alternate already, whatever way it is written", async () => {
    for (const [alternate, variant] of [
      [ALTERNATE, "high"],
      ["acme/model-2", "default"],
      ["acme/model-2#default", "default"],
    ]) {
      const setup = setupWith({ plan: { agent: "plan", policy: "read-only", alternate } })
      failedWith(setup, QUOTA, { model: { providerID: "acme", id: "model-2", variant } })
      const result = await get(setup)
      expect(result.limit).toBe(true)
      expect(result).not.toHaveProperty("alternate")
    }
  })

  test("names the alternate when the session is on the same model with another variant", async () => {
    const setup = setupWith()
    failedWith(setup, QUOTA, { model: { providerID: "acme", id: "model-2", variant: "low" } })
    expect(await get(setup)).toMatchObject({ limit: true, alternate: ALTERNATE })
  })

  test("says `limit` alone for an alternate too long to be given whole", async () => {
    const setup = setupWith({ plan: { agent: "plan", policy: "read-only", alternate: `acme/${"m".repeat(500)}` } })
    failedWith(setup, QUOTA)
    const result = await get(setup)
    expect(result.limit).toBe(true)
    expect(result).not.toHaveProperty("alternate")
  })

  test("takes the alternate from the settings as they are now", async () => {
    const setup = setupWith()
    failedWith(setup, QUOTA)
    setup.ctx.options = {
      ...setup.ctx.options,
      roles: { plan: { agent: "plan", policy: "read-only", alternate: "acme/model-2" } },
    } as typeof setup.ctx.options
    expect(await get(setup)).toMatchObject({ limit: true, alternate: "acme/model-2" })
  })

  test("with no roles configured, the default roles have no alternate", async () => {
    const setup = runSetup()
    failedWith(setup, QUOTA)
    const result = await get(setup)
    expect(result.limit).toBe(true)
    expect(result).not.toHaveProperty("alternate")
  })

  test("is not said of a run that ended well", async () => {
    const setup = setupWith()
    begun(setup.service)
    fakeReply(setup.service, ID, "done")
    fakeEnd(setup.service, ID, "succeeded")
    const result = await get(setup)
    expect(result.state).toBe("completed")
    expect(result).not.toHaveProperty("limit")
  })
})

describe("get: a run that keeps retrying for a limit", () => {
  test("says `limit` and names the alternate when its own session retries on a rate limit", async () => {
    const setup = setupWith()
    begun(setup.service)
    fakeReply(setup.service, ID, "step one")
    fakeRetry(setup.service, ID, { attempt: 1, at: 5, error: RATE })
    expect(await get(setup)).toMatchObject({
      state: "running",
      retry: { attempt: 1, error: RATE },
      limit: true,
      alternate: ALTERNATE,
    })
  })

  test("says neither when its own session retries for something else", async () => {
    const setup = setupWith()
    begun(setup.service)
    fakeReply(setup.service, ID, "step one")
    fakeRetry(setup.service, ID, { attempt: 1, at: 5, error: { type: "provider.overloaded", message: "busy" } })
    const result = await get(setup)
    expect(result).toMatchObject({ state: "running", retry: { attempt: 1 } })
    expect(result).not.toHaveProperty("limit")
    expect(result).not.toHaveProperty("alternate")
  })

  test("says neither when a subagent is the one retrying for a limit, which the run's model does not cure", async () => {
    const setup = setupWith()
    begun(setup.service)
    fakeReply(setup.service, ID, "step one")
    const sub = fakeChild(setup.service, ID)
    fakeReply(setup.service, sub.id, "sub step")
    fakeRetry(setup.service, sub.id, { attempt: 1, at: 5, error: RATE })
    const result = await get(setup)
    expect(result).toMatchObject({ state: "running", retry: { attempt: 1, error: RATE } })
    expect(result).not.toHaveProperty("limit")
    expect(result).not.toHaveProperty("alternate")
  })

  test("says neither when the run's own session retries for something else while a subagent retries for a limit", async () => {
    const setup = setupWith()
    begun(setup.service)
    fakeReply(setup.service, ID, "step one")
    fakeRetry(setup.service, ID, { attempt: 1, at: 5, error: { type: "provider.overloaded", message: "busy" } })
    const sub = fakeChild(setup.service, ID)
    fakeReply(setup.service, sub.id, "sub step")
    fakeRetry(setup.service, sub.id, { attempt: 1, at: 9, error: RATE })
    const result = await get(setup)
    expect(result.state).toBe("running")
    expect(result).not.toHaveProperty("limit")
    expect(result).not.toHaveProperty("alternate")
  })

  test("is the run's own limit when both it and a subagent retry", async () => {
    const setup = setupWith()
    begun(setup.service)
    fakeReply(setup.service, ID, "step one")
    fakeRetry(setup.service, ID, { attempt: 1, at: 5, error: RATE })
    const sub = fakeChild(setup.service, ID)
    fakeReply(setup.service, sub.id, "sub step")
    fakeRetry(setup.service, sub.id, { attempt: RETRY_HANDBACK_ATTEMPT, at: 9, error: QUOTA })
    expect(await get(setup)).toMatchObject({ limit: true, alternate: ALTERNATE })
  })
})

describe("wait: a run that met a limit", () => {
  test("hands a run back that retries for a limit, with `limit` and `alternate`", async () => {
    const setup = setupWith()
    begun(setup.service)
    fakeReply(setup.service, ID, "step one")
    fakeRetry(setup.service, ID, { attempt: 1, at: 5, error: RATE })
    expect(await wait(setup)).toMatchObject({
      method: "wait",
      state: "running",
      timed_out: false,
      retry: { attempt: 1, error: RATE },
      limit: true,
      alternate: ALTERNATE,
    })
  })

  test("returns a failed run with `limit` and `alternate`", async () => {
    const setup = setupWith()
    failedWith(setup, QUOTA)
    expect(await wait(setup)).toMatchObject({ method: "wait", state: "failed", limit: true, alternate: ALTERNATE })
  })

  test("hands back a subagent's retry without them", async () => {
    const setup = setupWith()
    begun(setup.service)
    fakeReply(setup.service, ID, "step one")
    const sub = fakeChild(setup.service, ID)
    fakeReply(setup.service, sub.id, "sub step")
    fakeRetry(setup.service, sub.id, { attempt: 1, at: 5, error: RATE })
    const result = await wait(setup)
    expect(result).toMatchObject({ state: "running", timed_out: false, retry: { attempt: 1 } })
    expect(result).not.toHaveProperty("limit")
    expect(result).not.toHaveProperty("alternate")
  })
})

describe("what the reads of a run give", () => {
  test("`limit` and `alternate` are part of the run summaries other tools return", () => {
    expect(Object.keys(runStateOutput.shape)).toEqual(expect.arrayContaining(["limit", "alternate"]))
  })

  test("isLimit tells a limit by the provider's type alone", () => {
    const limits = [
      "provider.rate-limit",
      "provider.ratelimit",
      "provider.rate_limit",
      "PROVIDER.Rate-Limit",
      "provider.quota",
      "provider.quota_exceeded",
      "provider.limit",
      "provider.usage-limit",
      "provider.free-limit",
    ]
    for (const type of limits) expect(isLimit({ type })).toBe(true)
    const others = [
      "provider.auth",
      "provider.overloaded",
      "provider.moderated",
      "provider.generate-failed",
      "provider.no-route",
      "rate-limit",
      "tool.limit",
      "providerlimit",
    ]
    for (const type of others) expect(isLimit({ type })).toBe(false)
  })
})
