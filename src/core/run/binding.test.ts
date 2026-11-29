import { describe, expect, test } from "bun:test"
import { MAX_ROLES } from "../role"
import { MAX_MODEL_TEXT } from "../service/schemas"
import {
  BINDING_KEY,
  STARTING_MS,
  bindingOf,
  choiceOf,
  isStarting,
  sameBinding,
  unmarked,
  withBinding,
  withMoved,
  type Binding,
} from "./binding"

const binding: Binding = { v: 1, caller: "c1", role: "plan", repository: "/repo/.git", branch: "main" }
const marked: Binding = { ...binding, starting: { at: 1000, token: "t1" } }
const moved: Binding = { ...binding, moved: 2000 }
const chosen: Binding = {
  ...binding,
  choices: { plan: "acme/model-2", build: "globex/model-1#high" },
  model: "acme/model-2",
}

describe("withBinding and bindingOf", () => {
  test("round trip, with and without a mark, a move and on a detached HEAD", () => {
    for (const each of [
      binding,
      marked,
      moved,
      { ...marked, moved: 2000 },
      { ...binding, branch: null },
      { ...marked, branch: null },
    ]) {
      expect(bindingOf(withBinding(undefined, each))).toEqual(each)
    }
  })

  test("writes `starting` and `moved` only when there is one, and a detached branch as null", () => {
    expect(withBinding(undefined, binding)[BINDING_KEY]).toEqual(binding)
    expect(Object.keys(withBinding(undefined, binding)[BINDING_KEY] as object)).not.toContain("starting")
    expect(Object.keys(withBinding(undefined, binding)[BINDING_KEY] as object)).not.toContain("moved")
    expect((withBinding(undefined, moved)[BINDING_KEY] as { moved: unknown }).moved).toBe(2000)
    expect((withBinding(undefined, { ...binding, branch: null })[BINDING_KEY] as { branch: unknown }).branch).toBeNull()
  })

  test("keeps the other keys and replaces an earlier binding", () => {
    const other = { theme: { dark: true }, list: [1, "a"] }
    const written = withBinding({ ...other, [BINDING_KEY]: { old: true } }, binding)
    expect(written).toEqual({ ...other, [BINDING_KEY]: binding })
    expect(withBinding(other, marked)).toMatchObject(other)
  })

  test("does not change the metadata it is given", () => {
    const metadata = { a: 1 }
    withBinding(metadata, binding)
    expect(metadata).toEqual({ a: 1 })
  })

  test("round trips the choices and the model the tools last set", () => {
    for (const each of [chosen, { ...chosen, model: "acme/model-1#high" }, { ...marked, ...chosen, moved: 2000 }]) {
      expect(bindingOf(withBinding(undefined, each))).toEqual(each)
    }
  })

  test("writes `choices` and `model` only when there are some, as a copy", () => {
    const keys = (value: Binding) => Object.keys(withBinding(undefined, value)[BINDING_KEY] as object)
    expect(keys(binding)).not.toContain("choices")
    expect(keys(binding)).not.toContain("model")
    expect(keys({ ...binding, choices: {} })).not.toContain("choices")
    const written = withBinding(undefined, chosen)[BINDING_KEY] as { choices: object }
    expect(written.choices).toEqual(chosen.choices!)
    expect(written.choices).not.toBe(chosen.choices!)
  })
})

describe("bindingOf", () => {
  const stored = (value: unknown) => ({ [BINDING_KEY]: value })

  test("is undefined without metadata or without the key", () => {
    for (const metadata of [undefined, null, "x", 5, [], {}, { other: binding }]) {
      expect(bindingOf(metadata)).toBeUndefined()
    }
  })

  test("is undefined for another version or shape", () => {
    const bad: unknown[] = [
      null,
      "x",
      [],
      { ...binding, v: 2 },
      { ...binding, v: undefined },
      { ...binding, caller: "" },
      { ...binding, role: 5 },
      { ...binding, repository: "" },
      { ...binding, branch: undefined },
      { ...binding, branch: 5 },
      { ...binding, starting: { at: 1 } },
      { ...binding, starting: { at: "1", token: "t" } },
      { ...binding, starting: { at: Infinity, token: "t" } },
      { ...binding, starting: { at: 1, token: "" } },
      { ...binding, starting: "now" },
      { ...binding, moved: "now" },
      { ...binding, moved: Infinity },
    ]
    for (const value of bad) expect(bindingOf(stored(value))).toBeUndefined()
  })

  test("drops keys it does not know", () => {
    expect(bindingOf(stored({ ...marked, extra: 1 }))).toEqual(marked)
  })

  test("keeps the binding when its choices or its model are malformed", () => {
    for (const bad of [null, "x", 5, [], ["acme/model-1"], { plan: 5 }, { plan: "nomodel" }, { Plan: "acme/m" }, {}]) {
      expect(bindingOf(stored({ ...binding, choices: bad }))).toEqual(binding)
    }
    for (const bad of [null, 5, {}, "nomodel", "acme/", "acme/m#", "acme/m x", `acme/${"m".repeat(MAX_MODEL_TEXT)}`]) {
      expect(bindingOf(stored({ ...binding, model: bad }))).toEqual(binding)
    }
  })

  test("keeps of the choices only the entries of a role name that name a model of a size a start writes", () => {
    const long = `acme/${"m".repeat(MAX_MODEL_TEXT)}`
    const choices = {
      plan: "acme/model-1",
      Bad: "acme/model-1",
      "1st": "acme/model-1",
      build: 5,
      other: "nomodel",
      huge: long,
      last: "acme/model-2#high",
    }
    expect(bindingOf(stored({ ...binding, choices }))).toEqual({
      ...binding,
      choices: { plan: "acme/model-1", last: "acme/model-2#high" },
    })
  })

  test("keeps the model of a size a start writes, and drops one longer", () => {
    const longest = `a/${"m".repeat(MAX_MODEL_TEXT - 2)}`
    expect(bindingOf(stored({ ...binding, model: longest }))?.model).toBe(longest)
    expect(bindingOf(stored({ ...binding, model: `${longest}m` }))?.model).toBeUndefined()
  })

  test("keeps the first MAX_ROLES choices", () => {
    const choices = Object.fromEntries(
      Array.from({ length: MAX_ROLES + 5 }, (_, index) => [`r${index}`, "acme/model-1"]),
    )
    const kept = bindingOf(stored({ ...binding, choices }))?.choices
    expect(Object.keys(kept!)).toEqual(Object.keys(choices).slice(0, MAX_ROLES))
  })
})

