/**
 * Test support for the tests of a tool's translations: the words a tool
 * writes into an approval prompt, and which of them a prompt would still show
 * in English. Imported by tests only; it uses no test runner's API.
 */
import { MAX_HEADLINE_LENGTH, MAX_LABEL_LENGTH, MAX_TEXT_LABEL_LENGTH, MAX_VALUE_TEMPLATE_LENGTH } from "./describe"
import type { CallDescription, ToolSpec } from "./tool"
import { translator, type Translations } from "./words"

/** The words tools write into prompts, by the place a prompt looks each up in. */
export type ToolWords = {
  /** Titles and intents, looked up with no limit. */
  names: string[]
  /** Fact labels. */
  labels: string[]
  /** Text labels. */
  textLabels: string[]
  /** The templates of fact values. */
  valueTemplates: string[]
  /** Headline templates. */
  headlines: string[]
}

/**
 * The words of `specs` (each title, and intent where there is one) and of the descriptions of their calls, each word
 * once per place. An undefined description adds nothing.
 */
export function toolWords(
  specs: Pick<ToolSpec, "title" | "intent">[],
  descriptions: (CallDescription | undefined)[],
): ToolWords {
  const names = new Set<string>()
  const labels = new Set<string>()
  const textLabels = new Set<string>()
  const valueTemplates = new Set<string>()
  const headlines = new Set<string>()

  for (const { title, intent } of specs) {
    names.add(title)
    if (intent !== undefined) names.add(intent)
  }
  for (const description of descriptions) {
    if (description === undefined) continue
    if (description.headline) headlines.add(description.headline.text)
    if (description.text) textLabels.add(description.text.label)
    for (const { label, value } of description.facts) {
      labels.add(label)
      if (typeof value !== "string") valueTemplates.add(value.text)
    }
  }
  return {
    names: [...names],
    labels: [...labels],
    textLabels: [...textLabels],
    valueTemplates: [...valueTemplates],
    headlines: [...headlines],
  }
}

/** Every word of `words`, each once, sorted. */
export function allWords(words: ToolWords): string[] {
  return [...new Set(Object.values(words).flat())].sort()
}

/**
 * The words of `words` that a prompt in `language` would still show in English: those with no translation in
 * `translations`, one equal to the English, one over the limit of its place, or a template with other placeholders.
 * Empty when every word is translated as the prompt uses it.
 */
export function untranslated(words: ToolWords, translations: Translations, language: string): string[] {
  const t = translator(translations, language)
  const kept = (list: string[], translate: (english: string) => string) =>
    list.filter((english) => translate(english) === english)

  return [
    ...new Set([
      ...kept(words.names, (english) => t.word(english)),
      ...kept(words.labels, (english) => t.word(english, MAX_LABEL_LENGTH)),
      ...kept(words.textLabels, (english) => t.word(english, MAX_TEXT_LABEL_LENGTH)),
      ...kept(words.valueTemplates, (english) => t.template(english, MAX_VALUE_TEMPLATE_LENGTH)),
      ...kept(words.headlines, (english) => t.template(english, MAX_HEADLINE_LENGTH)),
    ]),
  ].sort()
}
