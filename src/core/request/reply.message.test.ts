import { describe, expect, test } from "bun:test"
import { callDescription, wholeCallDescription } from "../describe"
import { pinOf } from "../pin"
import { DIRECTORY } from "../run/read.testing"
import { fakeAsk, fakeQuestion, fakeToolAsk, type FakeService } from "../service/testing"
import type { ToolContext } from "../tool"
import type { ReplyInput } from "./reply.schemas"
import { answer, approve, reject, replySetup } from "./reply.testing"
import { opencodeRequestReply } from "./reply.tool"
import { RUN } from "./request.testing"
import { MAX_APPROVAL_TEXT } from "./text"

const tool = opencodeRequestReply

/** Pauses the run on a `demo_push` of `branch` whose tool says `message` of it, if any. */
function askPush(service: FakeService, branch: string, message?: string) {
  const asked = fakeAsk(service, RUN, {
    action: "demo_push",
    resources: ["/work/acme"],
    metadata: { arguments: { branch }, ...(message !== undefined && { message }) },
  })
  return { asked, text: JSON.stringify({ branch }) }
}

async function bodyOf(replies: ReplyInput[], ctx: ToolContext) {
  return (await wholeCallDescription(tool, { session: RUN, replies }, ctx))?.text?.body
}

/** The whole body and the shown one for an approval of a shell command of `length` characters whose tool says something. */
async function bodiesOfCommand(length: number) {
  const { service, ctx } = replySetup()
  const command = "c".repeat(length)
  const asked = fakeToolAsk(service, RUN, {
    tool: "shell",
    input: { command },
    action: "shell",
    resources: [command],
    metadata: { message: "Said." },
  })
  const args = { session: RUN, replies: [approve(asked.id, command)] }
  const whole = (await wholeCallDescription(tool, args, ctx))?.text?.body
  const shown = (await callDescription(tool, args, ctx))?.text?.body
  return { command, whole, shown }
}

describe("describe, with what a tool says of its call", () => {
  test("ends with the message, after the approvals, the rejections and the answers", async () => {
    const { service, ctx } = replySetup()
    const push = askPush(service, "topic", "About to push topic\n\n--- Details ---\n \nPush: needs a force push")
    const other = askPush(service, "other")
    const branch = fakeQuestion(service, RUN, "Which branch?")
    const replies = [
      reject(other.asked.id, "No."),
      answer(branch.id, { answer: "dev" }),
      approve(push.asked.id, push.text),
    ]
    expect(await bodyOf(replies, ctx)).toBe(
      [
        push.text,
        "Reject demo_push: No.\nAnswer Which branch?: answer: dev",
        "demo_push says:\n  About to push topic\n\n  --- Details ---\n\n  Push: needs a force push",
      ].join("\n\n"),
    )
  })

  test("gives each message a block under its action, in sending order, and none to an approval without one", async () => {
    const { service, ctx } = replySetup()
    const first = askPush(service, "one", "First.")
    const silent = askPush(service, "two")
    const second = askPush(service, "three", "Second.")
    const replies = [second, silent, first].map(({ asked, text }) => approve(asked.id, text))
    expect(await bodyOf(replies, ctx)).toBe(
      [second.text, silent.text, first.text, "demo_push says:\n  Second.", "demo_push says:\n  First."].join("\n\n"),
    )
  })

  test("shows no message of a rejected request, and nothing for one that is blank once cleaned", async () => {
    const { service, ctx } = replySetup()
    const push = askPush(service, "topic", "\u202e \r\n\t")
    const other = askPush(service, "other", "Not shown.")
    const replies = [approve(push.asked.id, push.text), reject(other.asked.id, "No.")]
    const blank = await wholeCallDescription(tool, { session: RUN, replies }, ctx)
    expect(blank?.text?.body).toBe(`${push.text}\n\nReject demo_push: No.`)
    push.asked.metadata = { arguments: { branch: "topic" } }
    expect(await wholeCallDescription(tool, { session: RUN, replies }, ctx)).toEqual(blank)
  })

  test("cleans the message of what reorders text, and of carriage returns", async () => {
    const { service, ctx } = replySetup()
    const push = askPush(service, "topic", "Push\u202eto main\r\nnow")
    expect(await bodyOf([approve(push.asked.id, push.text)], ctx)).toBe(
      `${push.text}\n\ndemo_push says:\n  Push to main\n  now`,
    )
  })

  test("leaves a long message to the prompt's cut, and refuses nothing for it", async () => {
    const { service, ctx } = replySetup()
    const push = askPush(service, "topic", "m".repeat(MAX_APPROVAL_TEXT))
    const args = { session: RUN, replies: [approve(push.asked.id, push.text)] }
    await tool.gate!(args as never, ctx)
    const body = (await callDescription(tool, args, ctx))?.text?.body
    expect(body?.startsWith(`${push.text}\n\ndemo_push says:\n  mmm`)).toBe(true)
    expect(body?.endsWith("…")).toBe(true)
  })

  test("leaves the message out after approvals that fill the prompt, so that the cut takes none of them", async () => {
    const { command, whole, shown } = await bodiesOfCommand(MAX_APPROVAL_TEXT)
    expect([whole, shown]).toEqual([command, command])
  })

  test("cuts the message after approvals one character short of filling the prompt, and none of them", async () => {
    const { command, shown } = await bodiesOfCommand(MAX_APPROVAL_TEXT - 1)
    expect(shown).toBe(`${command}…`)
  })

  test("is pinned with the message, so that a changed one changes the pin", async () => {
    const { service, ctx } = replySetup()
    const push = askPush(service, "topic", "Fast-forward.")
    const args = { session: RUN, replies: [approve(push.asked.id, push.text)] }
    const pin = async () => pinOf([DIRECTORY], (await wholeCallDescription(tool, args, ctx))!)
    const before = await pin()
    expect(await pin()).toBe(before)
    push.asked.metadata = { ...push.asked.metadata, message: "Replaces commits." }
    expect(await pin()).not.toBe(before)
  })
})
