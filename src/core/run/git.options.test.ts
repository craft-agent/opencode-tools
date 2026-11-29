import { afterEach, describe, expect, test } from "bun:test"
import { chmod, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { startDeadline } from "../deadline"
import { runGit } from "./git"
import { callOf, checkout, cleanup, fakeGit, git, isolatedRuntime, runtimeWith, tempDir } from "./git.testing"

afterEach(cleanup)

const SWITCHES = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"]
const KNOWN_BY_THE_SHELL = ["PWD", "SHLVL", "_", "OLDPWD"]

/** The names of the variables a fake git that prints its environment was given. */
function namesOf(stdout: string): string[] {
  return stdout
    .split("\n")
    .map((line) => line.split("=")[0])
    .filter((name) => name && !KNOWN_BY_THE_SHELL.includes(name))
    .sort()
}

describe("runGit options", () => {
  test("puts the switches that turn hooks off before the arguments", async () => {
    const bin = await fakeGit(`printf '%s\\n' "$@"`)
    const { ctx, deadline } = callOf(runtimeWith({ PATH: bin }))
    const result = await runGit(["status", "--short"], await tempDir(), ctx, deadline)
    expect(result.stdout.split("\n").slice(0, -1)).toEqual([...SWITCHES, "status", "--short"])
  })

  test("a repository's failing hook does not fail a command", async () => {
    const directory = await checkout()
    const hook = join(directory, ".git", "hooks", "post-checkout")
    await writeFile(hook, "#!/bin/sh\nexit 1\n")
    await chmod(hook, 0o755)
    expect(() => git(directory, "checkout", "-b", "plain")).toThrow()

    const { ctx, deadline } = callOf(await isolatedRuntime())
    const result = await runGit(["checkout", "-b", "topic"], directory, ctx, deadline)
    expect(result.code).toBe(0)
    expect(git(directory, "branch", "--show-current").trim()).toBe("topic")
  })

  test("a plain command gets the path and the home, and nothing else of the environment", async () => {
    const bin = await fakeGit("/usr/bin/env")
    const runtime = runtimeWith({ PATH: bin, HOME: "/home/someone", SSH_AUTH_SOCK: "/agent.sock", SECRET_TOKEN: "x" })
    const { ctx, deadline } = callOf(runtime)
    const result = await runGit(["status"], await tempDir(), ctx, deadline)
    expect(namesOf(result.stdout)).toEqual(["GIT_OPTIONAL_LOCKS", "GIT_TERMINAL_PROMPT", "HOME", "LC_ALL", "PATH"])
  })

  test("a network command also gets the agent's socket, and only that more", async () => {
    const bin = await fakeGit("/usr/bin/env")
    const runtime = runtimeWith({ PATH: bin, HOME: "/home/someone", SSH_AUTH_SOCK: "/agent.sock", SECRET_TOKEN: "x" })
    const { ctx, deadline } = callOf(runtime)
    const result = await runGit(["fetch"], await tempDir(), ctx, deadline, { network: true })
    expect(namesOf(result.stdout)).toEqual([
      "GIT_OPTIONAL_LOCKS",
      "GIT_TERMINAL_PROMPT",
      "HOME",
      "LC_ALL",
      "PATH",
      "SSH_AUTH_SOCK",
    ])
    expect(result.stdout).toContain("SSH_AUTH_SOCK=/agent.sock")
  })

  test("a network command passes no socket the environment does not have", async () => {
    const bin = await fakeGit("/usr/bin/env")
    const { ctx, deadline } = callOf(runtimeWith({ PATH: bin, SECRET_TOKEN: "x" }))
    const result = await runGit(["fetch"], await tempDir(), ctx, deadline, { network: true })
    expect(namesOf(result.stdout)).not.toContain("SSH_AUTH_SOCK")
    expect(namesOf(result.stdout)).not.toContain("SECRET_TOKEN")
  })

  test("timeoutMs is the command's own limit, named in the message", async () => {
    const bin = await fakeGit("exec /bin/sleep 5")
    const { ctx, deadline } = callOf(runtimeWith({ PATH: bin }))
    await expect(runGit([], await tempDir(), ctx, deadline, { timeoutMs: 200 })).rejects.toMatchObject({
      code: "upstream_error",
      message: "git did not answer within 0.2 seconds.",
    })
  })

  test("a call with less time than timeoutMs ends as the deadline's error", async () => {
    const bin = await fakeGit("exec /bin/sleep 5")
    const runtime = runtimeWith({ PATH: bin })
    const deadline = startDeadline({ runtime, options: { wait_seconds: 1 } })
    await expect(runGit([], await tempDir(), { runtime }, deadline, { timeoutMs: 4000 })).rejects.toMatchObject({
      message: expect.stringContaining("git to answer"),
    })
  })
})
