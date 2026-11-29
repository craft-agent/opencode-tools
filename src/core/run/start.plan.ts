import { randomUUID } from "node:crypto"
import type { Policy } from "../role"
import { runtimeOf } from "../runtime"
import type { ServiceConnection } from "../service/connect"
import type { ModelRef } from "../service/resolve"
import { MAX_MODEL_TEXT } from "../service/schemas"
import type { ToolContext } from "../tool"
import { BINDING_VERSION, type Binding } from "./binding"
import { consumerRulesOf, readRootsOf } from "./options"
import type { Rule } from "./rule"
import { rulesetOf } from "./ruleset"
import { scratchDirectories, withResolved } from "./scratch"
import { choicesFor, type ResolvedStart } from "./start.model"
import type { Worktree } from "./worktree"

/** The ruleset of a run of `policy`: the package's rules, the consumer's for the policy, and the service's own directories and the read roots as the file system spells them. */
export async function rulesetFor(service: ServiceConnection, policy: Policy, ctx: ToolContext): Promise<Rule[]> {
  return rulesetOf({
    policy,
    scratch: await withResolved(scratchDirectories(runtimeOf(ctx).env, service.tmp)),
    readRoots: await withResolved(readRootsOf(ctx.options)),
    rules: consumerRulesOf(ctx.options)[policy] ?? [],
  })
}

/** What the binding of a start is made from, beside the call and the worktree. */
export type BindingParts = {
  role: string
  /** The binding of the session that is continued: it keeps the idle time its `moved` names. */
  previous?: Binding
  /** The binding of the session that is continued or copied, whose choices carry over. */
  source?: Binding
  /** The model this call names. */
  named?: ModelRef
  resolved: ResolvedStart
}

/** The binding of a start, marked with the time and a token of this call, naming the model it resolved and the choices of its role and the others. */
export function bindingFor(ctx: ToolContext, worktree: Worktree, parts: BindingParts): Binding {
  const { role, previous, source, named, resolved } = parts
  const choices = choicesFor(ctx, role, source, { named, resolved })
  return {
    v: BINDING_VERSION,
    caller: ctx.caller,
    role,
    repository: worktree.repository,
    branch: worktree.branch,
    starting: { at: runtimeOf(ctx).now(), token: randomUUID() },
    ...(previous?.moved !== undefined && { moved: previous.moved }),
    ...(Object.keys(choices).length > 0 && { choices }),
    // A text longer than a binding is read with would come back as none, and the start would fail on a binding it wrote itself.
    ...(resolved.bound.length <= MAX_MODEL_TEXT && { model: resolved.bound }),
  }
}
