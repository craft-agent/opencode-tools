# Permissions

Which calls each harness asks a person about, and how a job no one watches
runs its writes under a grant.

## Reads and writes

Every read tool is named `<prefix>_<domain>_read`. Reads can run unasked;
writes are confirmed by the harness.

| Harness     | Reads without asking                                                                                             |
| ----------- | ---------------------------------------------------------------------------------------------------------------- |
| Claude Code | the rule `mcp__plugin_opencode-tools_opencode-tools__*_read` in `permissions.allow` of `~/.claude/settings.json` |
| Codex       | always; Codex runs tools that declare `readOnlyHint` unasked, as the read tools do                               |
| Grok Build  | `grok --allow 'MCPTool(opencode-tools__*_read)' --allow 'MCPTool(opencode_*_read)'` (both rules; see below)      |
| Antigravity | the rule `mcp(opencode-tools_opencode-tools/<tool id>)` in `permissions.allow`, one for each read tool           |
| Hermes      | always; the plugin asks only before a write                                                                      |

Where a write is asked about, and where it is not:

- **Codex** asks before every write because of the plugin's approval mode.
  Under `codex exec` it refuses with "MCP tool call requires approval, but
  approval policy is never". For bounded jobs, see
  [Writes no one is there to approve](#writes-no-one-is-there-to-approve).
- **Grok Build** under `grok -p` refuses a write it cannot ask about, unless it
  is allowed beforehand.
- **Grok Build** calls the plugin's tools through its `use_tool` tool, and the
  agent often names a tool without its server first. Grok checks the rules
  against the name as given, so the server-qualified rule alone does not match
  that first call. The second rule matches the short name; a write still
  matches neither.
- **Antigravity** asks before any MCP tool no rule allows, reads included, and
  names the plugin's server `opencode-tools_opencode-tools` (plugin,
  then server). `agy -p` refuses a tool it cannot ask about.
