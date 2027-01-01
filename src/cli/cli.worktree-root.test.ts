import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { join } from "node:path"
import type { Grant, ToolSpec } from "../core"
import { addGrant, type GrantStoreOptions } from "../core/grant/store"
import { cleanup, cloneTo, git, tempDir } from "../core/run/git.testing"
import { opencodeRunStartWrite } from "../core/run/start.tool"
import { linkedWorktrees, targetUnder } from "../core/run/target.testing"
import { PROJECT_PROFILE } from "../entry/profile"
import { EXIT_FAILED, EXIT_OK } from "./cli"
import { cli, json } from "./testing"

const START = opencodeRunStartWrite.id
const FLAG = "--target-worktree-root"
const VARIABLE = "OPENCODE_TOOLS_TARGET_WORKTREE_ROOT"
const CLONES_FLAG = "--target-worktree-root-clones"
const CLONES_VARIABLE = "OPENCODE_TOOLS_TARGET_WORKTREE_ROOT_CLONES"
const KEY_TEXT = "k".repeat(32)
const DAY_MS = 24 * 60 * 60 * 1000

let main: string
let root: string
let worktrees: string[]
/** How often a `run` reached the tool; `execute` is replaced, so no test can start a service. */
let executed: number

const spec: ToolSpec = {
  ...opencodeRunStartWrite,
  execute: async () => {
    executed += 1
    throw new Error("a test ran the tool")
  },
}

beforeEach(async () => {
  executed = 0
  ;({ main, root, worktrees } = await linkedWorktrees(2))
})

afterEach(cleanup)

/** Runs `run` or `target` of a write start in `directory`, with `root` as the worktree root. */
function start(command: "run" | "target", directory: string, flags: string[] = [], env: Record<string, string> = {}) {
  const argv = [command, START, "--cwd", main, `--worktree-root=${root}`, ...flags]
  const stdin = JSON.stringify({ role: "build", brief: "Do it.", directory })
  return cli(argv, stdin, { specs: [spec], profile: PROJECT_PROFILE, env })
}

/** What `target` answers for a start in `directory`. */
async function target(directory: string, flags: string[] = [], env: Record<string, string> = {}) {
  const result = await start("target", directory, flags, env)
  expect(result.code).toBe(EXIT_OK)
  return json(result)
}

/** `count` clones of the main checkout at `<root>/acme/job-<n>`. */
function clonesUnderRoot(count: number): string[] {
  return Array.from({ length: count }, (_, index) => cloneTo(main, join(root, "acme", `job-${index + 1}`)))
}

describe("the command line's target_worktree_root", () => {
  test("names the root for every worktree, told apart by the pin and the first fact", async () => {
    const [one, two] = await Promise.all(worktrees.map((worktree) => target(worktree, [FLAG])))
    expect(one.resources).toEqual([targetUnder(root)])
    expect(two.resources).toEqual([targetUnder(root)])
    expect(one.pin).not.toBe(two.pin)
    expect(one.description.facts[0].label).toBe("Worktree")
    expect((await target(main, [FLAG])).resources).toEqual([main])
  })

  test("names a checkout at the root itself apart from the worktrees under it", async () => {
    const inside = join(main, "acme", "inside")
    git(main, "worktree", "add", "-b", "inside", inside)
    const atMain = [`--worktree-root=${main}`, FLAG]
    expect((await target(main, atMain)).resources).toEqual([main])
    expect((await target(inside, atMain)).resources).toEqual([targetUnder(main)])
  })

  test("leaves each worktree its own target without the flag", async () => {
    for (const worktree of worktrees) {
      expect((await target(worktree)).resources).toEqual([worktree])
    }
  })

  test("is on by its variable as by its flag", async () => {
    for (const worktree of worktrees) {
      expect((await target(worktree, [], { [VARIABLE]: "true" })).resources).toEqual([targetUnder(root)])
    }
  })

  test("refuses to run one worktree on the pin of another as stale", async () => {
    const [one, two] = worktrees as [string, string]
    const { pin } = await target(one, [FLAG])
    const result = await start("run", two, [FLAG, "--pin", pin])
    expect(result.code).toBe(EXIT_FAILED)
    expect(json(result).error.code).toBe("stale")
    expect(executed).toBe(0)
  })
})

describe("the command line's target_worktree_root_clones", () => {
  const BOTH = [FLAG, CLONES_FLAG]
  let clones: string[]

  beforeEach(() => {
    clones = clonesUnderRoot(2)
  })

  test("names the root for every clone, told apart by the pin and the first fact", async () => {
    const [one, two] = await Promise.all(clones.map((clone) => target(clone, BOTH)))
    expect(one.resources).toEqual([targetUnder(root)])
    expect(two.resources).toEqual([targetUnder(root)])
    expect(one.pin).not.toBe(two.pin)
    expect(one.description.facts[0].label).toBe("Worktree")
  })

  test("is on by its variable as by its flag", async () => {
    for (const clone of clones) {
      expect((await target(clone, [FLAG], { [CLONES_VARIABLE]: "true" })).resources).toEqual([targetUnder(root)])
    }
  })

  test("leaves each clone its own target with either flag alone", async () => {
    for (const clone of clones) {
      expect((await target(clone, [FLAG])).resources).toEqual([clone])
      expect((await target(clone, [CLONES_FLAG])).resources).toEqual([clone])
    }
  })

  test("refuses to run one clone on the pin of another as stale", async () => {
    const [one, two] = clones as [string, string]
    const { pin } = await target(one, BOTH)
    const result = await start("run", two, [...BOTH, "--pin", pin])
    expect(result.code).toBe(EXIT_FAILED)
    expect(json(result).error.code).toBe("stale")
    expect(executed).toBe(0)
  })
})

describe("a grant of the worktree root", () => {
  let store: GrantStoreOptions

  beforeEach(async () => {
    store = { dir: join(await tempDir(), "grants"), key: Buffer.from(KEY_TEXT, "utf8") }
    const grant: Grant = {
      id: "g1",
      tool: START,
      targets: [targetUnder(root)],
      bounds: {},
      rate: null,
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + DAY_MS).toISOString(),
      reason: "every worktree",
    }
    await addGrant(store, grant)
  })

  const unattended = (directory: string, flags: string[] = []) =>
    target(directory, ["--unattended", "--grants-dir", store.dir, ...flags], { OPENCODE_TOOLS_GRANT_KEY: KEY_TEXT })

  test("covers every worktree and not the main checkout", async () => {
    for (const worktree of worktrees) {
      expect((await unattended(worktree, [FLAG])).resources).toEqual([targetUnder(root)])
    }
    expect((await unattended(main, [FLAG])).refused.details.reason).toBe("target")
  })

  test("covers no worktree with the setting off", async () => {
    expect((await unattended(worktrees[0]!)).refused.details.reason).toBe("target")
  })

  test("covers a clone only with the clones setting on too", async () => {
    const [clone] = clonesUnderRoot(1) as [string]
    expect((await unattended(clone, [FLAG, CLONES_FLAG])).resources).toEqual([targetUnder(root)])
    expect((await unattended(clone, [FLAG])).refused.details.reason).toBe("target")
  })
})
