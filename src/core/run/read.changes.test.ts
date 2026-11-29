import { afterEach, describe, expect, test } from "bun:test"
import { writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { FileDiffInfo } from "@opencode/client"
import { MAX_SHOWN_DIRECTORY } from "../service/directory"
import { failure } from "../service/read.testing"
import { fakeEnd, fakeMove, fakeSession, type FakeService } from "../service/testing"
import { shown } from "../text"
import { cleanup, tempDir } from "./git.testing"
import { MAX_CHANGED_FILES, MAX_FILE_NAME, MAX_PATCH_CHARACTERS } from "./read.schemas"
import { beginTurn, boundRun, readRun, requestsTo, runSetup } from "./read.testing"

afterEach(cleanup)

const ID = "ses_run"
const OTHER = "/work/other"
const HTTP_NOT_FOUND = 404
const HTTP_BAD_REQUEST = 400

const changes = (ctx: Parameters<typeof readRun>[1], extra: Record<string, unknown> = {}) =>
  readRun({ method: "changes", session: ID, ...extra }, ctx)

function changed(service: FakeService, ...files: Partial<FileDiffInfo>[]) {
  fakeSession(service, ID).diff.push(
    ...files.map((file, index): FileDiffInfo => ({
      file: `src/file${index}.ts`,
      patch: `@@ -1 +1 @@\n-old${index}\n+new${index}`,
      additions: 1,
      deletions: 1,
      status: "modified",
      ...file,
    })),
  )
}

describe("changes: the files", () => {
  test("lists each file with its status and its counts, and no patch, asking for no context", async () => {
    const { service, ctx } = runSetup()
    boundRun(service, ID)
    changed(service, { file: "a.ts", status: "added", additions: 4, deletions: 0 }, { file: "b.ts", status: "deleted" })
    expect(await changes(ctx)).toEqual({
      method: "changes",
      service_started: false,
      files: [
        { file: "a.ts", status: "added", additions: 4, deletions: 0 },
        { file: "b.ts", status: "deleted", additions: 1, deletions: 1 },
      ],
      total: 2,
      truncated: false,
    })
    expect(requestsTo(service, `/session/${ID}/diff`).map((request) => request.query)).toEqual([{ context: "0" }])
  })

  test("is empty for a turn that changed nothing", async () => {
    const { service, ctx } = runSetup()
    boundRun(service, ID)
    expect(await changes(ctx, { patches: true })).toMatchObject({ files: [], total: 0, truncated: false })
  })

  test("gives each file's patch when asked, with three lines of context", async () => {
    const { service, ctx } = runSetup()
    boundRun(service, ID)
    changed(service, {}, {})
    const result = await changes(ctx, { patches: true })
    expect(result.files!.map((file) => file.patch)).toEqual(["@@ -1 +1 @@\n-old0\n+new0", "@@ -1 +1 @@\n-old1\n+new1"])
    expect(requestsTo(service, `/session/${ID}/diff`).map((request) => request.query)).toEqual([{ context: "3" }])
  })

  test("asks for no context when patches is false, and gives none", async () => {
    const { service, ctx } = runSetup()
    boundRun(service, ID)
    changed(service, {})
    expect((await changes(ctx, { patches: false })).files![0]).not.toHaveProperty("patch")
    expect(requestsTo(service, `/session/${ID}/diff`)[0]!.query).toEqual({ context: "0" })
  })

  test("keeps the first MAX_CHANGED_FILES and counts them all", async () => {
    const { service, ctx } = runSetup()
    boundRun(service, ID)
    changed(service, ...Array.from({ length: MAX_CHANGED_FILES + 5 }, () => ({})))
    const result = await changes(ctx)
    expect(result.files).toHaveLength(MAX_CHANGED_FILES)
    expect(result).toMatchObject({ total: MAX_CHANGED_FILES + 5, truncated: true })
  })

  test("takes a file's name as data: one clean line, cut, never a path", async () => {
    const { service, ctx } = runSetup()
    boundRun(service, ID)
    changed(service, { file: `../etc/pass\u0000wd\n${"d/".repeat(MAX_FILE_NAME)}` })
    const [file] = (await changes(ctx)).files!
    expect(file!.file).toStartWith("../etc/pass wd d/d/")
    expect([...file!.file]).toHaveLength(MAX_FILE_NAME)
    expect(file!.file).toEndWith("…")
  })
})

describe("changes: the budget for patches", () => {
  const patchOf = (length: number) => "p".repeat(length)

  test("lasts for the whole result: what fits is given, the rest is left out and says so", async () => {
    const { service, ctx } = runSetup()
    boundRun(service, ID)
    changed(service, { patch: patchOf(25_000) }, { patch: patchOf(25_000) }, { patch: patchOf(25_000) })
    const result = await changes(ctx, { patches: true })
    expect(result.files!.map((file) => file.patch?.length)).toEqual([25_000, 25_000, undefined])
    expect(result.files![2]).toMatchObject({ patch_omitted: true })
    expect(result.files![0]).not.toHaveProperty("patch_omitted")
    expect(result.truncated).toBe(true)
  })

  test("is MAX_PATCH_CHARACTERS exactly", async () => {
    const { service, ctx } = runSetup()
    boundRun(service, ID)
    const half = MAX_PATCH_CHARACTERS / 2
    changed(service, { patch: patchOf(half) }, { patch: patchOf(half) }, { patch: "x" })
    const result = await changes(ctx, { patches: true })
    expect(result.files!.map((file) => file.patch !== undefined)).toEqual([true, true, false])
    expect(result.files![2]).toMatchObject({ patch_omitted: true })
  })

  test("leaves out every patch after the first that does not fit, so what is given is a prefix", async () => {
    const { service, ctx } = runSetup()
    boundRun(service, ID)
    changed(service, { patch: patchOf(MAX_PATCH_CHARACTERS + 1) }, { patch: "small" })
    const result = await changes(ctx, { patches: true })
    expect(result.files!.map((file) => file.patch_omitted)).toEqual([true, true])
    expect(result.files![1]).not.toHaveProperty("patch")
  })

  test("is not truncated, and omits nothing, when every patch fits", async () => {
    const { service, ctx } = runSetup()
    boundRun(service, ID)
    changed(service, { patch: patchOf(MAX_PATCH_CHARACTERS) })
    const result = await changes(ctx, { patches: true })
    expect(result.truncated).toBe(false)
    expect(result.files![0]).not.toHaveProperty("patch_omitted")
  })

  test("does not count the patches when none are asked for", async () => {
    const { service, ctx } = runSetup()
    boundRun(service, ID)
    changed(service, { patch: patchOf(MAX_PATCH_CHARACTERS + 1) })
    const result = await changes(ctx)
    expect(result.truncated).toBe(false)
    expect(result.files![0]).not.toHaveProperty("patch_omitted")
  })

  test("is data: a patch keeps its lines and loses what moves or reorders text", async () => {
    const { service, ctx } = runSetup()
    boundRun(service, ID)
    changed(service, { patch: "@@\r\n-a\u0000b\n+c\u202ed" })
    expect((await changes(ctx, { patches: true })).files![0]!.patch).toBe("@@\n-a b\n+c d")
  })
})

describe("changes: a worktree that is gone", () => {
  const GONE = join(tmpdir(), "run-read-changes-gone", "worktree")

  test("says so, with no files, when the service cannot read the turn and its directory is not there", async () => {
    const { service, ctx } = runSetup({ state: { missingDirectories: [GONE] } })
    boundRun(service, ID, { directory: GONE })
    changed(service, {})
    expect(await changes(ctx)).toEqual({
      method: "changes",
      service_started: false,
      files: [],
      total: 0,
      truncated: false,
      worktree_gone: true,
      message: `The worktree the turn ran in is gone: ${shown(GONE, MAX_SHOWN_DIRECTORY)}. Its changes are on the branch the run worked on; read them with git.`,
    })
  })

  test("names the directory the turn ran in, not the one the session was moved to since", async () => {
    const { service, ctx } = runSetup({ state: { missingDirectories: [GONE] } })
    boundRun(service, ID, { directory: GONE })
    beginTurn(service, ID)
    fakeEnd(service, ID, "succeeded")
    service.clock.now += 1000
    fakeMove(service, ID, OTHER)
    const result = await changes(ctx)
    expect(result).toMatchObject({ worktree_gone: true, files: [] })
    expect(result.message).toContain(GONE)
    expect(result.message).not.toContain(OTHER)
  })

  test("cuts a very long directory as other directories are cut", async () => {
    const long = join(tmpdir(), "run-read-changes-gone", "d".repeat(MAX_SHOWN_DIRECTORY * 2))
    const { service, ctx } = runSetup({ state: { missingDirectories: [long] } })
    boundRun(service, ID, { directory: long })
    const { message } = await changes(ctx)
    expect(message).toContain(shown(long, MAX_SHOWN_DIRECTORY))
    expect(message).not.toContain(long)
  })

  /** The error of a diff the service cannot read in a directory that is there. */
  async function errorWithDirectoryThere() {
    const directory = await tempDir()
    const { service, ctx } = runSetup({ state: { missingDirectories: [directory] } })
    boundRun(service, ID, { directory })
    return failure(changes(ctx))
  }

  test("is the service's error when the directory the turn ran in is there", async () => {
    const error = await errorWithDirectoryThere()
    expect(error.code).toBe("upstream_error")
    expect(error.message).not.toContain("worktree")
  })

  test("says so when the path is there but is not a directory", async () => {
    const directory = join(await tempDir(), "file.txt")
    await writeFile(directory, "x")
    const { service, ctx } = runSetup({ state: { missingDirectories: [directory] } })
    boundRun(service, ID, { directory })
    expect(await changes(ctx)).toMatchObject({ worktree_gone: true })
  })

  test("is the service's error, unchanged, when the newest messages cannot be read", async () => {
    const { service, ctx } = runSetup({ state: { missingDirectories: [GONE] } })
    boundRun(service, ID, { directory: GONE })
    service.failNext(/\/message$/, new Response("{}", { status: HTTP_NOT_FOUND }))
    const error = await failure(changes(ctx))
    expect(error).toMatchObject({ code: "upstream_error", message: (await errorWithDirectoryThere()).message })
  })

  test("is any other error of the service, unchanged, and reads no messages", async () => {
    const { service, ctx } = runSetup()
    boundRun(service, ID, { directory: GONE })
    const body = JSON.stringify({ _tag: "InvalidRequestError", message: "no context" })
    service.failNext(
      /\/diff$/,
      new Response(body, { status: HTTP_BAD_REQUEST, headers: { "content-type": "application/json" } }),
    )
    const error = await failure(changes(ctx))
    expect(error.code).toBe("invalid_argument")
    expect(requestsTo(service, `/session/${ID}/message`)).toEqual([])
  })

  test("reads no messages for a diff that succeeds", async () => {
    const { service, ctx } = runSetup()
    boundRun(service, ID, { directory: GONE })
    changed(service, {})
    expect(await changes(ctx)).toMatchObject({ total: 1 })
    expect(requestsTo(service, `/session/${ID}/message`)).toEqual([])
  })
})

describe("changes: a reply that is not what the service sends", () => {
  test("is upstream_error", async () => {
    const { service, ctx } = runSetup()
    boundRun(service, ID)
    const body = { data: [{ file: "a.ts", patch: "p", additions: 1, deletions: 0, status: "renamed" }] }
    service.failNext(
      /\/diff$/,
      new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }),
    )
    expect((await failure(changes(ctx))).code).toBe("upstream_error")
  })
})
