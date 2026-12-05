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

There is one toolset per domain; `service`, `run` and `request` are on by
default, and `instruction`, `worktree` and `history` are opt-in. A toolset
arrives with its first tool: one that no release carries yet is not a name
`toolsets` takes, and a tool that no release carries is not registered.

| Toolset       | Covers                                                                        |
| ------------- | ----------------------------------------------------------------------------- |
| `service`     | what the service offers, and whether a directory is ready for a run           |
| `run`         | starting, following, steering, stopping and copying a run                     |
| `request`     | what a run is paused on, and answering it                                     |
| `instruction` | the instruction entries a session keeps across turns                          |
| `worktree`    | a worktree of its own for a write run                                         |
| `history`     | sessions and token usage over a period                                        |
| `grants`      | delegating bounded writes for jobs where no person can answer; off by default |

[`docs/tools.md`](docs/tools.md) lists every tool with what it does and its
write class.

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
| [Tools](docs/tools.md)             | every tool, by toolset, with what it does and its write class                 |
| [Settings](docs/settings.md)       | the settings, their flags and variables, and where each harness reads them    |
| [Permissions](docs/permissions.md) | which calls each harness asks about, and grants for writes no one can approve |
| [Development](docs/development.md) | adding a tool, declaring its options, and the repository's layout             |
| [Conventions](docs/conventions.md) | how the tools are named and how they behave                                   |
| [Releasing](RELEASING.md)          | how a release is made                                                         |
| [Contributing](CONTRIBUTING.md)    | how to propose a change and get it merged                                     |

## License

[AGPL-3.0 with Commons Clause](LICENSE)
