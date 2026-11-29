import { afterEach, describe, expect, test } from "bun:test"
import { join } from "node:path"
import { startDeadline } from "../deadline"
import { isAbortError } from "../errors"
import { callOf, checkout, cleanup, fakeGit, git, runtimeWith, tempDir } from "../run/git.testing"
import { fetchOrigin, originDefault } from "./git.remote"
import { clonedCheckout, isolatedCall, shaOf } from "./git.testing"

afterEach(cleanup)

describe("fetchOrigin", () => {
  test("is true when it fetched what origin has", async () => {
    const { origin, clone } = await clonedCheckout()
    git(origin, "commit", "--allow-empty", "-m", "second")
    const { ctx, deadline } = await isolatedCall()
    expect(await fetchOrigin(clone, ctx, deadline)).toBe(true)
    expect(shaOf(clone, "origin/main")).toBe(shaOf(origin, "main"))
  })

  test("is false when origin is gone", async () => {
    const { clone } = await clonedCheckout()
    git(clone, "remote", "set-url", "origin", join(await tempDir(), "gone"))
    const { ctx, deadline } = await isolatedCall()
    expect(await fetchOrigin(clone, ctx, deadline)).toBe(false)
  })

  test("is false when there is no origin", async () => {
    const { ctx, deadline } = await isolatedCall()
    expect(await fetchOrigin(await checkout(), ctx, deadline)).toBe(false)
  })

  test("is false when git ran out of the fetch's own limit", async () => {
    const bin = await fakeGit("exec /bin/sleep 5")
    const { ctx, deadline } = callOf(runtimeWith({ PATH: bin }))
    expect(await fetchOrigin(await tempDir(), ctx, deadline, 200)).toBe(false)
  })

  test("rejects when the call ran out of its own time", async () => {
    const bin = await fakeGit("exec /bin/sleep 5")
    const runtime = runtimeWith({ PATH: bin })
    const deadline = startDeadline({ runtime, options: { wait_seconds: 1 } })
    await expect(fetchOrigin(await tempDir(), { runtime }, deadline)).rejects.toMatchObject({
      code: "upstream_error",
      message: expect.stringContaining("git to answer"),
    })
  })

  test("rejects when the call is cancelled", async () => {
    const bin = await fakeGit("exec /bin/sleep 5")
    const runtime = runtimeWith({ PATH: bin })
    const controller = new AbortController()
    const call = fetchOrigin(await tempDir(), { runtime, signal: controller.signal }, startDeadline({ runtime }))
    controller.abort()
    expect(isAbortError(await call.catch((caught: unknown) => caught))).toBe(true)
  })
})

describe("originDefault", () => {
  test("is the recorded default branch with its commit", async () => {
    const { origin, clone } = await clonedCheckout()
    const { ctx, deadline } = await isolatedCall()
    expect(await originDefault(clone, ctx, deadline)).toEqual({ ref: "origin/main", sha: shaOf(origin, "main") })
  })

  test("is what the remote says when none is recorded", async () => {
    const { origin, clone } = await clonedCheckout()
    git(clone, "remote", "set-head", "origin", "--delete")
    expect(() => git(clone, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD")).toThrow()
    const { ctx, deadline } = await isolatedCall()
    expect(await originDefault(clone, ctx, deadline)).toEqual({ ref: "origin/main", sha: shaOf(origin, "main") })
  })

  test("is undefined when none is recorded and the remote is gone", async () => {
    const { clone } = await clonedCheckout()
    git(clone, "remote", "set-head", "origin", "--delete")
    git(clone, "remote", "set-url", "origin", join(await tempDir(), "gone"))
    const { ctx, deadline } = await isolatedCall()
    expect(await originDefault(clone, ctx, deadline)).toBeUndefined()
  })

  test("is undefined when the branch is not among the refs here", async () => {
    const { clone } = await clonedCheckout()
    git(clone, "remote", "set-head", "origin", "--delete")
    git(clone, "update-ref", "-d", "refs/remotes/origin/main")
    const { ctx, deadline } = await isolatedCall()
    expect(await originDefault(clone, ctx, deadline)).toBeUndefined()
  })

  test("is undefined with no origin", async () => {
    const { ctx, deadline } = await isolatedCall()
    expect(await originDefault(await checkout(), ctx, deadline)).toBeUndefined()
  })
})
