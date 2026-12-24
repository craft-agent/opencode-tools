import { afterEach, describe, expect, test } from "bun:test"
import { wholeCallDescription } from "../describe"
import { cleanup } from "../run/git.testing"
import { linkedWorktrees, widenedContext } from "../run/target.testing"
import { fakeQuestion, fakeToolAsk } from "../service/testing"
import { allWords, toolWords, untranslated } from "../words.testing"
import { answer, approve, askShell, reject, replySetup } from "./reply.testing"
import { opencodeRequestReply } from "./reply.tool"
import { RUN } from "./request.testing"
import { REQUEST_TRANSLATIONS } from "./words"

afterEach(cleanup)

/**
 * The descriptions of two replies from a worktree whose target is widened: one that approves a call its tool says
 * something of, rejects and answers, and one that approves two requests.
 */
async function descriptions() {
  const { root, worktrees } = await linkedWorktrees()
  const { service, ctx, run } = replySetup()
  run.location.directory = worktrees[0]!
  const said = fakeToolAsk(service, RUN, {
    tool: "shell",
    input: { command: "echo hi" },
    action: "shell",
    resources: ["echo hi"],
    metadata: { message: "Says hi." },
  })
  const other = askShell(service, "echo ho")
  const asked = fakeQuestion(service, RUN, "Which branch?", [
    { key: "branch", type: "string", options: [{ value: "main", label: "Main" }] },
  ])
  const approved = approve(said.id, "echo hi")
  const calls = [
    [approved, reject(other.id, "No."), answer(asked.id, { branch: "main" })],
    [approved, approve(other.id, "echo ho")],
  ]
  const widened = widenedContext(ctx, root)
  return Promise.all(
    calls.map((replies) => wholeCallDescription(opencodeRequestReply, { session: RUN, replies }, widened)),
  )
}

describe("REQUEST_TRANSLATIONS", () => {
  test("has a Japanese word for every word the request tools write, and no other", async () => {
    const written = await descriptions()
    expect(written).not.toContain(undefined)
    const words = toolWords([opencodeRequestReply], written)
    expect(Object.keys(REQUEST_TRANSLATIONS.ja!).sort()).toEqual(allWords(words))
  })

  test("every word is one a prompt uses", async () => {
    const words = toolWords([opencodeRequestReply], await descriptions())
    expect(untranslated(words, REQUEST_TRANSLATIONS, "ja")).toEqual([])
  })
})
