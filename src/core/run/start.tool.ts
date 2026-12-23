import { DEFAULT_WAIT_SECONDS, WAIT_SECONDS_OPTION, startDeadline, type Deadline } from "../deadline"
import { realOrGiven } from "../paths"
import type { Policy, Role } from "../role"
import { withService } from "../service/connect"
import { directoryOf } from "../service/directory"
import { roleNamed } from "../service/ready"
import { defineTool, type CallDescription, type CallValue, type ToolContext, type ToolSpec } from "../tool"
import { ownedSession } from "./owned"
import { startRun } from "./start"
import { START_TOOL_IDS, checkStart } from "./start.checks"
import { MAX_BRIEF, startInput, startOutput, type StartInput } from "./start.schemas"
import { targetOf, widensTargets, withWorktree } from "./target"

/** The `Model` value of a new session whose role names no model. */
const MODEL_UNNAMED = "the agent's, else the service's default"
/** The `Model` value of a continued or forked session whose role names a model. */
const MODEL_CHOICE_ELSE = "the role's choice on the session, else {model}"
/** The `Model` value of a continued or forked session whose role names no model, written whole since a template holds no template. */
const MODEL_CHOICE_ELSE_UNNAMED = "the role's choice on the session, else the agent's, else the service's default"
/** The `Session` value of a new session. */
const SESSION_NEW = "new"
/** The `Session` value of a start on a fork, with the id of the session it copies. */
const SESSION_FORKED = "a fork of {session}"

/** The model fact: the model the call names; else for a new session the role's model as written, or a template for what stands where it names none; else for a continued or forked one a template for the role's choice first. */
function modelFact(args: StartInput, role: Role): string | CallValue {
  if (args.model !== undefined) return args.model
  if (args.session === undefined) return role.model ?? { text: MODEL_UNNAMED }
  return role.model === undefined
    ? { text: MODEL_CHOICE_ELSE_UNNAMED }
    : { text: MODEL_CHOICE_ELSE, values: { model: role.model } }
}

/** The `Session` fact: a template for a new session or a fork, else the id of the session that is continued. */
function sessionFact(args: StartInput): string | CallValue {
  if (args.session === undefined) return { text: SESSION_NEW }
  return args.fork === true ? { text: SESSION_FORKED, values: { session: args.session } } : args.session
}

function descriptionOf(policy: Policy): string {
  const other = START_TOOL_IDS[policy === "write" ? "read-only" : "write"]
  return (
    `Start an OpenCode run under a role whose policy is \`${policy}\`, or continue one, and send it a brief. ` +
    "`role` is a role the person configured; `opencode_service_read` method `status` lists them, and a role of the other policy starts with " +
    `\`${other}\`. ` +
    `\`brief\` is the message that starts the run, 1 to ${MAX_BRIEF} characters. ` +
    "`directory` starts a new session there: an absolute path, the top level of a Git worktree, and the call's working directory when left out. " +
    "`session` continues the session of an earlier start instead, which takes the role's agent, ruleset and model; give one of the two, not both. " +
    "`fork` true with `session` starts on a copy of that session instead: the copy is set up as a continued session is, so its role may differ from the source's, and `session` is the copy, `forked_from` the source, and `new` true. " +
    "The source must be idle and stays as it was; a start that fails after the copy was made removes the copy. " +
    "`model` runs this role on another model than its own, written `<provider>/<model>` with an optional `#<variant>`: one `opencode_service_read` method `models` lists without a provider, or the role's own model or `alternate`. " +
    "It is checked before anything is created or changed, and stays this role's choice on the session and its forks until another is named; another role never runs on it. " +
    "Naming the model the role runs on without a choice takes the choice away, so the role follows the settings again. " +
    "Left out, the role's choice on the session applies, else the role's model, else the agent's own, else the service's default: `model_from` says which. " +
    "A session that something else moved to another model since these tools last set one stays on it (`model_from` `moved`), unless `model` is given or the role resolves to another model. " +
    "A run is refused on a model its caller answers with (finding `callers_model`), however the model was resolved, unless the role's `caller_model` is `allow`: name another `model`. " +
    (policy === "write"
      ? "The run may edit files inside its worktree, and starts only while no other session is running there. "
      : "The run has no edit tools and is denied the git commands that write; it keeps its shell. ") +
    "The call returns once the brief is admitted and does not wait for the turn: `opencode_run_read` waits for it and reads the result. " +
    "A session that is running is refused: a start needs it idle. " +
    "The session is read back before any brief is sent, and nothing is sent when it differs from what was set up. " +
    "`state` is `running` once the brief is admitted. It is `unknown` when its admission could not be confirmed: the brief may have been taken, so read the session before anything else, and send nothing again. " +
    "`note` says where the operating note went: an instruction entry of the session, or the head of the brief. " +
    "The call starts the service when it is not running; `service_started` says when it did. " +
    `A call ends within the \`${WAIT_SECONDS_OPTION}\` setting of its start, ${DEFAULT_WAIT_SECONDS} seconds unless set.`
  )
}

/**
 * The directory a start writes in: the continued session's own, else the real
 * path of the one a new session starts in.
 */
async function startDirectory(args: StartInput, ctx: ToolContext, deadline: Deadline): Promise<string> {
  const { session: sessionID } = args
  if (sessionID === undefined) return realOrGiven(await directoryOf(args, ctx))
  return withService(ctx, async (service) => (await ownedSession(service, sessionID, ctx.caller)).session.directory, {
    deadline,
  })
}

/** The start tool of `policy`: the same code for both, which differ in the roles they take and in their write class. */
function startToolOf(policy: Policy): ToolSpec<typeof startInput, typeof startOutput> {
  const write = policy === "write"
  return defineTool({
    id: START_TOOL_IDS[policy],
    title: write ? "Start an OpenCode write run" : "Start an OpenCode run",
    intent: write ? "About to start or continue a write run" : "About to start or continue a read-only run",
    description: descriptionOf(policy),
    toolset: "run",
    class: write ? "overwrite" : "add",
    async targets(args, ctx) {
      const deadline = startDeadline(ctx)
      return [await targetOf(await startDirectory(args, ctx, deadline), ctx, deadline)]
    },
    gate(args, ctx) {
      checkStart(args, policy, ctx)
    },
    async describe(args, ctx) {
      const { name, role } = roleNamed(args.role, ctx)
      const description: CallDescription = {
        facts: [
          { label: "Role", value: name },
          { label: "Agent", value: role.agent },
          { label: "Policy", value: role.policy },
          { label: "Model", value: modelFact(args, role) },
          { label: "Session", value: sessionFact(args) },
        ],
        text: { label: "Brief", body: args.brief },
      }
      if (!widensTargets(ctx)) return description
      return withWorktree(description, await startDirectory(args, ctx, startDeadline(ctx)), ctx)
    },
    bounds: {
      role: {
        kind: "prefix",
        separator: "/",
        description: "The roles a run may start under; a role's name cannot hold `/`, so each entry matches one role.",
      },
      brief_length: { kind: "max", description: "The most characters of the brief." },
    },
    measure: (args) => ({ role: args.role, brief_length: [...args.brief].length }),
    input: startInput,
    output: startOutput,
    execute: (args, ctx) => startRun(args, ctx, policy),
  })
}

/** Starts or continues a run under a role whose policy is `read-only`. */
export const opencodeRunStart = startToolOf("read-only")

/** Starts or continues a run under a role whose policy is `write`. */
export const opencodeRunStartWrite = startToolOf("write")