describe("choiceOf", () => {
  test("is the model written for the role, and undefined for another or without choices", () => {
    expect(choiceOf(chosen, "plan")).toBe("acme/model-2")
    expect(choiceOf(chosen, "other")).toBeUndefined()
    expect(choiceOf(chosen, "constructor")).toBeUndefined()
    expect(choiceOf(binding, "plan")).toBeUndefined()
    expect(choiceOf(undefined, "plan")).toBeUndefined()
  })
})

describe("sameBinding", () => {
  test("is true for equal bindings, the mark included", () => {
    expect(sameBinding(binding, { ...binding })).toBe(true)
    expect(sameBinding(marked, { ...marked, starting: { ...marked.starting! } })).toBe(true)
    expect(sameBinding(undefined, undefined)).toBe(true)
  })

  test("is true for the same choices in another order, and for none written either way", () => {
    expect(sameBinding(chosen, { ...chosen, choices: { build: "globex/model-1#high", plan: "acme/model-2" } })).toBe(
      true,
    )
    expect(sameBinding(binding, { ...binding, choices: {} })).toBe(true)
  })

  test("is false when any field or the mark differs", () => {
    for (const other of [
      { ...binding, caller: "c2" },
      { ...binding, role: "build" },
      { ...binding, repository: "/other" },
      { ...binding, branch: null },
      marked,
      { ...marked, starting: { at: 1001, token: "t1" } },
      { ...marked, starting: { at: 1000, token: "t2" } },
      moved,
      { ...moved, moved: 2001 },
      chosen,
      { ...binding, model: "acme/model-1" },
      { ...binding, choices: { plan: "acme/model-1" } },
    ]) {
      expect(sameBinding(binding, other)).toBe(false)
    }
    const others: Binding[] = [
      { ...chosen, choices: { plan: "acme/model-2" } },
      { ...chosen, choices: { plan: "acme/model-2", build: "globex/model-2" } },
      { ...chosen, choices: { plan: "acme/model-2", other: "globex/model-1#high" } },
      { ...chosen, choices: { plan: "acme/model-2", build: "globex/model-1#high", other: "acme/model-1" } },
      { ...chosen, model: "acme/model-1" },
      binding,
    ]
    for (const other of others) {
      expect(sameBinding(chosen, other)).toBe(false)
    }
    expect(sameBinding(binding, undefined)).toBe(false)
    expect(sameBinding(undefined, binding)).toBe(false)
  })
})

describe("unmarked", () => {
  test("takes the mark off and leaves the rest", () => {
    expect(unmarked(marked)).toEqual(binding)
    expect(Object.keys(unmarked(marked))).not.toContain("starting")
    expect(unmarked(binding)).toEqual(binding)
  })

  test("keeps the idle time of a move", () => {
    expect(unmarked({ ...marked, moved: 2000 })).toEqual(moved)
  })
})

describe("withMoved", () => {
  test("sets the idle time the session had after a move", () => {
    expect(withMoved(binding, 2000)).toEqual(moved)
    expect(withMoved({ ...marked, moved: 1500 }, 2000)).toEqual({ ...marked, moved: 2000 })
  })

  test("takes `moved` off when there is no idle time", () => {
    expect(withMoved(moved, undefined)).toEqual(binding)
    expect(Object.keys(withMoved(moved, undefined))).not.toContain("moved")
    expect(withMoved(binding, undefined)).toEqual(binding)
  })

  test("does not change the binding it is given", () => {
    withMoved(binding, 2000)
    expect(binding).toEqual({ v: 1, caller: "c1", role: "plan", repository: "/repo/.git", branch: "main" })
  })
})

describe("isStarting", () => {
  const at = marked.starting!.at

  test("is false without a binding or a mark", () => {
    expect(isStarting(undefined, {}, at)).toBe(false)
    expect(isStarting(binding, {}, at)).toBe(false)
  })

  test("is true for less than STARTING_MS after the mark, and false from then on", () => {
    expect(isStarting(marked, {}, at)).toBe(true)
    expect(isStarting(marked, {}, at + STARTING_MS - 1)).toBe(true)
    expect(isStarting(marked, {}, at + STARTING_MS)).toBe(false)
  })

  test("is false for a mark further in the future than STARTING_MS", () => {
    expect(isStarting(marked, {}, at - STARTING_MS + 1)).toBe(true)
    expect(isStarting(marked, {}, at - STARTING_MS)).toBe(false)
  })

  test("is false once the session has been busy since the mark", () => {
    expect(isStarting(marked, { busy: at - 1 }, at + 1)).toBe(true)
    expect(isStarting(marked, { busy: at }, at + 1)).toBe(false)
    expect(isStarting(marked, { busy: at + 5 }, at + 10)).toBe(false)
  })
})
