import { afterEach, describe, expect, test } from "bun:test"
import { ENGLISH, wholeCallDescription, type ToolContext, type ToolSpec } from "./core"
import { holdEntries, idleRun, keyOf } from "./core/instruction/instruction.testing"
import { opencodeInstructionSet } from "./core/instruction/set.tool"
import { RUN } from "./core/run/control.testing"
import { cleanup } from "./core/run/git.testing"
import { startSetup } from "./core/run/start.testing"
import { opencodeRunStart } from "./core/run/start.tool"
import { opencodeWorktreeLeave } from "./core/worktree/leave.tool"
import { detach, enteredSetup } from "./core/worktree/leave.testing"
import { approvalPrompt, shownDescription, standIn } from "./entry/description"
import { promptTranslator, promptWords } from "./entry/words"
import { ALL_TRANSLATIONS } from "./words"

afterEach(cleanup)

/** The value a prompt in English shows for the fact `label` of a call. */
async function shownValue(spec: ToolSpec, args: unknown, ctx: ToolContext, label: string): Promise<string | undefined> {
  const description = await wholeCallDescription(spec, args, ctx)
  return shownDescription(description!, ENGLISH).facts.find((fact) => fact.label === label)?.value
}

describe("the values the tools word, in a prompt without a language", () => {
  test("a start's model and session read as one line", async () => {
    const roles = {
      plan: { agent: "plan", policy: "read-only" },
      deep: { agent: "plan", policy: "read-only", model: "acme/model-2#high" },
    }
    const { ctx } = await startSetup({ options: { roles } })
    const start = (args: Record<string, unknown>, label: string) =>
      shownValue(opencodeRunStart, { brief: "Review the diff.", ...args }, ctx, label)

    expect(await start({ role: "plan" }, "Model")).toBe("the agent's, else the service's default")
    expect(await start({ role: "plan" }, "Session")).toBe("new")
    expect(await start({ role: "deep", session: "ses_mine" }, "Model")).toBe(
      "the role's choice on the session, else acme/model-2#high",
    )
    expect(await start({ role: "plan", session: "ses_mine", fork: true }, "Model")).toBe(
      "the role's choice on the session, else the agent's, else the service's default",
    )
    expect(await start({ role: "plan", session: "ses_mine", fork: true }, "Session")).toBe("a fork of ses_mine")
  })

  test("a session id that looks like a placeholder is shown as written", async () => {
    const { ctx } = await startSetup()
    const args = { role: "plan", brief: "Review the diff.", session: "{model}", fork: true }
    expect(await shownValue(opencodeRunStart, args, ctx, "Session")).toBe("a fork of {model}")
  })

  test("a set says yes or no to replacing", async () => {
    const { service, ctx } = idleRun()
    const args = { session: RUN, key: keyOf("a"), value: "x" }
    expect(await shownValue(opencodeInstructionSet, args, ctx, "Replaces")).toBe("no")
    holdEntries(service, { [keyOf("a")]: "old" })
    expect(await shownValue(opencodeInstructionSet, args, ctx, "Replaces")).toBe("yes")
  })

  test("a leave of a worktree with no branch says none", async () => {
    const setup = await enteredSetup()
    detach(setup)
    expect(await shownValue(opencodeWorktreeLeave, { session: RUN }, setup.ctx, "Branch")).toBe("none")
  })
})

describe("a prompt in Japanese", () => {
  const t = promptTranslator(ALL_TRANSLATIONS, "ja")

  /** The whole prompt of a call in Japanese, for the target `/repo`. */
  async function prompt(spec: ToolSpec, args: unknown, ctx: ToolContext): Promise<string> {
    const description = await wholeCallDescription(spec, args, ctx)
    return approvalPrompt(standIn(spec, t), ["/repo"], shownDescription(description!, t), promptWords(t))
  }

  test("words a start on a fork, and keeps what the call carries as written", async () => {
    const roles = { deep: { agent: "plan", policy: "read-only", model: "acme/model-2#high" } }
    const { ctx } = await startSetup({ options: { roles } })
    const args = { role: "deep", brief: "Review the diff.", session: "ses_mine", fork: true }
    expect(await prompt(opencodeRunStart, args, ctx)).toBe(
      [
        "読み取り専用の実行を開始または継続しようとしています",
        "",
        "--- 詳細 ---",
        "",
        "対象: /repo",
        "ロール: deep",
        "エージェント: plan",
        "ポリシー: read-only",
        "モデル: このセッションでロールに指定したモデル、なければ acme/model-2#high",
        "セッション: ses_mine のフォーク",
        "",
        "--- ブリーフ ---",
        "",
        "Review the diff.",
      ].join("\n"),
    )
  })

  test("words whether a set replaces, and labels its value", async () => {
    const { service, ctx } = idleRun()
    holdEntries(service, { [keyOf("a")]: "old" })
    const text = await prompt(opencodeInstructionSet, { session: RUN, key: keyOf("a"), value: "Use pnpm." }, ctx)
    expect(text.split("\n")).toEqual([
      "指示項目を設定しようとしています",
      "",
      "--- 詳細 ---",
      "",
      "対象: /repo",
      "既存の値を置き換える: はい",
      `キー: ${keyOf("a")}`,
      "",
      "--- 値 ---",
      "",
      "Use pnpm.",
    ])
  })

  test("words a leave of a worktree with no branch", async () => {
    const setup = await enteredSetup()
    detach(setup)
    const lines = (await prompt(opencodeWorktreeLeave, { session: RUN }, setup.ctx)).split("\n")
    expect(lines[0]).toBe("ワークツリーから出ようとしています")
    expect(lines).toContain("ロール: plan")
    expect(lines).toContain("ブランチ: なし")
    expect(lines).toContain("移動するセッション数: 1")
  })
})
