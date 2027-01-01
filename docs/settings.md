# Settings

Every entry point takes the same settings. A flag wins over its environment
variable, and a setting in Hermes's configuration wins over the variable too.

| Setting                       | Flag                            | Variable                                     | Meaning                                                                                                                                                                                                                                                            |
| ----------------------------- | ------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `toolsets`                    | `--toolsets`                    | `OPENCODE_TOOLS_TOOLSETS`                    | the toolsets that are on, or `all`; default those `src/project.ts` names                                                                                                                                                                                           |
| `read_only`                   | `--read-only`                   | `OPENCODE_TOOLS_READ_ONLY`                   | registers no tool that writes; wins over every other setting                                                                                                                                                                                                       |
| `unattended`                  | `--unattended`                  | `OPENCODE_TOOLS_UNATTENDED`                  | no person can answer: a write runs only under a grant that covers it; off by default                                                                                                                                                                               |
| `grants_dir`                  | `--grants-dir`                  | `OPENCODE_TOOLS_GRANTS_DIR`                  | where grants and their use are kept; default `$XDG_STATE_HOME/opencode-tools/grants`, else `~/.local/state/opencode-tools/grants`                                                                                                                                  |
| `tools`                       | `--tools`                       | `OPENCODE_TOOLS_TOOLS`                       | single tools to add by ID, whatever their toolset                                                                                                                                                                                                                  |
| `exclude_tools`               | `--exclude-tools`               | `OPENCODE_TOOLS_EXCLUDE_TOOLS`               | single tools to remove by ID; wins over `tools` and `toolsets`                                                                                                                                                                                                     |
| `confirm`                     | `--confirm`                     | `OPENCODE_TOOLS_CONFIRM`                     | MCP server only: `harness` (default) or `elicitation`, as the conventions say                                                                                                                                                                                      |
| `caller`                      | `--caller`                      | `OPENCODE_TOOLS_CALLER`                      | MCP server and command line: whose runs these are, at most 200 characters; unset, the MCP client's name, else `mcp`, or `cli`                                                                                                                                      |
| `language`                    | `--language`                    | `OPENCODE_TOOLS_LANGUAGE`                    | Hermes only: the approval prompt's language, such as `ja`                                                                                                                                                                                                          |
| `emoji`                       | —                               | —                                            | Hermes only: the emoji shown beside each toolset, by toolset name (`""` for none)                                                                                                                                                                                  |
| `require_plugins`             | —                               | —                                            | Hermes only: the plugins that must be loaded; while one is not, every write is refused before it is approved                                                                                                                                                       |
| `notify`                      | —                               | —                                            | Hermes only: `true` hands a run's next stop to the chat or app it began in; needs Hermes' `allow_gateway_injection` too; unset, off                                                                                                                                |
| `roles`                       | `--roles`                       | `OPENCODE_TOOLS_ROLES`                       | the roles a run can start under, as JSON; unset, `plan` (read-only) and `build` (write), OpenCode's own agents                                                                                                                                                     |
| `rules`                       | `--rules`                       | `OPENCODE_TOOLS_RULES`                       | permission rules of your own for a run, per policy, as JSON; unset, none                                                                                                                                                                                           |
| `note`                        | `--note`                        | `OPENCODE_TOOLS_NOTE`                        | text added to what every run is told; unset, none                                                                                                                                                                                                                  |
| `never_approve`               | `--never-approve`               | `OPENCODE_TOOLS_NEVER_APPROVE`               | action patterns (`*` for any text) a request for which can only be rejected; unset, none                                                                                                                                                                           |
| `read_roots`                  | `--read-roots`                  | `OPENCODE_TOOLS_READ_ROOTS`                  | directories a read-only run may read outside its worktree; unset, none                                                                                                                                                                                             |
| `output_roots`                | `--output-roots`                | `OPENCODE_TOOLS_OUTPUT_ROOTS`                | where a run's output directory may sit; unset, a run has none                                                                                                                                                                                                      |
| `protected_dirs`              | `--protected-dirs`              | `OPENCODE_TOOLS_PROTECTED_DIRS`              | checkouts no write run may start in; unset, none                                                                                                                                                                                                                   |
| `worktree_root`               | `--worktree-root`               | `OPENCODE_TOOLS_WORKTREE_ROOT`               | where a run's worktree is made, as an absolute path; unset, `opencode-tools/worktrees` under `XDG_DATA_HOME`, else `~/.local/share`                                                                                                                                |
| `target_worktree_root`        | `--target-worktree-root`        | `OPENCODE_TOOLS_TARGET_WORKTREE_ROOT`        | a write in a linked git worktree under `worktree_root` names that root as its target, so one kept answer or grant covers every worktree there; off by default; see [Permissions](permissions.md#one-answer-for-every-worktree)                                     |
| `target_worktree_root_clones` | `--target-worktree-root-clones` | `OPENCODE_TOOLS_TARGET_WORKTREE_ROOT_CLONES` | with `target_worktree_root` on, a write in a clone under `worktree_root` names that root too; keep nothing but jobs there, since git cannot tell a job's clone from a main checkout; off by default; see [Permissions](permissions.md#jobs-in-clones-of-their-own) |
| `allowed_providers`           | `--allowed-providers`           | `OPENCODE_TOOLS_ALLOWED_PROVIDERS`           | the providers a start can name a model of, by id as OpenCode lists them; unset, a start can name none                                                                                                                                                              |
| `caller_models`               | `--caller-models`               | `OPENCODE_TOOLS_CALLER_MODELS`               | the models the calling agent answers with, each with or without its provider; unset, no run is refused for its model                                                                                                                                               |
| `wait_seconds`                | `--wait-seconds`                | `OPENCODE_TOOLS_WAIT_SECONDS`                | how long one call may take as a whole, a wait included, in seconds; default 50, 1 to 3300                                                                                                                                                                          |

The settings from `roles` down are the package's own, and each arrives with
the tools that read it. `roles` and `rules` are maps: a mapping in Hermes's
configuration, and JSON text in a flag or a variable. A role names an
OpenCode agent and a policy, with an optional model, alternate,
`caller_model` and note:

```json
{
  "plan": { "agent": "plan", "policy": "read-only" },
  "build": {
    "agent": "build",
    "policy": "write",
    "model": "<provider>/<model>#<variant>",
    "alternate": "<provider>/<model>"
  }
}
```

A role's `model` is what its runs use; without one they use the agent's own
model, else the service's default. Its `alternate` is a second model for
when the first is refused for a limit: nothing switches to it by itself.
A role's own model and alternate need no entry in `allowed_providers`, which
says what else a start can name.

A role's name is a lowercase letter followed by up to 23 lowercase letters,
digits or underscores, and there are at most 20 roles. A role that breaks the
shape is refused when the settings are read, so no tool is registered until
it is fixed.

Under Hermes each conversation is a caller of its own, and the plugin has no
`caller` setting. A conversation is its chat, thread and sender in one
profile: it keeps its runs after `/new`, a compressed context or a restart,
and another chat, thread, sender or profile does not see them. A call with no
conversation, as in a cron job, is its session. The plugin also passes the
model the session last answered with, added to `caller_models`, so the
refusal of the caller's own model works there with nothing configured, and
follows a fallback or a model changed in the middle of a conversation.

`OPENCODE_TOOLS_GRANT_KEY` is a variable only, never a flag or a setting. Use
at least 32 characters, for example from `openssl rand -hex 32`,
stored where the host keeps secrets. Without it no write runs while
unattended and no grant can be created. Codex forwards it alongside the
settings' variables, as described below.

A flag that is on or off, such as `--read-only`, means `true` alone;
`--read-only=false` turns off what the variable turns on. After the `=` it
takes `true`, `false`, `1` or `0`, as the variable does.

Lists are comma-separated in a flag or a variable. A package's own settings,
listed in `options` in `src/project.ts`, take a row each here and are read the
same way. A `path` is trimmed; `~` and `~/…` (also with the platform separator)
stand for the home directory (`HOME` when it is absolute, else the account's).
It must then be absolute and reaches the tool normalized,
without a filesystem check. `paths` is a list of such paths, comma-separated
in a flag or variable and a list in Hermes's configuration. Blank paths
and lists with no items after trimming and dropping blanks count as unset.
Bounds check only a given value, not an unset option. Refused values are
`invalid_argument`, naming the flag or variable and what it must be.
Hermes passes paths and lists to the command line, which checks the paths and
bounds. Where each harness reads them:

- **Hermes** takes `plugins.entries.opencode-tools.settings` in
  `config.yaml`:

  ```yaml
  plugins:
    entries:
      opencode-tools:
        settings:
          read_only: false
          exclude_tools: []
  ```

  A setting given there wins over its variable, also when it is `false`, an
  empty list or a blank text (except a blank `language`, which counts as left
  out). Leave a setting out to let its variable apply.

  Without a `language` setting, the approval card follows Hermes's own
  `display.language` (or `HERMES_LANGUAGE`), the language of its approval
  buttons, and else stays in English. The plugin passes its own environment
  to the command line it runs, so the variables work too. A running gateway keeps the environment it started with;
  restart it (`hermes gateway restart`) after changing one.

  Under a gateway that serves several profiles (`gateway.multiplex_profiles`),
  the command line gets the secrets of the profile whose turn calls it, over
  the gateway's own environment. Keep the grant key and the tools' credentials
  in each profile's `.env` or secret source: one set only in the gateway's
  environment reaches no profile but the one the gateway was started for.
  Profiles with different grant keys need a `grants_dir` each, since a grant
  signed with another key counts as tampered with and stops every unattended
  write. Any other variable of the gateway, such as
  `OPENCODE_TOOLS_READ_ONLY`, holds for every profile that does not set it
  itself.

  This describes plugins that run inside the gateway, Hermes's default. With
  `plugins.isolation: host`, Hermes builds the environment of each profile's
  plugins itself: a secret set only in the gateway's environment can then
  reach every profile, and a setting from the `.env` of the profile the
  gateway was started for reaches no other.

  The package has words in Japanese (`ja`): the card of every write tool of
  the `run`, `request`, `instruction` and `worktree` toolsets says what is
  about to happen, labels its facts and words what stands where the call
  names nothing (a model, a new session, a missing branch) in Japanese. What
  the call carries stays as written: a role, a policy, a state, a model, a
  branch, a path, and the whole of the brief, the message, the replies or
  the value. The grant tools' cards and every other language read English.

- **Claude Code, Grok Build and Antigravity** start the plugin's server without
  flags and pass it the client's environment, so set the variables in the
  environment the harness runs in.
- **Codex** passes a plugin's MCP server only a few basic variables (such as
  `PATH` and `HOME`) and those the plugin's manifest names, which are the
  variables above: set them in the environment Codex runs in. A variable the
  tools read besides the settings belongs in `toolVariables` in
  `src/project.ts`; `pnpm run manifests` adds it to the manifest after the
  settings' variables. To pass flags, or to give the server a variable the
  package does not name, add the server under `[mcp_servers]` in Codex's
  `config.toml` instead of using the plugin: flags go in `args`, `env_vars`
  names the variables to forward from Codex's environment, and `env` sets
  fixed values.

  ```toml
  [mcp_servers.opencode-tools]
  command = "npx"
  args = ["-y", "@craftsamo/opencode-tools@<version>", "--read-only"]
  env_vars = ["OPENCODE_TOOLS_TOOLSETS"]
  ```

## Skills and toolsets

A skill names its toolset under `metadata` in its frontmatter
(`metadata: { toolset: <name> }`, written as a block). Hermes registers it
only when the settings register at least one of that toolset's tools, so a
profile with the toolset off, or with all its tools removed, does not see it;
a skill without a toolset is always registered. Claude Code, Codex, Grok Build
and Antigravity install the skill folder whole and pass the settings only to
the MCP server, so they list every skill whatever the settings select.
