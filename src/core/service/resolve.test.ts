import { describe, expect, test } from "bun:test"
import type { Role } from "../role"
import type { AgentEntry, ModelEntry } from "./reply"
import { modelRefOf, resolveRole, usableModel, type ResolveInput } from "./resolve"

const agent = (fields: Partial<AgentEntry> = {}): AgentEntry => ({
  id: "plan",
  name: "plan",
  mode: "primary",
  hidden: false,
  ...fields,
})
const model = (fields: Partial<ModelEntry> = {}): ModelEntry => ({
  id: "m1",
  providerID: "acme",
  name: "m1",
  status: "active",
  capabilities: { tools: true },
  variants: [{ id: "low" }],
  ...fields,
})
const role: Role = { agent: "plan", policy: "read-only" }
const fallback = { providerID: "acme", id: "default" }

/** `resolveRole` of a role called `plan` with an agent `plan`, the model `acme/m1`, the default `fallback` and no allowed provider, unless the input says otherwise. */
const resolve = (input: Partial<ResolveInput> = {}) =>
  resolveRole({
    name: "plan",
    role,
    agents: [agent()],
    models: [model()],
    fallback,
    allowedProviders: [],
    callerModels: [],
    ...input,
  })
const codes = (resolved: { findings: { code: string }[] }) => resolved.findings.map((finding) => finding.code)

describe("resolveRole: the agent", () => {
  test("a missing agent is a finding, and the model still resolves", () => {
    const resolved = resolve({ agents: [], models: [] })
    expect(resolved.agent).toBeUndefined()
    expect(codes(resolved)).toEqual(["agent_missing"])
    expect(resolved.model).toEqual(fallback)
  })

  test("a subagent is not primary, and `all` is", () => {
    expect(codes(resolve({ agents: [agent({ mode: "subagent" })], models: [] }))).toEqual(["agent_not_primary"])
    expect(resolve({ agents: [agent({ mode: "all" })], models: [] }).findings).toEqual([])
  })

  test("a hidden agent is a finding, after the mode's", () => {
    const resolved = resolve({ agents: [agent({ mode: "subagent", hidden: true })], models: [] })
    expect(codes(resolved)).toEqual(["agent_not_primary", "agent_hidden"])
  })
})

describe("resolveRole: the model", () => {
  test("the role's model wins, with its variant", () => {
    const resolved = resolve({ role: { ...role, model: "acme/m1#low" } })
    expect(resolved.findings).toEqual([])
    expect(resolved.model).toEqual({ providerID: "acme", id: "m1", variant: "low" })
    expect(resolved.source).toBe("role")
    expect(resolved.agent?.id).toBe("plan")
  })

  test("a model the service does not list is a finding with no model", () => {
    const resolved = resolve({ role: { ...role, model: "acme/other" } })
    expect(codes(resolved)).toEqual(["model_unavailable"])
    expect(resolved.findings[0]!.message).toBe(
      "Role plan's model acme/other is not a model the service can use here; method models lists a provider's.",
    )
    expect(resolved.model).toBeUndefined()
    expect(resolved.source).toBeUndefined()
  })

  test("an unknown variant is a finding, and the model stays with its source", () => {
    const resolved = resolve({ role: { ...role, model: "acme/m1#high" } })
    expect(codes(resolved)).toEqual(["variant_unavailable"])
    expect(resolved.model).toMatchObject({ id: "m1", variant: "high" })
    expect(resolved.source).toBe("role")
  })

  test("the agent's own model is used when the role names none and the service lists it", () => {
    const own = { providerID: "acme", id: "m1" }
    const resolved = resolve({ agents: [agent({ model: own })] })
    expect(resolved.model).toEqual(own)
    expect(resolved.source).toBe("agent")
    expect(resolved.findings).toEqual([])
  })

  test("an agent's model the service does not list gives way to the default", () => {
    const resolved = resolve({ agents: [agent({ model: { providerID: "x", id: "y" } })] })
    expect(resolved.model).toEqual(fallback)
    expect(resolved.source).toBe("default")
  })

  test("with no model anywhere, a run cannot start", () => {
    const resolved = resolve({ models: [], fallback: undefined })
    expect(codes(resolved)).toEqual(["no_model"])
    expect(resolved.model).toBeUndefined()
    expect(resolved.source).toBeUndefined()
  })
})

