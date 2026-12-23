import { afterEach, describe, expect, test } from "bun:test"
import { symlink } from "node:fs/promises"
import { join } from "node:path"
import { pinOf } from "../pin"
import { withService } from "../service/connect"
import type { CallDescription, ToolContext } from "../tool"
import { cleanup, fakeGit, runtimeWith, tempDir } from "./git.testing"
import { seedRun, startSetup } from "./start.testing"
import { sessionTargets, withWorktree } from "./target"
import { linkedWorktrees, targetCall, targetUnder, widenedContext, widenedTo } from "./target.testing"

afterEach(cleanup)

const DESCRIPTION: CallDescription = {
  headline: { text: "Write" },
  facts: [{ label: "Role", value: "build" }],
  text: { label: "Message", body: "go" },
  pins: { hash: "abc" },
}

const described = (directory: string, root: string, label?: string) =>
  withWorktree(DESCRIPTION, directory, targetCall(widenedTo(root)).ctx, label)

describe("withWorktree", () => {
  test("returns the same description outside the root, for the root itself and with the setting off", async () => {
    const { main, root, worktrees } = await linkedWorktrees()
    expect(await described(main, root)).toBe(DESCRIPTION)
    expect(await described(worktrees[0]!, worktrees[0]!)).toBe(DESCRIPTION)
    expect(await withWorktree(DESCRIPTION, worktrees[0]!, targetCall({}).ctx)).toBe(DESCRIPTION)
  })

  test("shows the worktree when git fails, so a root named by another answer never stands alone", async () => {
    const { root, worktrees } = await linkedWorktrees()
    const { ctx } = targetCall(widenedTo(root), runtimeWith({ PATH: await fakeGit("exit 128") }))
    const { facts, pins } = await withWorktree(DESCRIPTION, worktrees[0]!, ctx)
    expect(facts[0]).toEqual({ label: "Worktree", value: '"acme/side-1"' })
    expect(pins).toEqual({ hash: "abc", worktree: worktrees[0]! })
  })

  test("puts the path under the root first and pins the whole real path beside the other pins", async () => {
    const { root, worktrees } = await linkedWorktrees()
    const link = join(await tempDir(), "link")
    await symlink(worktrees[0]!, link)
    expect(await described(link, root)).toEqual({
      ...DESCRIPTION,
      facts: [{ label: "Worktree", value: '"acme/side-1"' }, ...DESCRIPTION.facts],
      pins: { hash: "abc", worktree: worktrees[0]! },
    })
  })

  test("takes another label, and the place of a fact that has it", async () => {
    const { root, worktrees } = await linkedWorktrees()
    const value = '"acme/side-1"'
    expect((await described(worktrees[0]!, root, "From")).facts).toEqual([
      { label: "From", value },
      ...DESCRIPTION.facts,
    ])
    expect((await described(worktrees[0]!, root, "Role")).facts).toEqual([{ label: "Role", value }])
  })

  test("gives two worktrees of one root different pins of an approval", async () => {
    const { root, worktrees } = await linkedWorktrees(2)
    const pins = await Promise.all(
      worktrees.map(async (worktree) => {
        const { pins } = await described(worktree, root)
        return pinOf([targetUnder(root)], { ...DESCRIPTION, pins })
      }),
    )
    expect(pins[0]).not.toBe(pins[1])
  })
})

describe("sessionTargets", () => {
  const targetsOf = (ctx: ToolContext, session: string) =>
    withService(ctx, (service) => sessionTargets(service, session, ctx))

  test("names the root or the directory by the setting, and only for the caller's own run", async () => {
    const { root, worktrees } = await linkedWorktrees()
    const setup = await startSetup()
    await seedRun(setup, "ses_run", "plan", { directory: worktrees[0]! })
    const ctx = widenedContext(setup.ctx, root)
    expect(await targetsOf(ctx, "ses_run")).toEqual([targetUnder(root)])
    expect(await targetsOf(setup.ctx, "ses_run")).toEqual([worktrees[0]!])
    await expect(targetsOf({ ...ctx, caller: "another" }, "ses_run")).rejects.toMatchObject({ code: "not_found" })
  })
})
