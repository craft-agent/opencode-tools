import { stat } from "node:fs/promises"
import { isToolError } from "../errors"
import { hasSystemCode } from "../grant/store"
import type { ServiceConnection } from "../service/connect"
import { MAX_SHOWN_DIRECTORY } from "../service/directory"
import type { SessionEntry } from "../service/reply"
import { diffOf, type MessageEntry } from "../service/reply.run"
import { shown } from "../text"
import type { ToolContext } from "../tool"
import { turnDirectory } from "./moved"
import { ownedSession } from "./owned"
import { newestMessages } from "./read.page"
import {
  MAX_CHANGED_FILES,
  MAX_FILE_NAME,
  MAX_PATCH_CHARACTERS,
  NO_CONTEXT,
  PATCH_CONTEXT,
  type CallOf,
  type RunReadOutput,
} from "./read.schemas"
import { lineOf, multilineOf } from "./read.text"

type FileOutput = NonNullable<RunReadOutput["files"]>[number]

/** The system codes of a path that is not there: absent, or a part of it is not a directory. */
const MISSING_PATH_CODES = ["ENOENT", "ENOTDIR"]

/**
 * The patches of one result, cleaned, while `MAX_PATCH_CHARACTERS` last: the
 * first patch that does not fit is left out, and so is every one after it, so
 * that what is kept is a prefix, as in a list.
 */
export function patchBudget(): {
  take(patch: string): { patch: string } | { patch_omitted: true }
  exhausted(): boolean
} {
  let budget = MAX_PATCH_CHARACTERS
  let exhausted = false
  return {
    take(raw) {
      const patch = multilineOf(raw)
      if (!exhausted && patch.length <= budget) {
        budget -= patch.length
        return { patch }
      }
      exhausted = true
      return { patch_omitted: true }
    },
    exhausted: () => exhausted,
  }
}

/** What the result says of a turn whose worktree was removed. */
function goneMessage(directory: string): string {
  return `The worktree the turn ran in is gone: ${shown(directory, MAX_SHOWN_DIRECTORY)}. Its changes are on the branch the run worked on; read them with git.`
}

/** Whether `path` is a directory that is not there: absent, or not a directory. A path that cannot be looked at for another reason is not taken for gone. */
async function isMissingDirectory(path: string): Promise<boolean> {
  try {
    return !(await stat(path)).isDirectory()
  } catch (error) {
    return MISSING_PATH_CODES.some((code) => hasSystemCode(error, code))
  }
}

/**
 * The directory the session's newest turn ran in when that directory is gone,
 * read from the session's newest messages; undefined when it is there, or
 * cannot be told: the messages cannot be read, or the path cannot be looked at.
 */
async function goneWorktree(service: ServiceConnection, session: SessionEntry): Promise<string | undefined> {
  let page: MessageEntry[]
  try {
    page = await newestMessages(service, session.id)
  } catch {
    return undefined
  }
  const directory = turnDirectory(session, page)
  return (await isMissingDirectory(directory)) ? directory : undefined
}

/**
 * Method `changes`: the files the session's newest turn changed. With
 * `patches`, each file's patch while the budget for the whole result lasts.
 * The service reads them in the directory the turn ran in and fails once that
 * is removed: the result then says the worktree is gone and lists no file.
 */
export async function readChanges(
  checked: CallOf<"changes">,
  service: ServiceConnection,
  ctx: ToolContext,
): Promise<RunReadOutput> {
  const { session } = await ownedSession(service, checked.session, ctx.caller)
  let reply: unknown
  try {
    reply = await service.client.session.diff({
      sessionID: session.id,
      context: checked.patches ? PATCH_CONTEXT : NO_CONTEXT,
    })
  } catch (error) {
    const gone =
      isToolError(error) && error.code === "upstream_error" ? await goneWorktree(service, session) : undefined
    if (gone === undefined) throw error
    return {
      method: "changes",
      service_started: service.started,
      files: [],
      total: 0,
      truncated: false,
      worktree_gone: true,
      message: goneMessage(gone),
    }
  }
  const changed = diffOf(reply)
  const patches = patchBudget()
  const files = changed.slice(0, MAX_CHANGED_FILES).map((change): FileOutput => {
    const file = {
      file: lineOf(change.file, MAX_FILE_NAME),
      status: change.status,
      additions: change.additions,
      deletions: change.deletions,
    }
    return checked.patches ? { ...file, ...patches.take(change.patch) } : file
  })
  return {
    method: "changes",
    service_started: service.started,
    files,
    total: changed.length,
    truncated: changed.length > files.length || patches.exhausted(),
  }
}
