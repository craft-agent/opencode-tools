# opencode-tools

OpenCode tools for coding agents: start, follow, steer and answer sessions from another harness.

It runs in Claude Code, Codex, Grok Build, Antigravity, Hermes Agent and any
other MCP host. The tools need [Node.js](https://nodejs.org/) 24 or later and
[OpenCode](https://opencode.ai/) 2.4.2 or later, the version they are tested
against.

## Install

Install from a release, never from the default branch: only a release tag
carries the built `dist/`. In the commands below, `<version>` is a release's
version (`1.2.3`).

Each harness installs it as a plugin:

```sh
# Claude Code
claude plugin marketplace add craft-agent/opencode-tools#v<version>
claude plugin install opencode-tools@opencode-tools

# Codex
codex plugin marketplace add craft-agent/opencode-tools --ref v<version>
codex plugin add opencode-tools@opencode-tools

# Grok Build
grok plugin install craft-agent/opencode-tools@v<version> --trust

# Antigravity
agy plugin install https://github.com/craft-agent/opencode-tools/tree/v<version>

# Hermes Agent installs a commit: <sha> is the one the release tag names
gh api repos/craft-agent/opencode-tools/commits/v<version> --jq .sha
hermes plugins install craft-agent/opencode-tools --ref <sha>
hermes plugins enable opencode-tools
```

[`docs/install.md`](docs/install.md) covers any other MCP host, and what each
harness needs to know after installing.

## The OpenCode service

The tools reach the OpenCode service a person already runs, through
OpenCode's own client. When no service is running, a call starts one
(`opencode serve --service`) and leaves it running. A read does too, also
under `read_only`, and its result says so.

A call ends within `wait_seconds` of its start, 50 seconds unless you set it:
the service starting (up to 30 seconds), a directory loading and each request
(10 seconds) all draw on that one limit. A harness that ends a tool call
after a minute therefore never cuts one off. A call that runs out fails and
says what it was waiting for. The Hermes plugin ends a call 30 seconds after
the setting.

A service keeps the environment it was started with for every session it
later serves, a person's own included. So one the tools start is given only
what finds a person's programs and configuration: `PATH`, `HOME`, `USER`,
`LOGNAME`, `SHELL`, the locale (`LANG`, `LANGUAGE`, `LC_ALL`, `LC_CTYPE`,
`LC_MESSAGES`), `TERM`, `TMPDIR`, `TZ`, and `XDG_CONFIG_HOME`,
`XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME` and `XDG_RUNTIME_DIR`.
Nothing else of the harness's environment goes with it.

A provider key that lives only in a shell variable therefore does not reach
a service the tools start. Keep it in OpenCode's own service configuration,
or start the service yourself before the tools need it: a running service
is used as it is, and never restarted or stopped.

Asking about a directory opens it in OpenCode, as starting OpenCode there
would: the service keeps it as a project and loads its configuration, which
takes a moment the first time, and a few seconds in a service that has just
started. The tools wait for that, for up to fifteen seconds.

## Tools and skills

Each toolset comes with a skill that tells an agent how to use its tools, and
`run` with a second, `opencode-brief`, on writing the brief a run works from.
[`docs/settings.md`](docs/settings.md#skills-and-toolsets) says which skills
each harness registers.

There is one toolset per domain; `service`, `run` and `request` are on by
default, and `instruction`, `worktree` and `history` are opt-in. A toolset
arrives with its first tool: one that no release carries yet is not a name
`toolsets` takes, and a tool that no release carries is not registered.

| Toolset       | Covers                                                              |
| ------------- | ------------------------------------------------------------------- |
| `service`     | what the service offers, and whether a directory is ready for a run |
| `run`         | starting, following, steering, stopping and copying a run           |
| `request`     | what a run is paused on, and answering it                           |
| `instruction` | the instruction entries a session keeps across turns                |
| `worktree`    | a worktree of its own for a write run                               |
| `history`     | sessions and token usage over a period                              |

### `request`

| Tool                     | Class     | Does                                                                               |
| ------------------------ | --------- | ---------------------------------------------------------------------------------- |
| `opencode_request_read`  | read      | what a run and its subagents are paused on, each with its whole command            |
| `opencode_request_reply` | overwrite | answers a permission request `once` or `reject`, or answers or declines a question |

A run pauses when its rules ask before a tool call, or when it puts a
question. `opencode_request_read` reads what it is paused on by its `method`:

| Method | Reads                                                                                     |
| ------ | ----------------------------------------------------------------------------------------- |
| `list` | every permission request and question of the run's session and of its subagents' sessions |
| `get`  | one of them, and for an edit the patches of the files it would change                     |

A permission request comes with its `text`, what an approval lets run: the
whole command of a shell call, or another call's arguments as JSON. The
service's own request holds only the simple commands of a shell call, so the
text is read from the tool call in the session's messages. A question comes
with its fields: what was asked, the options and what each field takes.

`opencode_request_reply` takes the run's `session` and one to ten `replies`,
each a request and a decision:

| Decision | For                                 | Carries                                     |
| -------- | ----------------------------------- | ------------------------------------------- |
| `once`   | a permission request                | `text`, the request's text as the read gave |
| `reject` | a permission request, or a question | `reason`, which the run reads               |
| `answer` | a question                          | `answer`, a value for each field answered   |

- **An approval is for the one call.** OpenCode's third answer, which saves
  an approval for the whole project, is never sent.
- **An approval repeats the request's text**, and one that differs sends
  nothing. A harness that shows a call's arguments then shows what is
  approved, and no request is approved by its id alone.
- **A rejection always carries a reason**, and so does a declined question.
  The run reads it and goes on; without one OpenCode ends the turn.
- **Some requests can only be rejected**: one whose action matches
  `never_approve`, one a subagent asked that the run's own rules ask about,
  and one whose text an approval's prompt cannot show whole (over 2000
  characters, or holding characters that hide or reorder text). A question
  with a link to visit can only be declined. A person can still answer any
  of them in OpenCode.
- **Every reply of a call is checked before any is sent.** Approvals and
  answers are then sent before rejections, since OpenCode rejects every
  other pending request of a step along with one.
- **The result says what became of each reply** (`sent`, `gone`, `failed`,
  `not_sent`), names what a rejection took along, and carries the run's
  next state when it arrives within ten seconds.

### `instruction`

| Tool                          | Class     | Does                                             |
| ----------------------------- | --------- | ------------------------------------------------ |
| `opencode_instruction_read`   | read      | the instruction entries of a session             |
| `opencode_instruction_set`    | overwrite | sets an entry the session keeps across its turns |
| `opencode_instruction_remove` | overwrite | removes an entry                                 |

An instruction entry is a text OpenCode keeps on a session beside a key and
puts in front of its agent at every turn. The agent is told once of an entry
that is set, changed or removed: at the session's next step while it works,
else at the head of its next turn. A brief does not have to repeat what an
entry says.

- **A caller's key is `opencode-tools.<name>`**, given whole, the name of
  lower-case letters, digits, `_` and `-`, at most 40 characters. A value is a
  text of at most 8000 characters, and a session holds at most 20 entries of
  the package.
- **`opencode-tools.note` is the operating note**, which every start writes.
  A caller reads it, and can neither set nor remove it.
- **The tools show the package's entries only.** A session can hold a
  person's or a plugin's under other keys: `list` counts them and shows
  neither their keys nor their values.
- **An entry is a request to the agent, not a rule.** Nothing stops a command
  that goes against it; what a run may not do is its ruleset's to deny.
- **A subagent is not told.** A subagent's session has no entries, so an
  entry reaches it only through the run that starts it. A fork has its
  source's entries.
- **The entries are an experimental route of OpenCode.** On a service
  without it the three tools fail as `upstream_error`, and the operating
  note goes at the head of each brief instead.
- A set that changes nothing sends nothing and says so, and a remove of a
  key that is not there is no error.

### `worktree`

| Tool                      | Class     | Does                                                                          |
| ------------------------- | --------- | ----------------------------------------------------------------------------- |
| `opencode_worktree_enter` | add       | makes a worktree on a new branch and moves a run's session into it            |
| `opencode_worktree_leave` | overwrite | moves the sessions back, removes the worktree, deletes the branch once landed |

A session that planned in a checkout goes on as a write run in a worktree of
its own: `opencode_worktree_enter`, then `opencode_run_start_write` with the
same session. The tools make and remove the worktree with git themselves;
OpenCode's own worktree routes are not used, since what they do depends on
the plugins a setup has, and they make no branch.

- **A worktree is `<worktree_root>/<repository>/<branch>`**, the branch with
  every `/` as `-`, and the repository named after the last part of
  `origin`'s URL, else after the main checkout's folder. The branch is new,
  and starts at `origin`'s default branch after a fetch (`base` `default`) or
  at the checkout's own commit (`head`). A fetch that fails is a warning.
- **A session is moved only while its run is at rest.** OpenCode wakes a
  session it moves, and the wake takes up what waits for it: a run with
  something active, a turn with no end written, or anything in its inbox is
  refused, by the gate before anyone is asked.
- **A failed enter leaves nothing behind**: the session is moved back, and
  the worktree, the branch and the folders the call made are removed. Where
  the session cannot be brought back, nothing is removed under it, and the
  error names what is left.
- **A move does not change what a read says.** OpenCode runs an empty turn
  for a move; the tools note it in the session's binding, and a read gives
  the state and the result of the turn before. A move a person makes in
  OpenCode is not looked past.
- **`opencode_worktree_leave` checks everything before it moves anything**:
  the worktree is under `worktree_root`, is not the main checkout and is not
  locked, nothing runs in it, and it holds no modified, staged or untracked
  file. It moves the caller's sessions to the main checkout and counts the
  others, which their owners can still read and move.
- **A removal is never forced.** Where git refuses, the sessions are moved
  back and the call can be made again. Files git ignores go with the
  worktree.
- **A branch is deleted only once it has landed**: its tip is an ancestor of
  `origin`'s default branch after a fetch, and it still points there. A
  branch that is kept comes back with the reason; one merged by squashing is
  `not_landed`, since git cannot prove it landed.
- **`changes` of a turn that ran in a removed worktree** answers
  `worktree_gone` and no files: OpenCode reads a turn's files where the turn
  ran. The changes are on the branch.
- **Git runs with hooks off** and with `PATH`, `HOME` and, for a fetch,
  `SSH_AUTH_SOCK`: nothing else of the harness reaches a repository.

### `history`

| Tool                    | Class | Does                                                                |
| ----------------------- | ----- | ------------------------------------------------------------------- |
| `opencode_history_read` | read  | the sessions of a period and their token usage, never their content |

Off by default. `opencode_history_read` reads **every session the service
holds**, of every directory and whoever started it: the caller's runs,
another caller's and a person's own. It is the one tool that does: every
other tool still answers that a session which is not the caller's does not
exist. Enabling the toolset is what allows it; it has no setting of its own.

- **`list`** gives the sessions of a period, newest update first: `from` up
  to but not including `to`, each a date or an ISO 8601 date-time, or
  `days`, the last N calendar days, in an IANA `timezone` that is the
  machine's by default. It keeps the sessions of a `directory` and those
  below it, of an `agent`, of a `model`, of a `kind` (`root` by default,
  `subagent` or `all`), the caller's `own`, and with `archived` the archived
  ones too. A result that was cut says the `next_offset` to go on from.
- **`get`** reads one session and the sessions below it at any depth.
- **`usage`** totals the tokens used in a period, by any of `model`,
  `agent`, `directory`, `kind` and `day` (`group_by`). It counts the
  assistant messages created in the period, each under its own model and
  agent; a session's own totals, which a list shows, cover its whole life
  and are not used.
- **Usage is read one of two ways, and `source` says which.** With nothing
  filtered and groups of `model` and `day` only, the service's own
  statistics answer in seconds. Anything else, and a service without the
  statistics, reads every session's messages a few sessions at a time: a
  month on a machine in daily use took a minute, where the statistics took
  four seconds. Both count the same messages.
- **A result that could not read everything says so.** `partial` comes with
  `unread`: the sessions or days not read before the call's time ended, and
  the messages still being written. The call succeeds, a session counts
  whole or not at all, and the newest are read first: a narrower period, or
  a longer `wait_seconds`, reads the rest.
- **No content is returned**: no message, no tool call, no metadata. A
  title comes only with `titles`, a cost only with `costs`; a cost is what
  the service recorded in US dollars and is 0 where a provider reports none.
- **Tokens are five parts that do not overlap**: `input`, `output`,
  `reasoning`, `cache_read` and `cache_write`. No sum of them is given.
- **Only the service is read**, never its database, and the statistics are
  an experimental route of OpenCode: without it usage is counted from the
  messages.

### Grants (`grants`)

Off by default. Delegates bounded writes for jobs where no person can answer;
see [Writes no one is there to approve](docs/permissions.md#writes-no-one-is-there-to-approve).

| Tool                    | What it does                                             | Class          |
| ----------------------- | -------------------------------------------------------- | -------------- |
| `opencode_grant_create` | ask a person to delegate one tool's writes within limits | administrative |
| `opencode_grant_read`   | list grants and their use, or read the usage log         | read           |
| `opencode_grant_revoke` | remove a grant so no more calls run under it             | overwrite      |

## Hermes conversations

In Hermes a run belongs to the conversation that started it.

- **A conversation is a chat, its thread and its sender, in one profile.** It
  keeps its runs after `/new`, a compressed context or a gateway restart.
  Another chat, another thread, another sender or another profile does not
  see them, and two people in one group chat each see only the runs they
  started themselves. A session at the command line, in the TUI or in the
  desktop app is a conversation of its own.
- **A delegated subagent gets no tool.** Every call it makes is refused, and
  it is told to hand what it needs back to the agent that delegated to it:
  it would otherwise answer a run's requests in its delegator's name.
- **A session no person converses in gets no tool**: another agent's request
  (`a2a`), a request to Hermes' API server, and a webhook.
- **Which profiles get the tools is Hermes' own setting.** Enable the plugin
  in each profile that should have them, with `hermes plugins enable` under
  that profile, and narrow its toolsets per platform with `hermes tools`. The
  package names no profile.

The plugin reads four Hermes modules outside the plugin context it is handed:
the Node finder, the agent's working directory, its display language, and the
session context, which is where a tool call's conversation is.

### Notifications

A conversation in a chat can be told when a run it started stops, so the agent
does not hold a turn open waiting. It is off until you turn on two things:
the plugin's `notify`, and Hermes' own grant for the plugin to start a turn.

```yaml
plugins:
  entries:
    opencode-tools:
      allow_gateway_injection: true
      settings:
        notify: true
```

- **When a call's result shows a run `running`**, in a chat on a messaging
  platform, the result also carries `notification`, and the agent ends its
  turn. At the run's next stop (completed, failed, interrupted, waiting on a
  request, or retrying its provider), or after 20 minutes without one, the
  conversation gets one notice, which starts a turn.
- **A notice** says that it is a notification and not something a person
  typed, which run it is of, its state, the requests it waits on or the head
  of its reply, and what to read next. It has at most 4000 characters; a
  request is shown whole or counted as left out, never cut inside. You see
  the agent's answer to it, not the notice.
- **One run has one notifier at a time**, and a stop the agent has read
  itself is not told again. A gateway that restarts ends its notifiers; the
  agent's next read of a running run starts another. While it waits, a
  notifier asks the OpenCode service once a second.
- **With `notify` on and Hermes' grant missing**, a result still says a
  notification follows and none does; Hermes' log names the setting.
- **A session at the command line, in the TUI, in the desktop app or in an
  editor, and a cron job, get no notification.** They wait with
  `opencode_run_read` method `wait`, within `wait_seconds`. Hermes ends one
  tool call after `timeouts.tools.sequential_call` seconds, 420 by default,
  and the plugin ends a call 30 seconds after `wait_seconds`, so keep
  `wait_seconds` at least 30 below Hermes' limit.

## Documentation

| Document                           | What it covers                                                                |
| ---------------------------------- | ----------------------------------------------------------------------------- |
| [Install](docs/install.md)         | every harness's install steps and what to know after installing               |
| [Settings](docs/settings.md)       | the settings, their flags and variables, and where each harness reads them    |
| [Permissions](docs/permissions.md) | which calls each harness asks about, and grants for writes no one can approve |
| [Development](docs/development.md) | adding a tool, declaring its options, and the repository's layout             |
| [Conventions](docs/conventions.md) | how the tools are named and how they behave                                   |
| [Releasing](RELEASING.md)          | how a release is made                                                         |
| [Contributing](CONTRIBUTING.md)    | how to propose a change and get it merged                                     |

## License

[AGPL-3.0 with Commons Clause](LICENSE)
