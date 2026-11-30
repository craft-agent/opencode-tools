import { mergeTranslations, type Translations } from "./core"
import { FACT_TRANSLATIONS } from "./core/facts"
import { INSTRUCTION_TRANSLATIONS } from "./core/instruction/words"
import { REQUEST_TRANSLATIONS } from "./core/request/words"
import { RUN_TRANSLATIONS } from "./core/run/words"
import { WORKTREE_TRANSLATIONS } from "./core/worktree/words"

/** The translations of every tool's words, per language, which the native plugins use in their approval prompts. */
export const ALL_TRANSLATIONS: Translations = mergeTranslations(
  RUN_TRANSLATIONS,
  REQUEST_TRANSLATIONS,
  INSTRUCTION_TRANSLATIONS,
  WORKTREE_TRANSLATIONS,
  FACT_TRANSLATIONS,
)
