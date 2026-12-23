import type { Translations } from "../words"

/**
 * The translations of the run tools' words: their titles and intents, their fact labels, their text labels and their
 * value templates.
 */
export const RUN_TRANSLATIONS: Translations = {
  ja: {
    "Start an OpenCode run": "OpenCode の実行を開始する",
    "About to start or continue a read-only run": "読み取り専用の実行を開始または継続しようとしています",
    "Start an OpenCode write run": "OpenCode の書き込み実行を開始する",
    "About to start or continue a write run": "書き込み実行を開始または継続しようとしています",
    "Steer an OpenCode run": "OpenCode の実行を軌道修正する",
    "About to steer a run": "実行を軌道修正しようとしています",
    "Interrupt an OpenCode run": "OpenCode の実行を中断する",
    "About to interrupt a run": "実行を中断しようとしています",
    "Fork an OpenCode run": "OpenCode の実行をフォークする",
    "About to fork a run": "実行をフォークしようとしています",
    Role: "ロール",
    Agent: "エージェント",
    Policy: "ポリシー",
    Model: "モデル",
    Session: "セッション",
    State: "状態",
    Active: "実行中",
    Title: "タイトル",
    Worktree: "ワークツリー",
    Brief: "ブリーフ",
    Message: "メッセージ",
    "{sessions} session": "{sessions} セッション",
    "{sessions} sessions": "{sessions} セッション",
    "the agent's, else the service's default": "エージェントの設定、なければサービスの既定",
    "the role's choice on the session, else {model}": "このセッションでロールに指定したモデル、なければ {model}",
    "the role's choice on the session, else the agent's, else the service's default":
      "このセッションでロールに指定したモデル、なければエージェントの設定、なければサービスの既定",
    new: "新規",
    "a fork of {session}": "{session} のフォーク",
  },
}
