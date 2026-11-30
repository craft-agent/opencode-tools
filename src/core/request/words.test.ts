import { describe, expect, test } from "bun:test"
import { wholeCallDescription } from "../describe"
import { fakeQuestion } from "../service/testing"
import { allWords, toolWords, untranslated } from "../words.testing"
import { answer, approve, askShell, reject, replySetup } from "./reply.testing"
import { opencodeRequestReply } from "./reply.tool"
import { RUN } from "./request.testing"
import { REQUEST_TRANSLATIONS } from "./words"

/** The description of a reply that approves, rejects and answers. */
async function description() {
  const { service, ctx } = replySetup()
  const approved = askShell(service, "echo hi")
  const rejected = askShell(service, "echo ho")
  const asked = fakeQuestion(service, RUN, "Which branch?", [
    { key: "branch", type: "string", options: [{ value: "main", label: "Main" }] },
  ])
  const replies = [approve(approved.id, "echo hi"), reject(rejected.id, "No."), answer(asked.id, { branch: "main" })]
  return wholeCallDescription(opencodeRequestReply, { session: RUN, replies }, ctx)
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
