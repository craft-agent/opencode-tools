import type { Binding } from "../run/binding"
import { multilineOf } from "../run/read.text"
import { UNSAFE_CHARACTERS } from "../text"
import type { CallDescription, CallFact, CallMeasure } from "../tool"
import type { PendingPermission } from "./pending"
import { approvalLength, inSendingOrder, type Plan } from "./reply.plan"
import type { Answer } from "./reply.schemas"
import { MAX_APPROVAL_TEXT } from "./text"

/** The bound on how many approvals a call gives. */
export const APPROVALS_BOUND = "approvals"

const TEXT_LABEL = "Replies"
const BLOCK_SEPARATOR = "\n\n"
/** Set before each line of a tool's message, so that a heading inside it is not read as the prompt's own. */
const MESSAGE_INDENT = "  "

/** A text of a call on one line: whatever moves or reorders text becomes a space. */
function oneLine(text: string): string {
  return text.replace(UNSAFE_CHARACTERS, " ").trim()
}

function answerText(answer: Answer): string {
  return Object.entries(answer)
    .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(", ") : String(value)}`)
    .join("; ")
}

/** The approvals of the plan in the order they are sent. */
function approvalsOf(plan: Plan) {
  return inSendingOrder(plan).flatMap((reply) => (reply.decision === "once" ? [reply.pending] : []))
}

/** A block for each approval whose tool says something of its call, in the order given: a line naming the action, then the message, indented. */
function messageBlocks(approvals: readonly PendingPermission[]): string[] {
  return approvals.flatMap(({ action, toolMessage }) => {
    const message = multilineOf(toolMessage ?? "").trim()
    if (message === "") return []
    const lines = message.split("\n").map((line) => (line.trim() === "" ? "" : `${MESSAGE_INDENT}${line}`))
    return [[`${oneLine(action)} says:`, ...lines].join("\n")]
  })
}

/**
 * What the call does, for the person approving it: the run's role, the
 * actions approved and how many requests are rejected and answered; the text
 * is the approvals' own texts, whole, then a line for each rejection and each
 * answer, and last what the approved requests' tools say of their calls. The
 * approvals come first so that a prompt shows them whole.
 */
export function describeReplies(plan: Plan, binding: Binding): CallDescription {
  const approvals = approvalsOf(plan)
  const rejections = plan.flatMap((reply) =>
    reply.decision === "reject"
      ? [
          `Reject ${oneLine(reply.pending.kind === "permission" ? reply.pending.action : reply.pending.title)}: ${oneLine(reply.reason)}`,
        ]
      : [],
  )
  const answers = plan.flatMap((reply) =>
    reply.decision === "answer" ? [`Answer ${oneLine(reply.pending.title)}: ${oneLine(answerText(reply.answer))}`] : [],
  )

  const facts: CallFact[] = [{ label: "Role", value: binding.role }]
  if (approvals.length > 0) facts.push({ label: "Approves", value: approvals.map(({ action }) => action).join(", ") })
  if (rejections.length > 0) facts.push({ label: "Rejects", value: String(rejections.length) })
  if (answers.length > 0) facts.push({ label: "Answers", value: String(answers.length) })

  // A cut keeps one character less than the limit and adds an ellipsis: after texts that fill it, a message would hide their last character.
  const messages = approvalLength(plan) >= MAX_APPROVAL_TEXT ? [] : messageBlocks(approvals)

  const blocks = [
    approvals.map(({ text }) => text).join(BLOCK_SEPARATOR),
    [...rejections, ...answers].join("\n"),
    ...messages,
  ]
  return { facts, text: { label: TEXT_LABEL, body: blocks.filter((block) => block !== "").join(BLOCK_SEPARATOR) } }
}

/** What a grant can bound of the call: how many approvals it gives. */
export function measureReplies(plan: Plan): CallMeasure {
  return { [APPROVALS_BOUND]: approvalsOf(plan).length }
}
