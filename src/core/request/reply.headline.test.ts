import { describe, expect, test } from "bun:test"
import { MAX_HEADLINE_VALUE_LENGTH, callDescription, wholeCallDescription } from "../describe"
import { fakeAsk, fakeQuestion, type FakeService } from "../service/testing"
import type { ToolContext } from "../tool"
import type { ReplyInput } from "./reply.schemas"
import { answer, approve, askShell, reject, replySetup } from "./reply.testing"
import { opencodeRequestReply } from "./reply.tool"
import { RUN } from "./request.testing"
import { MAX_APPROVAL_TEXT } from "./text"

const tool = opencodeRequestReply

/** Pauses the run on a `demo_push` whose tool says `message` of it, and gives the reply that approves it; `note` is an argument of the call. */
function approvedPush(service: FakeService, message: string, note = "topic"): ReplyInput {
  const asked = fakeAsk(service, RUN, {
    action: "demo_push",
    resources: ["/work/acme"],
    metadata: { arguments: { note }, message },
  })
  return approve(asked.id, JSON.stringify({ note }))
}

async function headlineOf(replies: ReplyInput[], ctx: ToolContext) {
  const description = await wholeCallDescription(tool, { session: RUN, replies }, ctx)
  expect(description).toBeDefined()
  return description!.headline
}

const saying = (message: string) => ({ text: "About to approve {message}", values: { message } })

describe("describe, the headline", () => {
  test("holds the first line of what the tool of the only approval says", async () => {
    const { service, ctx } = replySetup()
    const push = approvedPush(service, '\n  About to force push "topic"\r\n\n--- Details ---\n\nCommits: 2')
    expect(await headlineOf([push], ctx)).toEqual(saying('About to force push "topic"'))
  })

  test("is the same beside rejections and answers, which the facts count", async () => {
    const { service, ctx } = replySetup()
    const push = approvedPush(service, "About to push")
    const other = approvedPush(service, "Not shown.")
    const branch = fakeQuestion(service, RUN, "Which branch?")
    const replies = [reject(other.request), answer(branch.id, { answer: "dev" }), push]
    expect(await headlineOf(replies, ctx)).toEqual(saying("About to push"))
  })

  test("gives the number of several approvals, whether or not their tools say something", async () => {
    const { service, ctx } = replySetup()
    const counted = (count: string) => ({ text: "About to approve {count} requests", values: { count } })
    const push = approvedPush(service, "About to push")
    const shell = approve(askShell(service, "echo hi").id, "echo hi")
    const other = approve(askShell(service, "echo ho").id, "echo ho")
    expect(await headlineOf([shell, other], ctx)).toEqual(counted("2"))
    expect(await headlineOf([push, shell, other], ctx)).toEqual(counted("3"))
  })

  test("is left to the intent for an approval without a message, or with a blank one, and for a call that approves nothing", async () => {
    const { service, ctx } = replySetup()
    const shell = askShell(service, "git status && git push --force")
    const blank = approvedPush(service, "\u202e \r\n\t")
    expect(await headlineOf([approve(shell.id, "git status && git push --force")], ctx)).toBeUndefined()
    expect(await headlineOf([blank], ctx)).toBeUndefined()
    expect(await headlineOf([reject(shell.id)], ctx)).toBeUndefined()
  })

  test("cleans the line of tabs and of what reorders text", async () => {
    const { service, ctx } = replySetup()
    expect(await headlineOf([approvedPush(service, "Push\u202eto\tmain")], ctx)).toEqual(saying("Push to main"))
  })

  test("cuts a long line at the headline's budget", async () => {
    const { service, ctx } = replySetup()
    const push = approvedPush(service, "m".repeat(MAX_HEADLINE_VALUE_LENGTH + 1))
    const shown = await callDescription(tool, { session: RUN, replies: [push] }, ctx)
    expect(shown?.headline).toEqual(saying(`${"m".repeat(MAX_HEADLINE_VALUE_LENGTH - 1)}…`))
  })

  test("holds the line also where the approval fills the prompt and the message is left out of the text", async () => {
    const { service, ctx } = replySetup()
    const note = "n".repeat(MAX_APPROVAL_TEXT - JSON.stringify({ note: "" }).length)
    const push = approvedPush(service, "About to push", note)
    const description = await wholeCallDescription(tool, { session: RUN, replies: [push] }, ctx)
    expect(description?.headline).toEqual(saying("About to push"))
    expect(description?.text?.body).toBe(JSON.stringify({ note }))
  })
})
