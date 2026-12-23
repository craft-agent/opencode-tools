import { afterEach, describe, expect, test } from "bun:test"
import { wholeCallDescription } from "../describe"
import { cleanup } from "../run/git.testing"
import { linkedWorktrees, widenedContext } from "../run/target.testing"
import { fakeQuestion } from "../service/testing"
import { allWords, toolWords, untranslated } from "../words.testing"
import { answer, approve, askShell, reject, replySetup } from "./reply.testing"
import { opencodeRequestReply } from "./reply.tool"
import { RUN } from "./request.testing"
import { REQUEST_TRANSLATIONS } from "./words"

afterEach(cleanup)

/** The description of a reply that approves, rejects and answers, from a worktree whose target is widened. */
async function description() {
  const { root, worktrees } = await linkedWorktrees()
  const { service, ctx, run } = replySetup()
  run.location.directory = worktrees[0]!
  const approved = askShell(service, "echo hi")
  const rejected = askShell(service, "echo ho")
  const asked = fakeQuestion(service, RUN, "Which branch?", [
    { key: "branch", type: "string", options: [{ value: "main", label: "Main" }] },
  ])
  const replies = [approve(approved.id, "echo hi"), reject(rejected.id, "No."), answer(asked.id, { branch: "main" })]
  return wholeCallDescription(opencodeRequestReply, { session: RUN, replies }, widenedContext(ctx, root))
}

describe("REQUEST_TRANSLATIONS", () => {
  test("has a Japanese word for every word the request tools write, and no other", async () => {
    const written = await description()
    expect(written).toBeDefined()
    const words = toolWords([opencodeRequestReply], [written])
    expect(Object.keys(REQUEST_TRANSLATIONS.ja!).sort()).toEqual(allWords(words))
  })

  test("every word is one a prompt uses", async () => {
    const words = toolWords([opencodeRequestReply], [await description()])
    expect(untranslated(words, REQUEST_TRANSLATIONS, "ja")).toEqual([])
  })
})
