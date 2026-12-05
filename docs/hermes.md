# Hermes conversations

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

## Notifications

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
