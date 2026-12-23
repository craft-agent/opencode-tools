import { afterEach, describe, expect, test } from "bun:test"
import { wholeCallDescription } from "../describe"
import { cleanup } from "../run/git.testing"
import { widenedContext } from "../run/target.testing"
import { allWords, toolWords, untranslated } from "../words.testing"
import { RUN, enterSetup, seedCompleted } from "./enter.testing"
import { opencodeWorktreeEnter } from "./enter.tool"
import { detach, enteredSetup, seedOccupant } from "./leave.testing"
import { opencodeWorktreeLeave } from "./leave.tool"
import { WORKTREE_TRANSLATIONS } from "./words"

afterEach(cleanup)

const SPECS = [opencodeWorktreeEnter, opencodeWorktreeLeave]

/**
 * The descriptions of an enter, of a leave that leaves sessions behind from a
 * detached HEAD, and of an enter from a worktree whose target is widened.
 */
async function descriptions() {
  const entering = await enterSetup({ cloned: true })
  await seedCompleted(entering)
  const enter = await wholeCallDescription(opencodeWorktreeEnter, { session: RUN, branch: "feature/one" }, entering.ctx)

  const leaving = await enteredSetup()
  seedOccupant(leaving, "ses_second")
  seedOccupant(leaving, "ses_theirs", "other")
  detach(leaving)
  const leave = await wholeCallDescription(opencodeWorktreeLeave, { session: RUN }, leaving.ctx)

  const moving = await enteredSetup()
  const widened = await wholeCallDescription(
    opencodeWorktreeEnter,
    { session: RUN, branch: "feature/two", base: "head" },
    widenedContext(moving.ctx, moving.root),
  )
  return [enter, leave, widened]
}

describe("WORKTREE_TRANSLATIONS", () => {
  test("has a Japanese word for every word the worktree tools write, and no other", async () => {
    const written = await descriptions()
    for (const description of written) expect(description).toBeDefined()
    expect(Object.keys(WORKTREE_TRANSLATIONS.ja!).sort()).toEqual(allWords(toolWords(SPECS, written)))
  })

  test("every word is one a prompt uses", async () => {
    const words = toolWords(SPECS, await descriptions())
    expect(untranslated(words, WORKTREE_TRANSLATIONS, "ja")).toEqual([])
  })
})
