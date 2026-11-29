import { startDeadline } from "../deadline"
import { isToolError } from "../errors"
import { modelText, type Policy } from "../role"
import { runtimeOf } from "../runtime"
import { withService, type ServiceConnection } from "../service/connect"
import { loadLocation } from "../service/location"
import { allowedProvidersOf, callerModelsOf } from "../service/options"
import type { SessionEntry } from "../service/reply"
import type { ToolContext } from "../tool"
import { bindingOf } from "./binding"
import { noteFor } from "./note"
import { noteOf } from "./options"
import { refuseBusy, refuseRivalStart } from "./start.busy"
import { checkStart, type CheckedStart } from "./start.checks"
import { resolveStartRole } from "./start.model"
import { bindingFor, rulesetFor } from "./start.plan"
import { UNCONFIRMED_ADMISSION, placeNote, sendBrief, textOf } from "./start.prompt"
import type { NotePlace, StartInput, StartOutput, StartState } from "./start.schemas"
import {
  createSession,
  forgetModel,
  forkSession,
  reconfigureSession,
  readBack,
  removeSession,
  unmarkSession,
  type SessionSetup,
} from "./start.setup"
import { continuedTarget, newTarget, type StartTarget } from "./start.target"

/** What every step of one start needs. */
type StartCall = CheckedStart & { args: StartInput; ctx: ToolContext; policy: Policy }

/**
 * Starts a run under a role, or continues one, and returns once the brief is
 * admitted. What the arguments and the settings decide is checked before a
 * service is contacted; then the role is resolved, the session is created (or
 * set up again), read back and checked against what was set up, looked
 * at for another start's mark, given the operating note and sent the brief.
 * A start on a fork (`fork`) checks the session it copies as a continue does,
 * then copies it and sets the copy up as a continued session; the session
 * itself is never written to. Until the brief is sent, a start that gives up
 * takes back what it did: a session it created, or a copy it made, is
 * removed, one it continued is unmarked.
 */
export async function startRun(args: StartInput, ctx: ToolContext, policy: Policy): Promise<StartOutput> {
  const deadline = startDeadline(ctx)
  const call: StartCall = { ...checkStart(args, policy, ctx), args, ctx, policy }
  const { session: sessionID } = args
  if (sessionID === undefined) {
    const target = await newTarget(args, ctx, policy, deadline)
    return withService(ctx, (service) => proceed(service, target, call), { deadline })
  }
  return withService(
    ctx,
    async (service) => proceed(service, await continuedTarget(service, sessionID, ctx, policy), call),
    { deadline },
  )
}

/**
 * Creates the session of a new run, or sets `session` up again: the session
 * that is continued, or its copy, which is removed where that fails.
 */
async function setUpSession(
  service: ServiceConnection,
  setup: SessionSetup,
  session: SessionEntry | undefined,
  copied: boolean,
): Promise<string> {
  if (session === undefined) return createSession(service, setup)
  try {
    await reconfigureSession(service, session, setup)
  } catch (error) {
    await (copied ? removeSession(service, session.id) : forgetModel(service, session))
    throw error
  }
  return session.id
}

/** The steps of a start once the service is connected and the worktree is known. */
async function proceed(service: ServiceConnection, target: StartTarget, call: StartCall): Promise<StartOutput> {
  const { args, ctx, policy, name, role, named } = call
  const { worktree, directory, session: source } = target
  await loadLocation(service, directory, ctx)
  const sourceBinding = bindingOf(source?.metadata)
  const held = source && { model: source.model, binding: sourceBinding }
  const resolved = await resolveStartRole(service, directory, {
    name,
    role,
    allowedProviders: allowedProvidersOf(ctx.options),
    callerModels: callerModelsOf(ctx.options),
    held,
    ...(named !== undefined && { named }),
  })
  await refuseBusy(service, { policy, worktree, session: source })

  const ruleset = await rulesetFor(service, policy, ctx)
  const binding = bindingFor(ctx, worktree, {
    role: name,
    previous: args.fork === true ? undefined : sourceBinding,
    source: sourceBinding,
    named,
    resolved,
  })
  const note = noteFor(policy, noteOf(ctx.options), role.note)

  const copy = args.fork === true && source !== undefined ? await forkSession(service, source.id) : undefined
  const forked = copy !== undefined
  const session = copy ?? source
  // A copy is a session this call made, as a new one is, though it is set up as a continued one is.
  const created = session === undefined || forked
  const setup: SessionSetup = {
    agent: resolved.agent,
    model: resolved.model,
    ruleset,
    binding,
    directory,
  }

  const sessionID = await setUpSession(service, setup, session, forked)
  const takeBack = () => (created ? removeSession(service, sessionID) : unmarkSession(service, session, setup))

  let place: NotePlace
  try {
    await readBack(service, sessionID, setup, !created)
    await refuseRivalStart(service, directory, sessionID, runtimeOf(ctx).now())
    place = await placeNote(service, sessionID, note)
  } catch (error) {
    await takeBack()
    throw error
  }

  let state: StartState
  try {
    state = await sendBrief(service, sessionID, textOf(args.brief, note, place))
  } catch (error) {
    if (isToolError(error)) await takeBack()
    throw error
  }
  return {
    session: sessionID,
    new: created,
    ...(forked && source !== undefined && { forked_from: source.id }),
    role: name,
    agent: setup.agent,
    policy,
    model: modelText(setup.model),
    model_from: resolved.from,
    ...(resolved.dropped !== undefined && { choice_dropped: resolved.dropped }),
    directory,
    branch: worktree.branch,
    state,
    note: place,
    service_started: service.started,
    ...(state === "unknown" && { message: UNCONFIRMED_ADMISSION }),
  }
}
