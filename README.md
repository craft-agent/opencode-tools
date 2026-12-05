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

The package is not installed into OpenCode itself: the tools drive OpenCode
from another harness, and a session they start cannot call them.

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

## Documentation

| Document                                | What it covers                                                                     |
| --------------------------------------- | ---------------------------------------------------------------------------------- |
| [Install](docs/install.md)              | every harness's install steps and what to know after installing                    |
| [Tools](docs/tools.md)                  | every tool, by toolset, with what it does and its write class                      |
| [Settings](docs/settings.md)            | the settings, their flags and variables, and where each harness reads them         |
| [Permissions](docs/permissions.md)      | which calls each harness asks about, and grants for writes no one can approve      |
| [The OpenCode service](docs/service.md) | reaching the OpenCode service a person runs, and starting one when none is running |
| [Hermes conversations](docs/hermes.md)  | how a Hermes run belongs to the conversation that started it                       |
| [Development](docs/development.md)      | adding a tool, declaring its options, and the repository's layout                  |
| [Conventions](docs/conventions.md)      | how the tools are named and how they behave                                        |
| [Releasing](RELEASING.md)               | how a release is made                                                              |
| [Contributing](CONTRIBUTING.md)         | how to propose a change and get it merged                                          |

## License

[AGPL-3.0 with Commons Clause](LICENSE)
