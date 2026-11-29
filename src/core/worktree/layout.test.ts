import { describe, expect, test } from "bun:test"
import { homedir } from "node:os"
import { join } from "node:path"
import { repositoryName, worktreePath, worktreeRootOf } from "./layout"

const CHECKOUT = "/srv/checkouts/main-folder"

describe("worktreeRootOf", () => {
  test.each([
    [
      "the setting",
      { worktree_root: "/elsewhere/trees" },
      { XDG_DATA_HOME: "/data", HOME: "/home/x" },
      "/elsewhere/trees",
    ],
    ["XDG_DATA_HOME", undefined, { XDG_DATA_HOME: "/data", HOME: "/home/x" }, "/data/opencode-tools/worktrees"],
    [
      "the home when XDG_DATA_HOME is empty",
      {},
      { XDG_DATA_HOME: "", HOME: "/home/x" },
      "/home/x/.local/share/opencode-tools/worktrees",
    ],
    [
      "the home when XDG_DATA_HOME is relative",
      {},
      { XDG_DATA_HOME: "data", HOME: "/home/x" },
      "/home/x/.local/share/opencode-tools/worktrees",
    ],
    ["the home when XDG_DATA_HOME is unset", {}, { HOME: "/home/x" }, "/home/x/.local/share/opencode-tools/worktrees"],
  ])("is %s", (_name, options, env, expected) => {
    expect(worktreeRootOf(options, env)).toBe(expected)
  })

  test("falls back to the account's home with no usable HOME", () => {
    const expected = join(homedir(), ".local", "share", "opencode-tools", "worktrees")
    expect(worktreeRootOf({}, {})).toBe(expected)
    expect(worktreeRootOf({}, { HOME: "relative" })).toBe(expected)
  })

  test.each([["relative/trees"], ["~/trees"], [""], [3], [["/a"]]])("refuses the setting %p, naming it", (value) => {
    expect(() => worktreeRootOf({ worktree_root: value as string }, {})).toThrow(
      expect.objectContaining({ code: "invalid_argument", message: expect.stringContaining("worktree_root") }),
    )
  })
})

describe("repositoryName", () => {
  test.each([
    ["https://host/a/b.git", "b"],
    ["https://host/a/b.git/", "b"],
    ["https://host/a/b", "b"],
    ["git@host:a/b.git", "b"],
    ["git@host:b.git", "b"],
    ["ssh://git@host:2222/a/b", "b"],
    ["/srv/repos/b.git", "b"],
    ["/srv/repos/b//", "b"],
    ["  https://host/a/b.git\n", "b"],
    ["https://host/a/b.git.git", "b.git"],
    ["https://host/a/with space", "with space"],
  ])("reads %p as %p", (url, expected) => {
    expect(repositoryName(url, CHECKOUT)).toBe(expected)
  })

  test.each([
    [undefined],
    [""],
    ["  "],
    [".git"],
    ["https://host/a/.."],
    ["https://host/a/."],
    ["https://host/a/b\u0007c"],
    ["https://host/a/b\nc"],
  ])("takes the checkout's folder for %p", (url) => {
    expect(repositoryName(url, CHECKOUT)).toBe("main-folder")
  })

  test("takes the checkout's folder when it has a trailing slash", () => {
    expect(repositoryName(undefined, `${CHECKOUT}/`)).toBe("main-folder")
  })

  test.each([["/"], [""], ["/a/.."], ["/a/b\u0001c"]])(
    "refuses an origin and a checkout with no usable name: %p",
    (checkout) => {
      expect(() => repositoryName(undefined, checkout)).toThrow(expect.objectContaining({ code: "invalid_argument" }))
    },
  )
})

describe("worktreePath", () => {
  test.each([
    ["topic", "/w/repo/topic"],
    ["feature/add-it", "/w/repo/feature-add-it"],
    ["a/b/c", "/w/repo/a-b-c"],
  ])("files %p at %p", (branch, expected) => {
    expect(worktreePath("/w", "repo", branch)).toBe(expected)
  })
})