describe("resolveRole: a model a caller names", () => {
  const named = { providerID: "acme", id: "m1", variant: "low" }

  test("comes first, when its provider is allowed", () => {
    const resolved = resolve({ named, allowedProviders: ["acme"], role: { ...role, model: "acme/other" } })
    expect(resolved.findings).toEqual([])
    expect(resolved.model).toEqual(named)
    expect(resolved.source).toBe("named")
  })

  test("is refused for a provider that is not allowed, naming the allowed ones, with no further finding and no model", () => {
    const resolved = resolve({ named: { providerID: "acme", id: "gone" }, allowedProviders: ["globex", "acme\nx"] })
    expect(resolved.findings).toEqual([
      {
        code: "provider_not_allowed",
        message:
          "Model acme/gone is from a provider a caller cannot name a model of here: the allowed_providers setting holds globex, acme x. Method models without a provider lists what can be named.",
      },
    ])
    expect(resolved.model).toBeUndefined()
    expect(resolved.source).toBeUndefined()
  })

  test("says none when no provider is allowed", () => {
    expect(resolve({ named }).findings[0]!.message).toContain("setting holds none.")
  })

  test("is allowed without its provider being allowed when it is the role's model, whatever the variant", () => {
    const resolved = resolve({ named: { ...named, variant: undefined }, role: { ...role, model: "acme/m1#low" } })
    expect(resolved.findings).toEqual([])
    expect(resolved.source).toBe("named")
  })

  test("is allowed without its provider being allowed when it is the role's alternate, with another variant", () => {
    const resolved = resolve({ named: { ...named, variant: "low" }, role: { ...role, alternate: "acme/m1#high" } })
    expect(resolved.findings).toEqual([])
    expect(resolved.model).toEqual({ ...named, variant: "low" })
  })

  test("is not allowed by the role's model when only the provider is the same", () => {
    const resolved = resolve({ named, role: { ...role, model: "acme/other" } })
    expect(codes(resolved)).toEqual(["provider_not_allowed"])
  })

  test("a model the service does not list is a finding with no model", () => {
    const resolved = resolve({ named: { providerID: "acme", id: "gone" }, allowedProviders: ["acme"] })
    expect(resolved.findings).toEqual([
      {
        code: "model_unavailable",
        message: "Model acme/gone is not a model the service can use here; method models lists a provider's.",
      },
    ])
    expect(resolved.model).toBeUndefined()
  })

  test("an unknown variant is a finding, and the model stays", () => {
    const resolved = resolve({ named: { ...named, variant: "max" }, allowedProviders: ["acme"] })
    expect(codes(resolved)).toEqual(["variant_unavailable"])
    expect(resolved.model).toMatchObject({ id: "m1", variant: "max" })
    expect(resolved.source).toBe("named")
  })
})

describe("resolveRole: the role's choice", () => {
  const choice = { providerID: "acme", id: "m1", variant: "low" }
  const gone = { providerID: "acme", id: "gone" }
  const allowed = { allowedProviders: ["acme"] }

  test("comes before the role's model, when it passes the checks of a named one", () => {
    const resolved = resolve({ choice, ...allowed, role: { ...role, model: "acme/other" } })
    expect(resolved.findings).toEqual([])
    expect(resolved.model).toEqual(choice)
    expect(resolved.source).toBe("choice")
    expect(resolved.dropped).toBeUndefined()
  })

  test("gives way to a named model, which is not checked against it", () => {
    const named = { providerID: "acme", id: "m1" }
    const resolved = resolve({ named, choice: { providerID: "globex", id: "gone" }, ...allowed })
    expect(resolved.model).toEqual(named)
    expect(resolved.source).toBe("named")
    expect(resolved.dropped).toBeUndefined()
  })

  test("is allowed without its provider being allowed when it is the role's model or alternate", () => {
    expect(resolve({ choice, role: { ...role, model: "acme/m1#high" } }).source).toBe("choice")
    expect(resolve({ choice, role: { ...role, alternate: "acme/m1" } }).source).toBe("choice")
  })

  test("is dropped, with no finding, when its provider is no longer allowed", () => {
    const resolved = resolve({ choice, allowedProviders: ["globex"] })
    expect(resolved.findings).toEqual([])
    expect(resolved.dropped).toEqual(choice)
    expect(resolved.model).toEqual(fallback)
    expect(resolved.source).toBe("default")
  })

  test("is dropped when the service no longer lists it, and the role's model applies", () => {
    const resolved = resolve({ choice: gone, ...allowed, role: { ...role, model: "acme/m1" } })
    expect(resolved.findings).toEqual([])
    expect(resolved.dropped).toEqual(gone)
    expect(resolved.model).toEqual({ providerID: "acme", id: "m1" })
    expect(resolved.source).toBe("role")
  })

  test("is dropped when it cannot call tools", () => {
    const tiny = model({ id: "tiny", capabilities: { tools: false } })
    const resolved = resolve({ models: [model(), tiny], choice: { providerID: "acme", id: "tiny" }, ...allowed })
    expect(resolved.findings).toEqual([])
    expect(resolved.dropped).toEqual({ providerID: "acme", id: "tiny" })
    expect(resolved.source).toBe("default")
  })

  test("is dropped when the model has not its variant", () => {
    const own = { providerID: "acme", id: "m1" }
    const resolved = resolve({ choice: { ...own, variant: "max" }, ...allowed, agents: [agent({ model: own })] })
    expect(resolved.findings).toEqual([])
    expect(resolved.dropped).toMatchObject({ variant: "max" })
    expect(resolved.source).toBe("agent")
  })

  test("is dropped, and the findings that follow are the role's own", () => {
    const resolved = resolve({ choice: gone, ...allowed, role: { ...role, model: "acme/other" } })
    expect(codes(resolved)).toEqual(["model_unavailable"])
    expect(resolved.dropped).toEqual(gone)
    expect(resolved.model).toBeUndefined()
  })

  test("is dropped before a run with no model anywhere is refused", () => {
    const resolved = resolve({ models: [], choice, ...allowed, fallback: undefined })
    expect(codes(resolved)).toEqual(["no_model"])
    expect(resolved.dropped).toEqual(choice)
  })
})

