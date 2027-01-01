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

Each job in a worktree or a clone of its own asks for its approvals anew;
[One answer for every worktree](permissions.md#one-answer-for-every-worktree)
says how one answer can cover the next jobs too.

The plugin reads four Hermes modules outside the plugin context it is handed:
the Node finder, the agent's working directory, its display language, and the
session context, which is where a tool call's conversation is.

## Approval cards

Hermes asks you before each call that writes, with a card. The card of an
answer to a run's requests shows, in this order, the run's directory and
role, the whole command or arguments of each request it approves, what it
rejects and answers, and what the tool that asked says of its call, such as
that a push needs a force. Its first line quotes the start of what that tool
says, when the answer approves one request, or gives the number of requests it
approves. A shell command has no such message, so its card starts with
`About to answer what a run asks`.

- **In the desktop app a card scrolls**, so read to its end before you allow
  the call. Only a text over 2000 characters is cut, and the card says so.
- **A push notification of Hermes Mobile shows only the first lines of a
  card**, which can end before the command itself. The first line can say what
  is approved, but not all of it. Open the conversation and read the card
  there; do not allow a call from the notification.
- **A chat platform cuts a card from its end**: Discord after 300 characters,
  Telegram and Slack after 500. A tool's message stands last, so all but its
  first line is often missing there, and the agent is told to say in the
  conversation what it adds. Where a long directory leaves no room for that
  first line, the card starts with `About to answer what a run asks`.

## Notifications

A conversation in a chat, or one that began in Hermes' desktop app, Webapp or
Hermes Mobile, can be told when a run it started stops, so the agent does not
hold a turn open waiting. It is off until you turn on two things:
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
  platform or in a conversation one of Hermes' apps started, the result also
  carries `notification`, and the agent ends its turn. At the run's next
  stop (completed, failed, interrupted, waiting on a request, or retrying its
  provider), or after 20 minutes without one, the conversation gets one
  notice, which starts a turn.
- **A notice** says that it is a notification and not something a person
  typed, which run it is of, its state, the requests it waits on or the head
  of its reply, and what to read next. It has at most 4000 characters; a
  request is shown whole or counted as left out, never cut inside.
- **You see the agent's answer to a notice, not the notice**, in a chat and,
  where Hermes' `inject_message` takes `display_kind`, in an app's
  conversation too: the plugin hands the notice hidden there. With a Hermes
  without it, the desktop app, the Webapp and Hermes Mobile show the notice
  whole, as a row among your messages.
- **One run has one notifier at a time**, and a stop the agent has read
  itself is not told again. A gateway that restarts ends its notifiers; the
  agent's next read of a running run starts another. While it waits, a
  notifier asks the OpenCode service once a second.
- **An app's conversation is one the desktop app, the Webapp or Hermes
  Mobile started**, and it is told whichever client sends its turns. One the
  TUI started is not told, even when it is continued from an app. The
  desktop app and the Webapp show the turn a notice starts as it runs, and
  its reply stays in the conversation.
- **Hermes closes an app's conversation when nobody has it open**, once its
  last viewer has been gone for `sessions.orphan_end_grace_s` seconds (300
  by default), and a notice for a closed conversation is lost. To be told of
  a run that outlasts that, keep the app open, or raise the setting in the
  profile's `config.yaml`; `0` keeps a conversation open until it is closed
  in the app.

  ```yaml
  sessions:
    orphan_end_grace_s: 0
  ```

- **With `notify` on and Hermes' grant missing, or in a conversation Hermes
  has closed**, a result still says a notification follows and none does;
  Hermes' log names both causes.
- **A session the command line, the TUI or an editor started, and a cron
  job, get no notification.** They wait with
  `opencode_run_read` method `wait`, within `wait_seconds`. Hermes ends one
  tool call after `timeouts.tools.sequential_call` seconds, 420 by default,
  and the plugin ends a call 30 seconds after `wait_seconds`, so keep
  `wait_seconds` at least 30 below Hermes' limit.
