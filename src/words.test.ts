import { describe, expect, test } from "bun:test"
import { FACT_TRANSLATIONS } from "./core/facts"
import { INSTRUCTION_TRANSLATIONS } from "./core/instruction/words"
import { REQUEST_TRANSLATIONS } from "./core/request/words"
import { RUN_TRANSLATIONS } from "./core/run/words"
import { translator } from "./core/words"
import { WORKTREE_TRANSLATIONS } from "./core/worktree/words"
import { ALL_TOOLS } from "./tools"
import { ALL_TRANSLATIONS } from "./words"

const TABLES = [
  RUN_TRANSLATIONS,
  REQUEST_TRANSLATIONS,
  INSTRUCTION_TRANSLATIONS,
  WORKTREE_TRANSLATIONS,
  FACT_TRANSLATIONS,
]

describe("ALL_TRANSLATIONS", () => {
  test("holds the shared fact words in Japanese", () => {
    expect(ALL_TRANSLATIONS.ja).toMatchObject(FACT_TRANSLATIONS.ja!)
    expect(ALL_TRANSLATIONS.ja!.Size).toBe("サイズ")
  })

  test("holds every domain's words in Japanese", () => {
    for (const table of TABLES) expect(ALL_TRANSLATIONS.ja).toMatchObject(table.ja!)
  })

  test("gives a word that several tables write one translation", () => {
    const shared: string[] = []
    for (const [index, left] of TABLES.entries()) {
      for (const right of TABLES.slice(index + 1)) {
        for (const [english, translation] of Object.entries(left.ja!)) {
          if (!Object.hasOwn(right.ja!, english)) continue
          shared.push(english)
          expect(right.ja![english]).toBe(translation)
        }
      }
    }
    expect(shared).toContain("Role")
  })

  test("translates the title and the intent of every write tool", () => {
    const ja = translator(ALL_TRANSLATIONS, "ja")
    const writeTools = ALL_TOOLS.filter((spec) => spec.intent !== undefined)
    expect(writeTools.length).toBe(10)
    for (const { title, intent } of writeTools) {
      expect(ja.word(title)).not.toBe(title)
      expect(ja.word(intent!)).not.toBe(intent!)
    }
  })
})