- **Hermes** `hermes chat -q` refuses a write it cannot ask about; `hermes -z`
  and `--yolo` skip approval, so writes then run unasked. For bounded jobs, see
  [Writes no one is there to approve](#writes-no-one-is-there-to-approve).

A call a tool's `gate` refuses never runs, whatever the answer. Neither does
one the tool finds it must refuse while it describes the call for the prompt,
such as a call on a session that is gone. Hermes refuses both before it asks,
so no prompt shows them, and blocks the call with the tool's error. Claude
Code, Codex, Grok Build and Antigravity draw their own prompt before the MCP
server sees the call, so they may still ask about it; the server or the tool
itself then refuses it.

Hermes also shows what a call carries, as far as the tool can tell. When it
cannot, because what it reads is out of reach, the card names only what the
tool is about to do and its targets. A tool for which that is not enough, such
as an answer to a run's request, is refused instead, with the reason, and can
be called again once that is fixed. The other harnesses show the call's
arguments either way.

## One answer for every worktree

An answer Hermes keeps ("always", or for the session) is kept for one tool
and the target its card shows, which for a run is its worktree's directory. A
job with a worktree of its own therefore asks again at every step. With
`target_worktree_root` on, a write in a worktree under `worktree_root` names
that root as its target, with a `/` at its end, so one answer for each tool
covers the next jobs too. It is off by default.

```yaml
plugins:
  entries:
    opencode-tools:
      settings:
        worktree_root: ~/worktrees
        target_worktree_root: true
```

- **One answer covers that tool in every linked worktree under the root**, of
  any repository, whoever made the worktree. The card shows the root as
  `Target` and the worktree the call is in, by its path under the root, as
  `Worktree` (`From` where the call enters another one).
- **A main checkout, a clone of its own and anything outside the root keep
  their own target.** So planning in a checkout, and entering a worktree from
  it, are still asked about once for each checkout. Jobs that each have a
  clone need [one more setting](#jobs-in-clones-of-their-own).
- **Think twice before keeping an answer for `opencode_request_reply`.** It
  approves the commands a run asks to run, and with an answer kept no person
  sees them first. Answer it once at a time to go on seeing each one.
- **What is refused stays refused**: `never_approve`, the requests that can
  only be rejected, `protected_dirs` and a run's own rules are as before.
- **A kept answer has no expiry and no log**, unlike a grant. To take one
  back, remove its entry from `command_allowlist` in the profile's
  `config.yaml`; Hermes reads the list again before each call.
- **Turning the setting on leaves earlier answers and grants for a single
  worktree unused.** A grant covers these calls when its targets name the
  root, by its real path and with the `/` at its end.

An answer can also be written down before the first job, one entry for each
tool, with the root's real path (absolute, without `~`, with every symlink
resolved, as `realpath` prints it) and a `/` after it. A card may show the
path with `\` before some characters, which are not part of it. A character
outside ASCII is written as JSON escapes it, `\u00e9` for `é`; for such a path
it is easier to answer "always" once and take the entry Hermes wrote.

```yaml
command_allowlist:
  - 'plugin_rule:opencode-tools:opencode_run_start_write:["/home/me/worktrees/"]'
  - 'plugin_rule:opencode-tools:opencode_worktree_leave:["/home/me/worktrees/"]'
```

Hermes looks at this list before it asks whether a person is there, so an
entry covers a cron job too, also with `approvals.cron_mode: deny`. A session
a webhook starts gets no tool at all, whatever the list holds (see
[Hermes conversations](hermes.md)).

The other harnesses keep an answer for a tool or a whole server, never for a
target, so there the setting changes only which targets a grant has to name.

### Jobs in clones of their own

A linked worktree shares its `.git` with the checkout it came from: the
settings, the hooks and every branch. Where each job gets a clone instead, to
keep it in a sandbox or out of the other jobs' reach, turn on
`target_worktree_root_clones` as well. A clone under `worktree_root` then
counts as a linked worktree does: its card shows the root as `Target` and the
clone as `Worktree`, and the answers and grants for the root cover it.

```yaml
plugins:
  entries:
    opencode-tools:
      settings:
        worktree_root: ~/jobs
        target_worktree_root: true
        target_worktree_root_clones: true
```

- **Keep nothing but jobs under the root.** Git cannot tell a job's clone from
  a checkout you work in, so an answer kept for the root covers every
  repository below it, one you put there later included.
- **Entering a worktree from a clone under the root is covered too**, once an
  answer for `opencode_worktree_enter` is kept for the root.
- **`opencode_worktree_leave` still refuses a clone**, as it refuses every main
  checkout. Whoever makes the clones removes them.
- **Some checkouts keep their own target**: one at the root itself, a
  submodule, and one whose git directory is not the `.git` folder inside it.
- **It does nothing by itself**, without `target_worktree_root`. It is off by
  default.

## Writes no one is there to approve

A grant limits a job's writes to one tool, for at most 90 days. The person
decides the rest: the targets (named ones, or `*` for any), the bounds the
tool declares (one left out is no limit) and the calls per hour (left out,
any number). Every call made under a grant is logged. A grant never
overrides the host's permissions. The
[conventions](conventions.md#writes-no-one-is-there-to-approve) give the
contract.

1. In a session where a person answers, supply the key described under
   [Settings](settings.md), turn on the `grants` toolset alongside the job's
   toolset, and ask the agent to delegate. It calls `opencode_grant_create`;
   the prompt shows the tool, targets, rate, days, every bound the tool
   declares (`no limit` for one left out) and the reason.
   Approve once.
2. Set the same key and `unattended` for the job only, for example
   `OPENCODE_TOOLS_UNATTENDED=true`. Otherwise grants are not checked.
3. Let the host allow the write tool in that run, as below. The grant still
   bounds each call.
4. Revoke with `opencode_grant_revoke`, or list grants and their use with
   `opencode_grant_read`.

What lets a write reach the package when no one can answer:

- **Claude Code** `claude -p` needs the tool in `--allowedTools`, as
  `mcp__plugin_opencode-tools_opencode-tools__opencode_note_create`.
- **Codex** `codex exec` needs `approval_mode = "approve"` for that tool under
  the plugin's MCP server in `config.toml`
  (`[mcp_servers.<server>.tools.<tool>]`), since the plugin's default asks
  before every write.
- **Grok Build** `grok -p` needs both allow rules:
  `--allow 'MCPTool(opencode-tools__opencode_note_create)'` and
  `--allow 'MCPTool(opencode_note_create)'`, for the qualified and short names
  described under [Reads and writes](#reads-and-writes).
- **Antigravity** `agy -p` needs
  `mcp(opencode-tools_opencode-tools/opencode_note_create)` in
  `permissions.allow`.
- **Hermes** `hermes chat -q` denies by `approvals.single_query_mode` unless
  allowed. `-z` and `--yolo` skip approvals and run the write; the grant is
  then the only bound.

### Limits

- A run with every approval skipped (Hermes `-z` or `--yolo`, an
  always-approve mode, or an explicit `allow` for `opencode_grant_create`)
  shows no prompt. A grant created there is not a
  person's answer, and it can be as wide as any target, no bound and no rate
  for 90 days: create grants only where the harness asks.
- An earlier copy of the grants directory put back whole is not detected.
  Expiry, at most 90 days, bounds what it can restore.
- Anyone who can read the key can sign grants. Keep it where the agent's
  tools cannot read it.

A Hermes gateway keeps the environment it started with; see
[Settings](settings.md) before changing the job's variables.
