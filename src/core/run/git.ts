import type { Deadline } from "../deadline"
import { ToolError } from "../errors"
import { exec, type ExecResult } from "../exec"
import { runtimeOf } from "../runtime"
import type { ToolContext } from "../tool"

/** How long one git command may take. */
export const GIT_TIMEOUT_MS = 10_000

const MS_PER_SECOND = 1000

/** The variables of the call's environment git is given, beside its own switches. */
const PASSED_VARIABLES = ["PATH", "HOME"] as const

/** The variable that tells git over SSH where the person's agent is; only a command that reaches a remote is given it. */
const NETWORK_VARIABLES = ["SSH_AUTH_SOCK"] as const

/**
 * The configuration every git command is given first: no hooks and no file
 * system monitor. A hook that fails makes a command fail whose work was done,
 * and a repository's hooks are not the caller's to run.
 */
const HOOKS_OFF = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"] as const

/** What differs from one git command to the next. */
export type GitOptions = {
  /** The command's own limit in milliseconds, instead of `GIT_TIMEOUT_MS`; the call's time still bounds it. */
  timeoutMs?: number
  /** Whether the command reaches a remote, which is then also given `SSH_AUTH_SOCK` when the call's environment has it. */
  network?: boolean
}

/** Switches that keep git from waiting on a person, from taking locks a person's own git needs, and from answering in another language. */
const GIT_SWITCHES: Readonly<Record<string, string>> = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_OPTIONAL_LOCKS: "0",
  LC_ALL: "C",
}

function gitEnvironment(env: Readonly<Record<string, string | undefined>>, network: boolean): Record<string, string> {
  const environment: Record<string, string> = {}
  for (const name of network ? [...PASSED_VARIABLES, ...NETWORK_VARIABLES] : PASSED_VARIABLES) {
    const value = env[name]
    if (value !== undefined) environment[name] = value
  }
  return { ...environment, ...GIT_SWITCHES }
}

/** Runs git with `args` in `cwd`, with prompts and hooks off, and returns what `exec` returns. */
export async function runGit(
  args: readonly string[],
  cwd: string,
  ctx: Pick<ToolContext, "signal" | "runtime">,
  deadline: Deadline,
  options: GitOptions = {},
): Promise<ExecResult> {
  const ownLimitMs = options.timeoutMs ?? GIT_TIMEOUT_MS
  const limitMs = deadline.within(ownLimitMs)
  let result: ExecResult
  try {
    result = await exec(["git", ...HOOKS_OFF, ...args], {
      cwd,
      env: gitEnvironment(runtimeOf(ctx).env, options.network === true),
      signal: ctx.signal,
      timeoutMs: limitMs,
    })
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      throw new ToolError("upstream_error", 'git is not installed, or "git" is not on PATH.')
    }
    throw error
  }
  if (result.timedOut) {
    throw limitMs < ownLimitMs
      ? deadline.ended("git to answer")
      : new ToolError("upstream_error", `git did not answer within ${ownLimitMs / MS_PER_SECOND} seconds.`)
  }
  return result
}
