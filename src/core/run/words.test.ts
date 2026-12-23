import { afterEach, describe, expect, test } from "bun:test"
import { wholeCallDescription } from "../describe"
import { fakeChild } from "../service/testing"
import type { CallDescription } from "../tool"
import { allWords, toolWords, untranslated } from "../words.testing"
import { liveRun, RUN } from "./control.testing"
import { SOURCE, seedSource } from "./fork.testing"
import { opencodeRunFork } from "./fork.tool"
import { cleanup } from "./git.testing"
import { opencodeRunInterrupt } from "./interrupt.tool"
import { startSetup } from "./start.testing"
import { opencodeRunStart, opencodeRunStartWrite } from "./start.tool"
import { opencodeRunSteer } from "./steer.tool"
import { linkedWorktrees, widenedContext } from "./target.testing"
import { RUN_TRANSLATIONS } from "./words"

afterEach(cleanup)

const BRIEF = "Review the diff."
const SPECS = [opencodeRunStart, opencodeRunStartWrite, opencodeRunSteer, opencodeRunInterrupt, opencodeRunFork]

/** The descriptions of calls of the run tools that between them write every word of the tools. */
async function descriptions(): Promise<(CallDescription | undefined)[]> {
  const roles = {
    plan: { agent: "plan", policy: "read-only" },
    build: { agent: "build", policy: "write" },
    deep: { agent: "plan", policy: "read-only", model: "acme/model-2#high" },
  }
  const start = await startSetup({ options: { roles } })
  const unnamed = { role: "plan", brief: BRIEF }
  const starts = [
    await wholeCallDescription(opencodeRunStart, unnamed, start.ctx),
    await wholeCallDescription(opencodeRunStartWrite, { ...unnamed, role: "build" }, start.ctx),
    await wholeCallDescription(opencodeRunStart, { ...unnamed, session: "ses_mine" }, start.ctx),
    await wholeCallDescription(opencodeRunStart, { ...unnamed, role: "deep", session: "ses_mine" }, start.ctx),
    await wholeCallDescription(opencodeRunStart, { ...unnamed, session: "ses_mine", fork: true }, start.ctx),
  ]

  const { root, worktrees } = await linkedWorktrees()
  const widened = await wholeCallDescription(
    opencodeRunStart,
    { ...unnamed, directory: worktrees[0]! },
    widenedContext(start.ctx, root),
  )

  const steering = liveRun()
  const steer = await wholeCallDescription(
    opencodeRunSteer,
    { session: RUN, message: "Use the other module." },
    steering.ctx,
  )

  const interrupting = liveRun()
  const one = await wholeCallDescription(opencodeRunInterrupt, { session: RUN }, interrupting.ctx)
  fakeChild(interrupting.service, RUN)
  const two = await wholeCallDescription(opencodeRunInterrupt, { session: RUN }, interrupting.ctx)

  const forking = await startSetup()
  await seedSource(forking)
  const fork = await wholeCallDescription(opencodeRunFork, { session: SOURCE }, forking.ctx)

  return [...starts, widened, steer, one, two, fork]
}

describe("RUN_TRANSLATIONS", () => {
  test("has a Japanese word for every word the run tools write, and no other", async () => {
    const written = await descriptions()
    for (const description of written) expect(description).toBeDefined()
    const words = toolWords(SPECS, written)
    expect(Object.keys(RUN_TRANSLATIONS.ja!).sort()).toEqual(allWords(words))
  })

  test("every word is one a prompt uses", async () => {
    const words = toolWords(SPECS, await descriptions())
    expect(untranslated(words, RUN_TRANSLATIONS, "ja")).toEqual([])
  })

  test("keeps the placeholders of its templates", () => {
    const ja = RUN_TRANSLATIONS.ja!
    expect(ja["{sessions} session"]).toContain("{sessions}")
    expect(ja["{sessions} sessions"]).toContain("{sessions}")
    expect(ja["the role's choice on the session, else {model}"]).toContain("{model}")
    expect(ja["a fork of {session}"]).toContain("{session}")
  })
})
