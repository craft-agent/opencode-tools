import { describe, expect, test } from "bun:test"
import { wholeCallDescription } from "../describe"
import { allWords, toolWords, untranslated } from "../words.testing"
import { holdEntries, idleRun, keyOf, RUN } from "./instruction.testing"
import { opencodeInstructionRemove } from "./remove.tool"
import { opencodeInstructionSet } from "./set.tool"
import { INSTRUCTION_TRANSLATIONS } from "./words"

const SPECS = [opencodeInstructionSet, opencodeInstructionRemove]
const KEY = keyOf("goal")

/** The descriptions of a set of a new key, a set of a held key and a remove of a held key. */
async function descriptions() {
  const { service, ctx } = idleRun()
  const set = { session: RUN, key: KEY, value: "Use the other module." }
  const remove = { session: RUN, key: KEY }
  const fresh = await wholeCallDescription(opencodeInstructionSet, set, ctx)
  holdEntries(service, { [KEY]: "old" })
  const replacing = await wholeCallDescription(opencodeInstructionSet, set, ctx)
  const removing = await wholeCallDescription(opencodeInstructionRemove, remove, ctx)
  return [fresh, replacing, removing]
}

describe("INSTRUCTION_TRANSLATIONS", () => {
  test("has a Japanese word for every word the instruction tools write, and no other", async () => {
    const written = await descriptions()
    for (const description of written) expect(description).toBeDefined()
    expect(Object.keys(INSTRUCTION_TRANSLATIONS.ja!).sort()).toEqual(allWords(toolWords(SPECS, written)))
  })

  test("every word is one a prompt uses", async () => {
    const words = toolWords(SPECS, await descriptions())
    expect(untranslated(words, INSTRUCTION_TRANSLATIONS, "ja")).toEqual([])
  })
})