describe("usableModel", () => {
  const listed = [model({ variants: [{ id: "low" }] }), model({ id: "tiny", capabilities: { tools: false } })]
  const usable = (ref: { providerID: string; id: string; variant?: string }) => usableModel(listed, ref)

  test("is true for a listed model that can call tools, with no variant, `default` or one of its own", () => {
    expect(usable({ providerID: "acme", id: "m1" })).toBe(true)
    expect(usable({ providerID: "acme", id: "m1", variant: "default" })).toBe(true)
    expect(usable({ providerID: "acme", id: "m1", variant: "low" })).toBe(true)
  })

  test("is false for a model not listed, one that cannot call tools and a variant the model lacks", () => {
    expect(usable({ providerID: "acme", id: "gone" })).toBe(false)
    expect(usable({ providerID: "globex", id: "m1" })).toBe(false)
    expect(usable({ providerID: "acme", id: "tiny" })).toBe(false)
    expect(usable({ providerID: "acme", id: "m1", variant: "max" })).toBe(false)
  })
})

describe("resolveRole: a model that cannot call tools", () => {
  const tiny = model({ id: "tiny", capabilities: { tools: false } })
  const message = (whose: string) => `${whose} model acme/tiny cannot call tools, which a run needs.`

  test("is refused when named", () => {
    const resolved = resolve({ models: [tiny], named: { providerID: "acme", id: "tiny" }, allowedProviders: ["acme"] })
    expect(resolved.findings).toEqual([{ code: "model_no_tools", message: message("The named") }])
    expect(resolved.model).toBeUndefined()
    expect(resolved.source).toBeUndefined()
  })

  test("is refused as the role's", () => {
    const resolved = resolve({ models: [tiny], role: { ...role, model: "acme/tiny" } })
    expect(resolved.findings).toEqual([{ code: "model_no_tools", message: message("Role plan's") }])
    expect(resolved.model).toBeUndefined()
  })

  test("is refused as the agent's own", () => {
    const resolved = resolve({ models: [tiny], agents: [agent({ model: { providerID: "acme", id: "tiny" } })] })
    expect(resolved.findings).toEqual([{ code: "model_no_tools", message: message("Role plan's agent's own") }])
  })

  test("is refused as the service's default, when the list holds it", () => {
    const resolved = resolve({ models: [tiny], fallback: { providerID: "acme", id: "tiny" } })
    expect(resolved.findings).toEqual([{ code: "model_no_tools", message: message("The service's default") }])
  })

  test("a default the list does not hold is not checked", () => {
    const resolved = resolve({ models: [tiny] })
    expect(resolved.findings).toEqual([])
    expect(resolved.model).toEqual(fallback)
    expect(resolved.source).toBe("default")
  })

  test("is found before the variant", () => {
    const withVariant = model({ id: "tiny", capabilities: { tools: false }, variants: [] })
    const resolved = resolve({ models: [withVariant], role: { ...role, model: "acme/tiny#high" } })
    expect(codes(resolved)).toEqual(["model_no_tools"])
  })
})

describe("resolveRole: the order of findings", () => {
  test("the agent's come first, then the model's", () => {
    const resolved = resolve({
      agents: [agent({ mode: "subagent", hidden: true })],
      named: { providerID: "globex", id: "m1" },
    })
    expect(codes(resolved)).toEqual(["agent_not_primary", "agent_hidden", "provider_not_allowed"])
  })
})

