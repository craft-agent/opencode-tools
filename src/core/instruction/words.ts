import type { Translations } from "../words"

/**
 * The translations of the instruction tools' words: their titles and intents, their fact labels, their text labels and
 * their value words.
 */
export const INSTRUCTION_TRANSLATIONS: Translations = {
  ja: {
    "Set an instruction entry of an OpenCode run": "OpenCode の実行に指示項目を設定する",
    "About to set an instruction entry": "指示項目を設定しようとしています",
    "Remove an instruction entry of an OpenCode run": "OpenCode の実行から指示項目を削除する",
    "About to remove an instruction entry": "指示項目を削除しようとしています",
    Replaces: "既存の値を置き換える",
    Key: "キー",
    Value: "値",
    "Value removed": "削除される値",
    yes: "はい",
    no: "いいえ",
    Worktree: "ワークツリー",
  },
}
