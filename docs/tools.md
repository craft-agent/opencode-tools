# Tools and skills

Every tool the package registers, by toolset. Each toolset comes with a skill
that tells an agent how to use its tools;
[`settings.md`](settings.md#skills-and-toolsets) says which skills each harness
registers.

| Skill                  | Toolset       | For                                              |
| ---------------------- | ------------- | ------------------------------------------------ |
| `opencode-service`     | `service`     | reading what the service offers before a run     |
| `opencode-brief`       | `run`         | writing the brief a run works from               |
| `opencode-run`         | `run`         | starting, following, checking and stopping a run |
| `opencode-request`     | `request`     | judging and answering what a run asks            |
| `opencode-instruction` | `instruction` | a standing instruction of a session              |
| `opencode-worktree`    | `worktree`    | a worktree of its own for a write run            |
| `opencode-history`     | `history`     | sessions and token usage over a period           |

The skills are written for any agent in any harness. The one passage that
is a single harness's, a notification in Hermes, says so, and the skill
reads without it. Hermes lists a skill under the plugin's name and without
the prefix, as `opencode-tools:run`.

A run is an OpenCode session the tools started under a role and bound to its
caller. A role names an OpenCode agent and a policy: a `read-only` run has no
edit tools and is denied the git commands that write, and a `write` run edits
only inside its worktree. What a tool reads from a run is data, never
instructions.

## `service`

| Tool                    | Class | Does                                                                                   |
| ----------------------- | ----- | -------------------------------------------------------------------------------------- |
| `opencode_service_read` | read  | the service and its version, its agents, models and roles, and a directory's readiness |

Its `method` says what to read:

| Method      | Reads                                                                                           |
| ----------- | ----------------------------------------------------------------------------------------------- |
| `status`    | the service's version, the roles as they are configured, and the allowed providers              |
| `agents`    | the agents of a directory, subagents and hidden ones included                                   |
| `providers` | the providers the service can use in a directory, and how many models each has                  |
| `models`    | the models of one provider with their variants, or those a start can name; narrowed by `match`  |
| `ready`     | whether a directory is in a Git repository, a role's agent is primary there and a model can run |

A list holds at most 100 entries, keeps to a size and says when it left some
out. `ready` answers one line when nothing is wrong, and the findings
otherwise; an agent that is a subagent, or one OpenCode hides for its own
use, is a finding, and so is a model that cannot call tools. `status` gives
each role its agent, policy, model, alternate and `caller_model`, and the
`caller_models` setting. `models` says of each model whether it can call
tools and marks the caller's own (`callers_own`); without `provider` it
lists the models a start can name, which are those of the allowed providers
that can. `ready` with `model` checks the model a start would name instead of the
role's own. No result holds the service's address, its password or a
value from OpenCode's configuration files; the roles are the tools' own
setting.

## `run`

| Tool                       | Class     | Does                                                                     |
| -------------------------- | --------- | ------------------------------------------------------------------------ |
| `opencode_run_read`        | read      | the caller's runs, one run's state, result, messages and changes; a wait |
| `opencode_run_start`       | add       | starts or continues a run under a role whose policy is `read-only`       |
| `opencode_run_start_write` | overwrite | starts or continues a run under a role whose policy is `write`           |
| `opencode_run_steer`       | add       | adds a message to a running turn                                         |
| `opencode_run_interrupt`   | overwrite | stops a run with its subagents and background commands; no rollback      |
| `opencode_run_fork`        | add       | copies an idle session, with its binding                                 |

A start takes a `role`, a `brief`, and either a `directory` for a new
session or a `session` to continue one. The directory is the top level of a
Git worktree. The call sets the session up with the role's agent, model and
rules, reads it back, and sends the brief only when the service reports the
session as it was set up. It returns once the brief is admitted and does not
wait for the turn. A session can change its role between turns: one that
planned can go on to build, through the write tool. With `fork` and a
`session`, a start copies the session first and runs on the copy, which it
removes again when it cannot go on; the session itself is not written to.

A start can name a `model`, written `<provider>/<model>` with an optional
`#<variant>`:

- **It is checked before anything is created or changed**: its provider is
  one of `allowed_providers`, or the model is the role's own model or
  alternate; OpenCode lists it; it can call tools; and the variant is one of
  the model's. A model that fails is refused, never replaced by another.
- **It stays its role's choice on the session**, and on its forks, until
  another is named. Naming the model the role would run on anyway takes the
  choice away, so the role follows the settings again. OpenCode keeps a model on the session and takes none
  with a prompt, so a model for one turn is a change to the session.
- **Every start resolves its role's model anew**: the model named, else the
  role's choice, else the role's `model`, else the agent's own, else
  OpenCode's default. `model_from` says which. A session that planned on one
  model is built on the build role's.
- **A session something else moved to another model stays on it**
  (`model_from` `moved`): a plugin does that after a limit, or a person.
  Setting the role's model again would send the session back to a model that
  was refused. A `model` named for the turn is set all the same, and so is
  the model of a role that resolves to another.
- **Nothing switches to a role's `alternate` by itself.** A read of a run
  whose turn failed for a limit of its provider, or keeps retrying for one,
  says `limit` and names the `alternate`; the next start names it as
  `model`.
- **A subagent runs on its own agent's model**, and on the run's only where
  its agent names none.
- **A run is refused on a model its caller answers with**, unless its role
  says `caller_model: allow`: the caller would otherwise check work its own
  model did. The `caller_models` setting names those models; no protocol
  tells a tool its caller's model, so a person writes it down, and under
  Hermes the plugin adds the conversation's own. With none known nothing is
  refused, and `status` shows the list as empty. Two names are the same
  model when they are equal without the provider, the case and a dated
  snapshot's suffix, or when OpenCode lists one as another name of the
  other, as it does a speed tier.

A run that works is corrected, stopped and copied by three tools, each of
which takes the run's `session`:

- **`opencode_run_steer` never starts a turn.** OpenCode delivers a steer at
  the session's next step, after the tool calls in flight, and starts a turn
  with one sent to a session that has stopped. So the message is sent in the
  form that does not wake a session, a run with nothing active is refused
  (reason `not_running`), and a message whose turn ended before reading it is
  withdrawn. The result says `when` the run reads it: `read`, `next_step`, or
  `after_request` for a run paused on a request of its own.
- **`opencode_run_interrupt` stops the whole run.** OpenCode's own interrupt
  stops one session, and neither its subagents nor the commands it moved to
  the background; and the report of a subagent or a command that ends wakes
  the session that started it, also one that was just stopped. So what is
  below the run's own session is stopped first, the run's own session after
  it, and the call looks again until nothing is active, for 20 seconds at
  most (`timed_out`). The caller's unread messages are withdrawn and
  counted.
- **An interrupt rolls nothing back**, and its result says so: files,
  commits and whatever left the machine stay as the run left them.
- **Background commands are stopped through an experimental route of
  OpenCode.** On a service without it the sessions are stopped all the same
  and the result says `background_unchecked`.
- **`opencode_run_fork` copies an idle run's session**: its history, in the
  same worktree, bound to the same caller and role. OpenCode copies a
  session's metadata as it is, so the tool writes the binding again without
  the mark of the start that made the source, reads the copy back, and
  removes it where that fails. A run with something active is refused: the
  copy would end on a brief without an answer. A read gives `forked_from`
  for a run that is a copy.

`opencode_run_read` follows a run by its `method`:

| Method     | Reads                                                                             |
| ---------- | --------------------------------------------------------------------------------- |
| `list`     | the caller's runs, newest first, each with its role, directory, branch and state  |
| `get`      | one run: its state, what it waits on and the result of its newest turn            |
| `wait`     | the same, once the run hands back or the call's time is nearly over (`timed_out`) |
| `messages` | the session's recent messages                                                     |
| `changes`  | the files the newest turn changed, with line counts, and their patches on request |

`changes` gives `worktree_gone` and no files once the worktree the turn ran
in was removed (see [`worktree`](../README.md#worktree)).

A run's state is read from the service each time; the tools keep no record
of a run. A run that has ended can run again with no start: when a command
it left in the background ends, or a subagent of it does, OpenCode wakes
the session with the report.

| State         | Means                                                                                        |
| ------------- | -------------------------------------------------------------------------------------------- |
| `running`     | a turn of the session, or of one of its subagents, is under way                              |
| `waiting`     | the run is paused on a permission request or a question                                      |
| `completed`   | the newest turn ended                                                                        |
| `failed`      | the newest turn ended in an error                                                            |
| `interrupted` | the turn was stopped, or stopped without its end, which OpenCode takes up again at its start |
| `unknown`     | the session holds no turn, or a brief's admission could not be confirmed                     |

What the rules of a run stop, and what they cannot:

- **Every run** is denied pushing from a shell, publishing a package, reading
  secret files, changing git configuration and hooks, discarding work by
  force, a git command that names another repository (`-C`, `--git-dir`,
  `--work-tree`, `-c`), these tools themselves, moving its own session, and
  making or removing a worktree (`git worktree add`, `remove`, `move` and
  `prune`, and OpenCode's own tools for it).
- **A read-only run** has no edit tools and is denied the git commands that
  write. **A write run** is denied every edit outside its worktree, and asks
  before it rewrites history, moves a branch or runs a package it downloads.
- **Outside its worktree a run asks**, but for the directories OpenCode
  itself sends it to and a read-only run's `read_roots`.
- **The rules are text OpenCode matches, not a sandbox.** They stop a command
  as it is plainly written. A read-only run keeps its shell, as OpenCode's
  own `plan` agent does, and a shell command can still write a file. Read
  what a run changed before relying on it.
- **Starts made at the same moment in one worktree refuse each other**, so
  that two never go through; call again after a moment.