describe("resolveRole: the caller's own model", () => {
  const callers = { callerModels: ["acme/m1"] }
  const message = (whose: string) =>
    `${whose} model acme/m1 is a model the caller of this run answers with, so the caller would check its own work; name another model with the model argument, or the role needs caller_model: allow.`

  test("is refused as a named model, with no model", () => {
    const resolved = resolve({ ...callers, named: { providerID: "acme", id: "m1" }, allowedProviders: ["acme"] })
    expect(resolved.findings).toEqual([{ code: "callers_model", message: message("The named") }])
    expect(resolved.model).toBeUndefined()
    expect(resolved.source).toBeUndefined()
  })

  test("is refused as the role's", () => {
    const resolved = resolve({ ...callers, role: { ...role, model: "acme/m1#low" } })
    expect(resolved.findings).toEqual([{ code: "callers_model", message: message("Role plan's") }])
    expect(resolved.model).toBeUndefined()
    expect(resolved.source).toBeUndefined()
  })

  test("is refused as the agent's own", () => {
    const resolved = resolve({ ...callers, agents: [agent({ model: { providerID: "acme", id: "m1" } })] })
    expect(resolved.findings).toEqual([{ code: "callers_model", message: message("Role plan's agent's own") }])
  })

  test("is refused as the service's default", () => {
    const resolved = resolve({ ...callers, fallback: { providerID: "acme", id: "m1" } })
    expect(resolved.findings).toEqual([{ code: "callers_model", message: message("The service's default") }])
  })

  test("is let through when the role allows it", () => {
    const resolved = resolve({ ...callers, role: { ...role, model: "acme/m1", allowsCallerModel: true } })
    expect(resolved.findings).toEqual([])
    expect(resolved.source).toBe("role")
  })

  test("is let through when no caller model is known", () => {
    expect(resolve({ role: { ...role, model: "acme/m1" } }).findings).toEqual([])
  })

  test("is not found in another model", () => {
    const resolved = resolve({ callerModels: ["acme/m2"], role: { ...role, model: "acme/m1" } })
    expect(resolved.findings).toEqual([])
  })

  test("a choice that is the caller's own is dropped, with no finding, and the role's own applies", () => {
    const other = model({ id: "m2" })
    const resolved = resolve({
      ...callers,
      models: [model(), other],
      choice: { providerID: "acme", id: "m1" },
      allowedProviders: ["acme"],
      role: { ...role, model: "acme/m2" },
    })
    expect(resolved.findings).toEqual([])
    expect(resolved.dropped).toEqual({ providerID: "acme", id: "m1" })
    expect(resolved.model).toEqual({ providerID: "acme", id: "m2" })
    expect(resolved.source).toBe("role")
  })

  test("a dropped choice is followed by the finding when the role's own is the caller's too", () => {
    const resolved = resolve({
      ...callers,
      choice: { providerID: "acme", id: "m1" },
      allowedProviders: ["acme"],
      role: { ...role, model: "acme/m1" },
    })
    expect(codes(resolved)).toEqual(["callers_model"])
    expect(resolved.dropped).toEqual({ providerID: "acme", id: "m1" })
    expect(resolved.model).toBeUndefined()
  })

  test("a model the service does not list is unavailable, not the caller's", () => {
    const resolved = resolve({ callerModels: ["acme/gone"], role: { ...role, model: "acme/gone" } })
    expect(codes(resolved)).toEqual(["model_unavailable"])
  })

  test("a variant the model lacks is found before the caller's", () => {
    const resolved = resolve({ ...callers, role: { ...role, model: "acme/m1#max" } })
    expect(codes(resolved)).toEqual(["variant_unavailable"])
  })

  test("a model that cannot call tools is found before the caller's", () => {
    const tiny = model({ id: "tiny", capabilities: { tools: false } })
    const resolved = resolve({ callerModels: ["tiny"], models: [tiny], role: { ...role, model: "acme/tiny" } })
    expect(codes(resolved)).toEqual(["model_no_tools"])
  })

  test("the agent's findings come first", () => {
    const resolved = resolve({
      ...callers,
      agents: [agent({ mode: "subagent" })],
      role: { ...role, model: "acme/m1" },
    })
    expect(codes(resolved)).toEqual(["agent_not_primary", "callers_model"])
  })
})

describe("modelRefOf", () => {
  test("reads a model as OpenCode writes one", () => {
    expect(modelRefOf("acme/m1")).toEqual({ providerID: "acme", id: "m1" })
    expect(modelRefOf(" acme/group/m1#high ")).toEqual({ providerID: "acme", id: "group/m1", variant: "high" })
  })

  test.each(["m1", "acme/", "/m1", "acme/m1#", "acme /m1", ""])("refuses %j", (text) => {
    expect(modelRefOf(text)).toBeUndefined()
  })
})
